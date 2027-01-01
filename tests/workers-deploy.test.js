"use strict";

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const WORKER_NAME = "smoky-mountain-steakhouse-demo";
const WORKER_URL = "https://smoky-mountain-steakhouse-demo.g14diat0r.workers.dev";

function parseJsonc(text) {
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  return JSON.parse(stripped);
}

describe("workers deploy workflow", () => {
  const workflow = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy-workers.yml"), "utf8");
  const pagesWorkflow = fs.readFileSync(path.join(ROOT, ".github/workflows/deploy.yml"), "utf8");

  function jobBlock(name) {
    const start = workflow.indexOf("\n  " + name + ":\n");
    assert.notEqual(start, -1, "job " + name + " is missing");
    const rest = workflow.slice(start + 1);
    const next = rest.slice(1).search(/\n  [A-Za-z0-9_-]+:\n/);
    return next === -1 ? rest : rest.slice(0, next + 1);
  }

  it("is named Deploy Workers and leaves the Pages workflow in place", () => {
    assert.match(workflow, /^name: Deploy Workers\n/);
    assert.match(pagesWorkflow, /^name: Deploy\n/);
    assert.match(pagesWorkflow, /run: \.\/node_modules\/\.bin\/wrangler pages deploy site --project-name [a-z0-9-]+ --branch main/);
    assert.match(pagesWorkflow, /^concurrency:\n  group: (?:pages-production-deploy|\$\{\{ \(github\.event_name == 'workflow_dispatch' \|\| \(github\.event\.workflow_run\.conclusion == 'success' && github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main' && github\.event\.workflow_run\.head_repository\.full_name == github\.repository\)\) && 'pages-production-deploy' \|\| format\('pages-deploy-ignored-\{0\}', github\.run_id\) \}\})\n  cancel-in-progress: false\n/m);
  });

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
    const pagesUses = [...pagesWorkflow.matchAll(/^[ \t]*(?:-[ \t]+)?uses:[ \t]*(\S+)/gm)].map((m) => m[1]);
    assert.deepEqual(uses, pagesUses);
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
    assert.match(deploy, /environment:\n      name: production\n      url: https:\/\/[a-z0-9-]+\.g14diat0r\.workers\.dev\n/);
    assert.match(deploy, new RegExp("url: " + WORKER_URL.replace(/\./g, "\\.")));
    assert.match(deploy, /ref: \$\{\{ github\.event\.repository\.default_branch \}\}/);
    assert.match(deploy, /path: trusted-gate/);
    assert.match(deploy, /node trusted-gate\/scripts\/francis-gate\.cjs/);
    assert.equal([...deploy.matchAll(/CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_WORKERS_API_TOKEN \}\}/g)].length, 2);
    assert.equal(/secrets\.CLOUDFLARE_API_TOKEN/.test(workflow), false, "the Workers workflow must not fall back to the Pages token");
    assert.match(pagesWorkflow, /CLOUDFLARE_API_TOKEN: \$\{\{ secrets\.CLOUDFLARE_API_TOKEN \}\}/);
    assert.match(deploy, /if \[ -z "\$\{CLOUDFLARE_API_TOKEN\}" \]; then/);
    assert.match(deploy, /CLOUDFLARE_API_TOKEN is not set on the production environment; refusing to deploy\./);
    assert.match(deploy, /CLOUDFLARE_ACCOUNT_ID: \$\{\{ vars\.CLOUDFLARE_ACCOUNT_ID \}\}/);
    assert.match(deploy, /name: Require a valid Cloudflare account ID\n        shell: bash\n/);
    assert.match(deploy, /if ! \[\[ "\$CLOUDFLARE_ACCOUNT_ID" =~ \^\[0-9a-f\]\{32\}\$ \]\]; then/);
    assert.match(deploy, /CLOUDFLARE_ACCOUNT_ID is missing or invalid; refusing to deploy\./);
    assert.match(deploy, /run: \.\/node_modules\/\.bin\/wrangler deploy\n/);
    assert.equal(/wrangler pages deploy/.test(workflow), false);
    assert.equal(workflow.includes("npx"), false, "the workflow must not resolve packages with npx");
    assert.equal(/echo[^\n]*\$\{?CLOUDFLARE_API_TOKEN/.test(deploy), false, "the token value must never be echoed");
    assert.equal(/echo[^\n]*\$\{?CLOUDFLARE_ACCOUNT_ID/.test(deploy), false, "the account ID value must never be echoed");
    assert.match(deploy, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
  });

  it("passes vars.FRANCIS_STATUS_CREATOR to both Workers gate steps", () => {
    const gate = jobBlock("francis-gate");
    const deploy = jobBlock("deploy");
    const gateStep = gate.slice(gate.indexOf("Require Francis security pass"));
    const deployStep = deploy.slice(deploy.indexOf("Re-check Francis security pass after approval"));
    assert.match(gateStep, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
    assert.match(deployStep, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
    assert.match(gate, /node trusted-gate\/scripts\/francis-gate\.cjs/);
    assert.match(deploy, /node trusted-gate\/scripts\/francis-gate\.cjs/);
    assert.match(pagesWorkflow, /FRANCIS_STATUS_CREATOR: \$\{\{ vars\.FRANCIS_STATUS_CREATOR \}\}/);
  });

  it("orders the deploy steps so the gate and secret check run before wrangler", () => {
    const deploy = jobBlock("deploy");
    const gateAt = deploy.indexOf("node trusted-gate/scripts/francis-gate.cjs");
    const secretAt = deploy.indexOf("CLOUDFLARE_API_TOKEN is not set");
    const accountAt = deploy.indexOf("CLOUDFLARE_ACCOUNT_ID is missing or invalid");
    const installAt = deploy.indexOf("run: npm ci ");
    const wranglerAt = deploy.indexOf("./node_modules/.bin/wrangler deploy");
    assert.equal(gateAt > -1 && secretAt > gateAt && accountAt > secretAt && installAt > accountAt && wranglerAt > installAt, true);
  });

  it("installs the pinned Wrangler from the committed lockfile without the Cloudflare token", () => {
    const deploy = jobBlock("deploy");
    const start = deploy.indexOf("      - name: Install Wrangler from the lockfile");
    const end = deploy.indexOf("      - name: Deploy site/ to Cloudflare Workers");
    assert.equal(start > -1 && end > start, true);
    const install = deploy.slice(start, end);
    assert.equal(install.includes("run: npm ci --include=dev --ignore-scripts --no-audit --no-fund"), true);
    assert.equal(install.includes("CLOUDFLARE") || install.includes("secrets.") || install.includes("env:"), false);

    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
    const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "package-lock.json"), "utf8"));
    assert.deepEqual(pkg.devDependencies, { wrangler: "4.177.0" });
    assert.deepEqual(lock.packages[""].devDependencies, pkg.devDependencies);
    assert.equal(lock.packages["node_modules/wrangler"].version, "4.177.0");
    assert.match(pkg.scripts.test, /tests\/workers-deploy\.test\.js/);
    for (const [name, entry] of Object.entries(lock.packages)) {
      if (!name) continue;
      assert.equal(entry.dev, true, name + " must be a development dependency");
      assert.equal(typeof entry.resolved === "string" && entry.resolved.startsWith("https://registry.npmjs.org/"), true, name);
      assert.match(entry.integrity || "", /^sha(256|384|512)-/, name);
    }
  });

  it("serializes Workers deploys in a group separate from Pages", () => {
    assert.match(workflow, /^concurrency:\n  group: \$\{\{ \(github\.event_name == 'workflow_dispatch' \|\| \(github\.event\.workflow_run\.conclusion == 'success' && github\.event\.workflow_run\.event == 'push' && github\.event\.workflow_run\.head_branch == 'main' && github\.event\.workflow_run\.head_repository\.full_name == github\.repository\)\) && 'workers-production-deploy' \|\| format\('workers-deploy-ignored-\{0\}', github\.run_id\) \}\}\n  cancel-in-progress: false\n/m);
    assert.equal(/pages-production-deploy/.test(workflow), false);
  });
});

describe("wrangler.jsonc", () => {
  const raw = fs.readFileSync(path.join(ROOT, "wrangler.jsonc"), "utf8");
  const config = parseJsonc(raw);

  it("is an assets-only Worker with the expected name, directory, and 404 handling", () => {
    assert.equal(config.name, WORKER_NAME);
    assert.equal(config.compatibility_date, "2027-01-01");
    assert.equal(Object.prototype.hasOwnProperty.call(config, "main"), false);
    assert.equal(typeof config.assets, "object");
    assert.equal(config.assets.directory, "./site");
    assert.equal(config.assets.not_found_handling, "404-page");
    assert.equal(config.assets.html_handling, "auto-trailing-slash");
    assert.equal(Object.prototype.hasOwnProperty.call(config.assets, "binding"), false);
    assert.equal(config.workers_dev, true);
    assert.equal(config.preview_urls, false);
    assert.equal(Object.prototype.hasOwnProperty.call(config, "routes"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(config, "route"), false);
    assert.equal(/"main"\s*:/.test(raw), false);
    assert.equal(/"binding"\s*:/.test(raw), false);
    assert.equal(/"routes?"\s*:/.test(raw), false);
    assert.equal(fs.existsSync(path.join(ROOT, "site/_headers")), true);
    assert.match(fs.readFileSync(path.join(ROOT, "site/_headers"), "utf8"), /^\s*! Access-Control-Allow-Origin\s*$/m);
  });
});
