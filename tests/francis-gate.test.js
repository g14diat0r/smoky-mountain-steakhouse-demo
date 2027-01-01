"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { runGate } = require("../scripts/francis-gate.cjs");

const ROOT = path.resolve(__dirname, "..");
const TARGET = "a".repeat(40);
const HEAD = "b".repeat(40);
const TREE = "c".repeat(40);
const OTHER_TREE = "d".repeat(40);
const API = "https://api.github.test";
const REPO = "owner/repo";
const APP_BOT = "francis-security-review[bot]";

function baseEnv(overrides = {}) {
  return {
    GITHUB_API_URL: API,
    GITHUB_REPOSITORY: REPO,
    GITHUB_TOKEN: "test-token",
    GITHUB_REF: "refs/heads/main",
    TARGET_SHA: TARGET,
    FRANCIS_STATUS_CREATOR: APP_BOT,
    ...overrides,
  };
}

function mergedPr(overrides = {}) {
  return {
    number: 7,
    merged_at: "2026-12-30T12:00:00Z",
    merge_commit_sha: TARGET,
    base: { ref: "main" },
    head: { sha: HEAD },
    ...overrides,
  };
}

function successStatus(overrides = {}) {
  return {
    id: 1,
    context: "francis/security-review",
    state: "success",
    created_at: "2026-12-30T12:00:00Z",
    creator: { login: APP_BOT, type: "Bot" },
    ...overrides,
  };
}

function statusListPath(sha, page = 1) {
  return "/commits/" + sha + "/statuses?per_page=100&page=" + page;
}

function fullStatusPage() {
  return Array.from({ length: 100 }, (_, index) => ({
    id: index + 1,
    context: "ci/test",
    state: "success",
    created_at: "2026-12-30T12:00:00Z",
    creator: { login: "g14diat0r" },
  }));
}

// Builds a fake GitHub API. Each route maps to a body, or to { status } / { link } / { throw }.
function fakeApi(routes) {
  const calls = [];
  const impl = async (url, options) => {
    calls.push({ url, options });
    const key = url.slice((API + "/repos/" + REPO).length);
    if (!(key in routes)) {
      return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
    }
    const route = routes[key];
    if (route && route.throw) throw new Error("network down");
    if (route && route.status) {
      return { ok: false, status: route.status, headers: { get: () => null }, json: async () => ({}) };
    }
    if (route && route.badJson) {
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => { throw new Error("bad json"); } };
    }
    const body = route && Object.prototype.hasOwnProperty.call(route, "body") ? route.body : route;
    const link = route && route.link ? route.link : null;
    return { ok: true, status: 200, headers: { get: (name) => (name.toLowerCase() === "link" ? link : null) }, json: async () => body };
  };
  impl.calls = calls;
  return impl;
}

function passingRoutes(overrides = {}) {
  return {
    "/branches/main": { commit: { sha: TARGET } },
    ["/git/commits/" + TARGET]: { tree: { sha: TREE } },
    ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr()],
    ["/git/commits/" + HEAD]: { tree: { sha: TREE } },
    [statusListPath(TARGET)]: [],
    [statusListPath(HEAD)]: [successStatus()],
    ...overrides,
  };
}

async function expectDenied(env, routes, pattern) {
  await assert.rejects(() => runGate(env, fakeApi(routes)), (error) => {
    assert.match(error.message, pattern);
    return true;
  });
}

async function expectDeniedBeforeApi(env, pattern) {
  const api = fakeApi(passingRoutes());
  await assert.rejects(() => runGate(env, api), (error) => {
    assert.match(error.message, pattern);
    return true;
  });
  assert.equal(api.calls.length, 0);
}

describe("francis-gate", () => {
  it("passes when the merged PR head has a successful Francis status and the trees match", async () => {
    const result = await runGate(baseEnv(), fakeApi(passingRoutes()));
    assert.equal(result.ok, true);
    assert.equal(result.pr, 7);
    assert.equal(result.head, HEAD);
  });

  it("passes when the latest Francis status on the target commit is success", async () => {
    const routes = passingRoutes({
      [statusListPath(TARGET)]: [successStatus()],
      [statusListPath(HEAD)]: [],
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
    assert.equal(result.pr, 7);
    assert.equal(result.target, TARGET);
  });

  it("passes a direct target success even when the deployed tree differs from the PR head", async () => {
    const routes = passingRoutes({
      ["/git/commits/" + HEAD]: { tree: { sha: OTHER_TREE } },
      [statusListPath(TARGET)]: [successStatus()],
      [statusListPath(HEAD)]: [],
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
    assert.equal(result.target, TARGET);
  });

  it("uses the head-and-tree path when the target commit has no Francis status", async () => {
    const result = await runGate(baseEnv(), fakeApi(passingRoutes()));
    assert.equal(result.ok, true);
    assert.equal(result.head, HEAD);
  });

  it("sends the token only as an Authorization header and uses GET", async () => {
    const api = fakeApi(passingRoutes());
    await runGate(baseEnv(), api);
    assert.equal(api.calls.length, 6);
    for (const call of api.calls) {
      assert.equal(call.options.method, "GET");
      assert.equal(call.options.headers.Authorization, "Bearer test-token");
      assert.equal(call.url.includes("test-token"), false);
    }
  });

  it("accepts a fast-forward merge where the head is the deployed commit", async () => {
    const routes = passingRoutes({
      ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr({ head: { sha: TARGET } })],
      ["/git/commits/" + TARGET]: { tree: { sha: TREE } },
      [statusListPath(TARGET)]: [successStatus()],
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
  });

  it("matches the status context case-insensitively", async () => {
    const routes = passingRoutes({
      [statusListPath(HEAD)]: [successStatus({ context: "Francis/Security-Review" })],
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
  });

  it("passes a PR-head success from the app bot", async () => {
    const result = await runGate(baseEnv(), fakeApi(passingRoutes()));
    assert.equal(result.ok, true);
    assert.equal(result.head, HEAD);
  });

  it("passes a direct pass from the app bot on the deployed commit", async () => {
    const routes = passingRoutes({
      [statusListPath(TARGET)]: [successStatus()],
      [statusListPath(HEAD)]: [],
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
    assert.equal(result.target, TARGET);
  });

  it("denies when the only Francis status is from g14diat0r", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [successStatus({ creator: { login: "g14diat0r", type: "User" } })],
      }),
      /no francis\/security-review status/
    );
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(TARGET)]: [successStatus({ creator: { login: "g14diat0r", type: "User" } })],
        [statusListPath(HEAD)]: [],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores another poster's success on the PR head and fails closed", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [successStatus({ creator: { login: "someone-else", type: "User" } })],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores another bot's success on the PR head and fails closed", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [successStatus({ creator: { login: "other-app[bot]", type: "Bot" } })],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores another poster's success on the target and fails closed", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(TARGET)]: [successStatus({ creator: { login: "someone-else", type: "User" } })],
        [statusListPath(HEAD)]: [],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores another bot's success on the target and fails closed", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(TARGET)]: [successStatus({ creator: { login: "other-app[bot]", type: "Bot" } })],
        [statusListPath(HEAD)]: [],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores a matching login whose creator type is not Bot", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [successStatus({ creator: { login: APP_BOT, type: "User" } })],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores a missing creator on the PR head and fails closed", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [successStatus({ creator: null })],
      }),
      /no francis\/security-review status/
    );
  });

  it("ignores a missing creator on the target and fails closed", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(TARGET)]: [successStatus({ creator: null })],
        [statusListPath(HEAD)]: [],
      }),
      /no francis\/security-review status/
    );
  });

  it("denies when FRANCIS_STATUS_CREATOR is unset, empty, g14diat0r, or malformed", async () => {
    const unset = baseEnv();
    delete unset.FRANCIS_STATUS_CREATOR;
    await expectDeniedBeforeApi(unset, /FRANCIS_STATUS_CREATOR is unset/);
    await expectDeniedBeforeApi(baseEnv({ FRANCIS_STATUS_CREATOR: "" }), /FRANCIS_STATUS_CREATOR is empty/);
    await expectDeniedBeforeApi(baseEnv({ FRANCIS_STATUS_CREATOR: "g14diat0r" }), /GitHub App bot login/);
    for (const value of [
      "francis-security-review",
      "Francis-security-review[bot]",
      "francis-security-review[bot] ",
      "francis_security_review[bot]",
      "francis-security-review[bot]extra",
      "[bot]",
    ]) {
      await expectDeniedBeforeApi(baseEnv({ FRANCIS_STATUS_CREATOR: value }), /GitHub App bot login/);
    }
  });

  it("does not let an untrusted failure override an app success", async () => {
    const untrustedFailure = successStatus({
      id: 2,
      state: "failure",
      created_at: "2026-12-30T13:00:00Z",
      creator: { login: "g14diat0r", type: "User" },
    });
    const otherBotFailure = successStatus({
      id: 3,
      state: "failure",
      created_at: "2026-12-30T14:00:00Z",
      creator: { login: "other-app[bot]", type: "Bot" },
    });
    const headResult = await runGate(
      baseEnv(),
      fakeApi(
        passingRoutes({
          [statusListPath(HEAD)]: [successStatus({ id: 1 }), untrustedFailure, otherBotFailure],
        })
      )
    );
    assert.equal(headResult.ok, true);
    const targetResult = await runGate(
      baseEnv(),
      fakeApi(
        passingRoutes({
          [statusListPath(TARGET)]: [successStatus({ id: 1 }), untrustedFailure, otherBotFailure],
          [statusListPath(HEAD)]: [],
        })
      )
    );
    assert.equal(targetResult.ok, true);
  });

  it("lets the right creator's later failure override an earlier success on the PR head", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [
          successStatus({ id: 1, created_at: "2026-12-30T12:00:00Z" }),
          successStatus({ id: 2, state: "failure", created_at: "2026-12-30T13:00:00Z" }),
        ],
      }),
      /not success/
    );
  });

  it("lets the right creator's later failure override an earlier success on the target", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(TARGET)]: [
          successStatus({ id: 1, created_at: "2026-12-30T12:00:00Z" }),
          successStatus({ id: 2, state: "failure", created_at: "2026-12-30T13:00:00Z" }),
        ],
      }),
      /not success/
    );
  });

  it("denies a ref other than main", async () => {
    await expectDenied(baseEnv({ GITHUB_REF: "refs/heads/feature" }), passingRoutes(), /not refs\/heads\/main/);
  });

  it("denies a missing or short target SHA", async () => {
    await expectDenied(baseEnv({ TARGET_SHA: "" }), passingRoutes(), /TARGET_SHA/);
    await expectDenied(baseEnv({ TARGET_SHA: "abc123" }), passingRoutes(), /TARGET_SHA/);
  });

  it("denies missing credentials or API settings", async () => {
    await expectDenied(baseEnv({ GITHUB_TOKEN: "" }), passingRoutes(), /GITHUB_TOKEN/);
    await expectDenied(baseEnv({ GITHUB_API_URL: "" }), passingRoutes(), /GITHUB_API_URL/);
    await expectDenied(baseEnv({ GITHUB_REPOSITORY: "bad" }), passingRoutes(), /GITHUB_REPOSITORY/);
  });

  it("denies a commit that is no longer the tip of main", async () => {
    await expectDenied(baseEnv(), passingRoutes({ "/branches/main": { commit: { sha: "e".repeat(40) } } }), /not the current tip of main/);
  });

  it("denies a direct push with no merged pull request", async () => {
    await expectDenied(baseEnv(), passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: [] }), /direct pushes are not deployed/);
  });

  it("denies when the only associated pull request is unmerged or targets another base", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr({ merged_at: null })] }),
      /no merged pull request/
    );
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr({ base: { ref: "develop" } })] }),
      /no merged pull request/
    );
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr({ merge_commit_sha: "f".repeat(40) })] }),
      /no merged pull request/
    );
  });

  it("denies when more than one merged pull request claims the commit", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr(), mergedPr({ number: 8 })] }),
      /expected exactly one/
    );
  });

  it("denies a paginated pull request list", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: { body: [mergedPr()], link: '<x>; rel="next"' } }),
      /too many pull requests/
    );
  });

  it("denies when the deployed tree differs from the reviewed head tree and the target has no Francis status", async () => {
    await expectDenied(baseEnv(), passingRoutes({ ["/git/commits/" + HEAD]: { tree: { sha: OTHER_TREE } } }), /differs from the tree/);
  });

  it("denies a Francis status on the target that is not success, even if the head-and-tree path would pass", async () => {
    for (const state of ["pending", "failure", "error"]) {
      await expectDenied(
        baseEnv(),
        passingRoutes({ [statusListPath(TARGET)]: [successStatus({ state })] }),
        /not success/
      );
    }
  });

  it("denies an incomplete Francis status list on the target commit", async () => {
    const routes = passingRoutes({ [statusListPath(TARGET)]: fullStatusPage() });
    for (let page = 2; page <= 10; page++) routes[statusListPath(TARGET, page)] = fullStatusPage();
    await expectDenied(baseEnv(), routes, /incomplete/);
  });

  it("denies API errors when reading the target commit status", async () => {
    await expectDenied(baseEnv(), passingRoutes({ [statusListPath(TARGET)]: { status: 500 } }), /HTTP 500/);
    await expectDenied(baseEnv(), passingRoutes({ [statusListPath(TARGET)]: { throw: true } }), /request failed/);
    await expectDenied(baseEnv(), passingRoutes({ [statusListPath(TARGET)]: { badJson: true } }), /invalid JSON/);
    await expectDenied(
      baseEnv(),
      passingRoutes({ [statusListPath(TARGET)]: { body: { total_count: 1 } } }),
      /unexpected status response/
    );
  });

  it("denies a missing Francis status", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ [statusListPath(HEAD)]: [{ context: "ci/test", state: "success" }] }),
      /no francis\/security-review status/
    );
  });

  it("denies a Francis status that is not success", async () => {
    for (const state of ["pending", "failure", "error"]) {
      await expectDenied(
        baseEnv(),
        passingRoutes({ [statusListPath(HEAD)]: [successStatus({ state })] }),
        /not success/
      );
    }
  });

  it("uses the latest status for the context, so a later failure revokes an earlier pass", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        [statusListPath(HEAD)]: [
          successStatus({ id: 1, created_at: "2026-12-30T12:00:00Z" }),
          successStatus({ id: 2, state: "failure", created_at: "2026-12-30T13:00:00Z" }),
        ],
      }),
      /not success/
    );
  });

  it("passes when Francis recorded success on the merge commit and the PR head has no status", async () => {
    const result = await runGate(
      baseEnv(),
      fakeApi(
        passingRoutes({
          [statusListPath(HEAD)]: [],
          [statusListPath(TARGET)]: [successStatus()],
        })
      )
    );
    assert.equal(result.ok, true);
    assert.equal(result.target, TARGET);
  });

  it("denies an incomplete status list", async () => {
    const routes = passingRoutes({ [statusListPath(HEAD)]: fullStatusPage() });
    for (let page = 2; page <= 10; page++) routes[statusListPath(HEAD, page)] = fullStatusPage();
    await expectDenied(baseEnv(), routes, /incomplete/);
  });

  it("reads later status pages constructed by page number", async () => {
    const routes = passingRoutes({
      [statusListPath(HEAD)]: fullStatusPage(),
      [statusListPath(HEAD, 2)]: [successStatus({ id: 200 })],
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
  });

  it("denies API errors, network failures, and invalid JSON", async () => {
    await expectDenied(baseEnv(), passingRoutes({ [statusListPath(HEAD)]: { status: 500 } }), /HTTP 500/);
    await expectDenied(baseEnv(), passingRoutes({ "/branches/main": { status: 403 } }), /HTTP 403/);
    await expectDenied(baseEnv(), passingRoutes({ ["/git/commits/" + TARGET]: { throw: true } }), /request failed/);
    await expectDenied(baseEnv(), passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: { badJson: true } }), /invalid JSON/);
  });

  it("denies a pull request whose head SHA is missing", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + TARGET + "/pulls?per_page=100"]: [mergedPr({ head: {} })] }),
      /head commit/
    );
  });
});

describe("deploy workflow", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf8");

  function jobBlock(name) {
    const start = workflow.indexOf("\n  " + name + ":\n");
    assert.notEqual(start, -1, "job " + name + " is missing");
    const rest = workflow.slice(start + 1);
    const next = rest.slice(1).search(/\n  [A-Za-z0-9_-]+:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  }

  it("runs on CI workflow_run for main and manual dispatch only", () => {
    assert.match(workflow, /^on:\n  workflow_run:\n    workflows: \["CI"\]\n    types: \[completed\]\n    branches: \[main\]\n  workflow_dispatch:\n/m);
    assert.equal(/^  push:/m.test(workflow), false);
    assert.equal(/pull_request/.test(workflow), false);
    assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/);
    assert.match(workflow, /github\.event\.workflow_run\.event == 'push'/);
    assert.match(workflow, /github\.event\.workflow_run\.head_branch == 'main'/);
    assert.match(workflow, /github\.event\.workflow_run\.head_repository\.full_name == github\.repository/);
    for (const name of ["deploy-test", "francis-gate", "deploy"]) {
      const job = jobBlock(name);
      assert.match(job, /if: github\.event_name == 'workflow_dispatch' \|\| \(github\.event\.workflow_run\.conclusion == 'success' && github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main' && github\.event\.workflow_run\.head_repository\.full_name == github\.repository\)/);
    }
  });

  it("keeps top-level permissions read-only and never writes", () => {
    assert.match(workflow, /^permissions:\n  contents: read\n/m);
    assert.equal(/write/.test(workflow), false);
    assert.equal(/pull_request_target/.test(workflow), false);
    assert.equal(/continue-on-error/.test(workflow), false);
  });

  it("pins every action to a full commit SHA", () => {
    const uses = [...workflow.matchAll(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*(\S+)/gm)].map((m) => m[1]);
    assert.equal(uses.length >= 4, true);
    for (const action of uses) {
      assert.match(action, /^actions\/[A-Za-z0-9_.-]+@[0-9a-f]{40}$/, action);
    }
  });

  it("runs the Francis gate as its own job after tests", () => {
    const gate = jobBlock("francis-gate");
    assert.match(gate, /needs: deploy-test/);
    assert.match(gate, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    assert.match(gate, /path: trusted-gate/);
    assert.match(gate, /persist-credentials: false/);
    assert.match(gate, /node trusted-gate\/scripts\/francis-gate\.cjs/);
    assert.match(gate, /statuses: read/);
    assert.match(gate, /pull-requests: read/);
    assert.equal(/CLOUDFLARE/.test(gate), false, "the gate job must not see Cloudflare credentials");
    assert.equal(/secrets\./.test(gate), false, "the gate job must not reference secrets");
    assert.equal(/node scripts\/francis-gate\.cjs/.test(gate), false, "the gate job must not run the deployed commit's scripts");
    assert.equal(/ref: \$\{\{ github\.sha \}\}/.test(gate), false, "the gate job must not check out the deployed commit");
    assert.equal(/ref: \$\{\{ github\.event_name/.test(gate), false, "the gate job must not check out TARGET_SHA");
    assert.equal(/environment:/.test(gate), false);
    assert.match(gate, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
  });

  it("gates the deploy job on the Francis check and the production environment", () => {
    const deploy = jobBlock("deploy");
    assert.match(deploy, /needs: francis-gate/);
    assert.match(deploy, /environment:\n      name: production\n      url: https:\/\/[a-z0-9-]+\.pages\.dev\n/);
    assert.match(deploy, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    assert.match(deploy, /path: trusted-gate/);
    assert.match(deploy, /node trusted-gate\/scripts\/francis-gate\.cjs/);
    assert.match(deploy, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
    assert.match(deploy, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/);
    assert.match(deploy, /run: \.\/node_modules\/\.bin\/wrangler pages deploy site --project-name [a-z0-9-]+ --branch main/);
    assert.equal(workflow.includes("npx"), false, "the workflow must not resolve packages with npx");
    assert.equal(/echo[^\n]*\$\{?CLOUDFLARE_API_TOKEN/.test(deploy), false, "the token value must never be echoed");
    assert.equal(/echo[^\n]*\$\{?CLOUDFLARE_ACCOUNT_ID/.test(deploy), false, "the account ID value must never be echoed");
    assert.match(deploy, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
  });

  it("passes vars.FRANCIS_STATUS_CREATOR to both workflow gate steps", () => {
    const gate = jobBlock("francis-gate");
    const deploy = jobBlock("deploy");
    const gateStep = gate.slice(gate.indexOf("Require Francis security pass"));
    const deployStep = deploy.slice(deploy.indexOf("Re-check Francis security pass after approval"));
    assert.match(gateStep, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
    assert.match(deployStep, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
    assert.match(gate, /node trusted-gate\/scripts\/francis-gate\.cjs/);
    assert.match(deploy, /node trusted-gate\/scripts\/francis-gate\.cjs/);
  });

  it("orders the deploy steps so the gate and secret check run before wrangler", () => {
    const deploy = jobBlock("deploy");
    const gateAt = deploy.indexOf("node trusted-gate/scripts/francis-gate.cjs");
    const secretAt = deploy.indexOf("CLOUDFLARE_API_TOKEN is not set");
    const accountAt = deploy.indexOf("CLOUDFLARE_ACCOUNT_ID is missing or invalid");
    const installAt = deploy.indexOf("run: npm ci ");
    const wranglerAt = deploy.indexOf("./node_modules/.bin/wrangler pages deploy");
    assert.equal(gateAt > -1 && secretAt > gateAt && accountAt > secretAt && installAt > accountAt && wranglerAt > installAt, true);
  });
  it("installs the pinned Wrangler from the committed lockfile without the Cloudflare token", () => {
    const deploy = jobBlock("deploy");
    const start = deploy.indexOf("      - name: Install Wrangler from the lockfile");
    const end = deploy.indexOf("      - name: Deploy site/ to Cloudflare Pages");
    assert.equal(start > -1 && end > start, true);
    const install = deploy.slice(start, end);
    assert.equal(install.includes("run: npm ci --include=dev --ignore-scripts --no-audit --no-fund"), true);
    assert.equal(install.includes("CLOUDFLARE") || install.includes("secrets.") || install.includes("env:"), false);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
    assert.deepEqual(pkg.devDependencies, { wrangler: "4.177.0" });
    assert.deepEqual(lock.packages[""].devDependencies, pkg.devDependencies);
    assert.equal(lock.packages["node_modules/wrangler"].version, "4.177.0");
    for (const [name, entry] of Object.entries(lock.packages)) {
      if (!name) continue;
      assert.equal(entry.dev, true, name + " must be a development dependency");
      assert.equal(typeof entry.resolved === "string" && entry.resolved.startsWith("https://registry.npmjs.org/"), true, name);
      assert.match(entry.integrity || "", /^sha(256|384|512)-/, name);
    }
  });


  it("serializes eligible deploys without cancelling one in progress", () => {
    assert.match(
      workflow,
      /^concurrency:\n  group: \$\{\{ \(github\.event_name == 'workflow_dispatch' \|\| \(github\.event\.workflow_run\.conclusion == 'success' && github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main' && github\.event\.workflow_run\.head_repository\.full_name == github\.repository\)\) && 'pages-production-deploy' \|\| format\('pages-deploy-ignored-\{0\}', github\.run_id\) \}\}\n  cancel-in-progress: false\n/m
    );
    const ci = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
    assert.equal(/concurrency:/.test(ci), false, "CI must not share a concurrency group");
  });

  it("accepts only a whole-string 32-character lowercase hex Cloudflare account ID", () => {
    const deploy = jobBlock("deploy");
    const start = deploy.indexOf("      - name: Require a valid Cloudflare account ID\n");
    const end = deploy.indexOf("      - name: Install Wrangler from the lockfile\n");
    assert.equal(start > -1 && end > start, true, "account ID step is missing");
    const step = deploy.slice(start, end);
    assert.match(step, /^      - name: Require a valid Cloudflare account ID\n        shell: bash\n/m);
    assert.match(step, /\[\[ "\$CLOUDFLARE_ACCOUNT_ID" =~ \^\[0-9a-f\]\{32\}\$ \]\]/);
    assert.equal(step.includes("grep"), false, "the account ID check must not use line-based grep");
    assert.equal(/echo[^\n]*\$\{?CLOUDFLARE_ACCOUNT_ID/.test(step), false, "the account ID value must never be echoed");
    assert.match(step, /CLOUDFLARE_ACCOUNT_ID is missing or invalid; refusing to deploy\./);

    const marker = "        run: |\n";
    const runAt = step.indexOf(marker);
    assert.notEqual(runAt, -1, "account ID step run block is missing");
    const scriptLines = [];
    for (const line of step.slice(runAt + marker.length).split("\n")) {
      if (line.startsWith("          ")) scriptLines.push(line.slice(10));
      else if (line === "") scriptLines.push("");
      else break;
    }
    const script = scriptLines.join("\n");

    function runCheck(value) {
      return spawnSync("bash", ["--noprofile", "--norc", "-c", script], {
        env: { PATH: process.env.PATH, CLOUDFLARE_ACCOUNT_ID: value },
        encoding: "utf8",
      });
    }

    const valid = "0123456789abcdef0123456789abcdef";
    const accepted = runCheck(valid);
    assert.equal(accepted.status, 0, accepted.stderr);
    assert.equal(accepted.stdout.includes(valid), false);
    assert.equal(accepted.stderr.includes(valid), false);

    const rejected = [
      "",
      "not-an-account-id",
      "0123456789ABCDEF0123456789ABCDEF",
      "\n" + valid,
      valid + "\n",
      "junk\n" + valid,
      valid + "\njunk",
      "junk\n" + valid + "\nmore",
    ];
    for (const value of rejected) {
      const result = runCheck(value);
      assert.equal(result.status, 1, "expected rejection for " + JSON.stringify(value));
      assert.match(result.stdout, /CLOUDFLARE_ACCOUNT_ID is missing or invalid; refusing to deploy\./);
      if (value) {
        assert.equal(result.stdout.includes(value), false);
        assert.equal(result.stderr.includes(value), false);
      }
    }
  });
});
