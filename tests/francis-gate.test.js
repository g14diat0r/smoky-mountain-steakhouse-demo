"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { runGate } = require("../scripts/francis-gate.cjs");

const ROOT = path.resolve(__dirname, "..");
const TARGET = "a".repeat(40);
const HEAD = "b".repeat(40);
const TREE = "c".repeat(40);
const OTHER_TREE = "d".repeat(40);
const API = "https://api.github.test";
const REPO = "owner/repo";

function baseEnv(overrides = {}) {
  return {
    GITHUB_API_URL: API,
    GITHUB_REPOSITORY: REPO,
    GITHUB_TOKEN: "test-token",
    GITHUB_REF: "refs/heads/main",
    TARGET_SHA: TARGET,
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
  return { context: "francis/security-review", state: "success", ...overrides };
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
    ["/commits/" + HEAD + "/status"]: { total_count: 1, statuses: [successStatus()] },
    ...overrides,
  };
}

async function expectDenied(env, routes, pattern) {
  await assert.rejects(() => runGate(env, fakeApi(routes)), (error) => {
    assert.match(error.message, pattern);
    return true;
  });
}

describe("francis-gate", () => {
  it("passes when the merged PR head has a successful Francis status and the trees match", async () => {
    const result = await runGate(baseEnv(), fakeApi(passingRoutes()));
    assert.equal(result.ok, true);
    assert.equal(result.pr, 7);
    assert.equal(result.head, HEAD);
  });

  it("sends the token only as an Authorization header and uses GET", async () => {
    const api = fakeApi(passingRoutes());
    await runGate(baseEnv(), api);
    assert.equal(api.calls.length, 5);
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
      ["/commits/" + TARGET + "/status"]: { total_count: 1, statuses: [successStatus()] },
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
  });

  it("matches the status context case-insensitively", async () => {
    const routes = passingRoutes({
      ["/commits/" + HEAD + "/status"]: { total_count: 1, statuses: [successStatus({ context: "Francis/Security-Review" })] },
    });
    const result = await runGate(baseEnv(), fakeApi(routes));
    assert.equal(result.ok, true);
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

  it("denies when the deployed tree differs from the reviewed head tree", async () => {
    await expectDenied(baseEnv(), passingRoutes({ ["/git/commits/" + HEAD]: { tree: { sha: OTHER_TREE } } }), /differs from the tree/);
  });

  it("denies a missing Francis status", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + HEAD + "/status"]: { total_count: 1, statuses: [{ context: "ci/test", state: "success" }] } }),
      /no francis\/security-review status/
    );
  });

  it("denies a Francis status that is not success", async () => {
    for (const state of ["pending", "failure", "error"]) {
      await expectDenied(
        baseEnv(),
        passingRoutes({ ["/commits/" + HEAD + "/status"]: { total_count: 1, statuses: [successStatus({ state })] } }),
        /not success/
      );
    }
  });

  it("uses the latest status for the context, so a later failure revokes an earlier pass", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        ["/commits/" + HEAD + "/status"]: { total_count: 2, statuses: [successStatus({ state: "failure" }), successStatus()] },
      }),
      /not success/
    );
  });

  it("denies a pass recorded on the merge commit instead of the PR head", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({
        ["/commits/" + HEAD + "/status"]: { total_count: 0, statuses: [] },
        ["/commits/" + TARGET + "/status"]: { total_count: 1, statuses: [successStatus()] },
      }),
      /no francis\/security-review status/
    );
  });

  it("denies an incomplete status list", async () => {
    await expectDenied(
      baseEnv(),
      passingRoutes({ ["/commits/" + HEAD + "/status"]: { total_count: 40, statuses: [successStatus()] } }),
      /incomplete/
    );
  });

  it("denies API errors, network failures, and invalid JSON", async () => {
    await expectDenied(baseEnv(), passingRoutes({ ["/commits/" + HEAD + "/status"]: { status: 500 } }), /HTTP 500/);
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

  it("runs on pushes to main and manual dispatch only", () => {
    assert.match(workflow, /^on:\n  push:\n    branches: \[main\]\n  workflow_dispatch:\n/m);
    assert.equal(/pull_request/.test(workflow), false);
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
    assert.match(gate, /node scripts\/francis-gate\.cjs/);
    assert.match(gate, /statuses: read/);
    assert.match(gate, /pull-requests: read/);
    assert.equal(/CLOUDFLARE/.test(gate), false, "the gate job must not see Cloudflare credentials");
    assert.equal(/environment:/.test(gate), false);
  });

  it("gates the deploy job on the Francis check and the production environment", () => {
    const deploy = jobBlock("deploy");
    assert.match(deploy, /needs: francis-gate/);
    assert.match(deploy, /environment:\n      name: production\n      url: https:\/\/[a-z0-9-]+\.pages\.dev\n/);
    assert.match(deploy, /node scripts\/francis-gate\.cjs/);
    assert.match(deploy, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
    assert.match(deploy, /run: \.\/node_modules\/\.bin\/wrangler pages deploy site --project-name [a-z0-9-]+ --branch main/);
    assert.equal(workflow.includes("npx"), false, "the workflow must not resolve packages with npx");
    assert.equal(/echo[^\n]*\$\{?CLOUDFLARE_API_TOKEN/.test(deploy), false, "the token value must never be echoed");
  });

  it("orders the deploy steps so the gate and secret check run before wrangler", () => {
    const deploy = jobBlock("deploy");
    const gateAt = deploy.indexOf("node scripts/francis-gate.cjs");
    const secretAt = deploy.indexOf("CLOUDFLARE_API_TOKEN is not set");
    const installAt = deploy.indexOf("run: npm ci ");
    const wranglerAt = deploy.indexOf("./node_modules/.bin/wrangler pages deploy");
    assert.equal(gateAt > -1 && secretAt > gateAt && installAt > secretAt && wranglerAt > installAt, true);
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


  it("serializes deploys without cancelling one in progress", () => {
    assert.match(workflow, /^concurrency:\n  group: pages-production-deploy\n  cancel-in-progress: false\n/m);
  });
});
