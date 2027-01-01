#!/usr/bin/env node
"use strict";

// Francis-pass gate for production deploys.
//
// Passes only when the commit being deployed is the current tip of main and
// came from exactly one merged pull request into main, and either:
// - the latest "francis/security-review" commit status on TARGET_SHA itself,
//   created by the GitHub App bot named in FRANCIS_STATUS_CREATOR, is
//   "success", or
// - TARGET_SHA has no such trusted status, the pull request's final head
//   commit carries a latest trusted status of "success", and the deployed
//   commit's tree is identical to that reviewed head's tree.
// If TARGET_SHA has a latest trusted status that is not success, the gate
// denies immediately. Statuses from any other creator, or with no creator,
// are ignored. FRANCIS_STATUS_CREATOR must be set to a GitHub App bot login
// before any API call. There is no fallback creator. Every other outcome,
// including any API or input error, exits non-zero.

const STATUS_CONTEXT = "francis/security-review";
const APP_BOT_LOGIN = /^[a-z0-9-]+\[bot\]$/;
const REQUIRED_REF = "refs/heads/main";
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const STATUS_PER_PAGE = 100;
const MAX_STATUS_PAGES = 10;
const CREATED_AT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

class GateError extends Error {}

function deny(reason) {
  throw new GateError(reason);
}

function short(sha) {
  return typeof sha === "string" ? sha.slice(0, 12) : String(sha);
}

function readStatusCreator(env) {
  if (!env || !Object.prototype.hasOwnProperty.call(env, "FRANCIS_STATUS_CREATOR") || env.FRANCIS_STATUS_CREATOR == null) {
    deny("FRANCIS_STATUS_CREATOR is unset");
  }
  const value = env.FRANCIS_STATUS_CREATOR;
  if (typeof value !== "string" || value === "") deny("FRANCIS_STATUS_CREATOR is empty");
  if (!APP_BOT_LOGIN.test(value)) deny("FRANCIS_STATUS_CREATOR must be a GitHub App bot login");
  return value;
}

function createClient(env, fetchImpl) {
  const api = String(env.GITHUB_API_URL || "").replace(/\/+$/, "");
  const repo = String(env.GITHUB_REPOSITORY || "");
  const token = String(env.GITHUB_TOKEN || "");
  if (!/^https:\/\//.test(api)) deny("GITHUB_API_URL is missing or not an https URL");
  if (!REPO_PATTERN.test(repo)) deny("GITHUB_REPOSITORY is missing or malformed");
  if (!token) deny("GITHUB_TOKEN is missing");

  return async function get(path) {
    let response;
    try {
      response = await fetchImpl(api + "/repos/" + repo + path, {
        method: "GET",
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: "Bearer " + token,
          "X-GitHub-Api-Version": "2022-11-28",
          "User-Agent": "francis-gate",
        },
        redirect: "error",
        signal: AbortSignal.timeout(20000),
      });
    } catch (error) {
      deny("GitHub API request failed for " + path + ": " + (error && error.message ? error.message : "unknown error"));
    }
    if (!response.ok) deny("GitHub API returned HTTP " + response.status + " for " + path);
    let body;
    try {
      body = await response.json();
    } catch {
      deny("GitHub API returned invalid JSON for " + path);
    }
    const link = (response.headers && response.headers.get && response.headers.get("link")) || "";
    return { body, link };
  };
}

function statusId(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && /^[0-9]+$/.test(value)) return Number(value);
  return null;
}

function parseCreatedAt(value) {
  if (typeof value !== "string" || !CREATED_AT_PATTERN.test(value)) return NaN;
  return Date.parse(value);
}

async function listCommitStatuses(get, sha) {
  const statuses = [];
  for (let page = 1; page <= MAX_STATUS_PAGES; page++) {
    const path = "/commits/" + sha + "/statuses?per_page=" + STATUS_PER_PAGE + "&page=" + page;
    const body = (await get(path)).body;
    if (!Array.isArray(body)) deny("unexpected status response for " + short(sha));
    if (body.length > STATUS_PER_PAGE) deny("status list for " + short(sha) + " is incomplete");
    for (const item of body) statuses.push(item);
    if (body.length < STATUS_PER_PAGE) return statuses;
  }
  deny("status list for " + short(sha) + " is incomplete");
}

function latestFrancisStatusFrom(statuses, sha, statusCreator) {
  const matching = [];
  for (const status of statuses) {
    if (!status || String(status.context || "").toLowerCase() !== STATUS_CONTEXT) continue;
    const creator = status.creator;
    const login = creator && creator.login;
    if (login !== statusCreator) continue;
    if (!creator || creator.type !== "Bot") continue;
    const created = parseCreatedAt(status.created_at);
    if (!Number.isFinite(created)) deny("invalid created_at on " + STATUS_CONTEXT + " status for " + short(sha));
    matching.push({ status, created, id: statusId(status.id) });
  }
  if (matching.length === 0) return null;

  matching.sort((a, b) => {
    if (a.created !== b.created) return b.created - a.created;
    if (a.id !== null && b.id !== null && a.id !== b.id) return b.id - a.id;
    return 0;
  });

  const latest = matching[0];
  for (let i = 1; i < matching.length; i++) {
    const other = matching[i];
    if (other.created !== latest.created) break;
    const comparable = latest.id !== null && other.id !== null && latest.id !== other.id;
    if (!comparable && String(latest.status.state) !== String(other.status.state)) {
      deny("ambiguous " + STATUS_CONTEXT + " statuses for " + short(sha));
    }
  }
  return latest.status;
}

async function latestFrancisStatus(get, sha, statusCreator) {
  return latestFrancisStatusFrom(await listCommitStatuses(get, sha), sha, statusCreator);
}

async function runGate(env, fetchImpl) {
  const notes = [];
  const statusCreator = readStatusCreator(env);

  const ref = String(env.GITHUB_REF || "");
  if (ref !== REQUIRED_REF) deny("ref is " + (ref || "(missing)") + ", not " + REQUIRED_REF);

  const target = String(env.TARGET_SHA || "").toLowerCase();
  if (!SHA_PATTERN.test(target)) deny("TARGET_SHA is missing or not a full 40-character commit SHA");

  const get = createClient(env, fetchImpl);

  const main = (await get("/branches/main")).body;
  const tip = main && main.commit && String(main.commit.sha || "").toLowerCase();
  if (!SHA_PATTERN.test(tip || "")) deny("could not read the tip of main");
  if (tip !== target) deny("commit " + short(target) + " is not the current tip of main (" + short(tip) + ")");
  notes.push("Target " + target + " is the current tip of main.");

  const commit = (await get("/git/commits/" + target)).body;
  const targetTree = commit && commit.tree && String(commit.tree.sha || "").toLowerCase();
  if (!SHA_PATTERN.test(targetTree || "")) deny("could not read the tree of " + short(target));

  const pullsResponse = await get("/commits/" + target + "/pulls?per_page=100");
  if (/rel="next"/.test(pullsResponse.link)) deny("too many pull requests are associated with " + short(target) + " to check safely");
  if (!Array.isArray(pullsResponse.body)) deny("unexpected response when listing pull requests for " + short(target));

  const merged = pullsResponse.body.filter(
    (pr) => pr && pr.merged_at && pr.base && pr.base.ref === "main" && String(pr.merge_commit_sha || "").toLowerCase() === target
  );
  if (merged.length === 0) {
    deny("no merged pull request into main produced " + short(target) + " (direct pushes are not deployed)");
  }
  if (merged.length > 1) {
    deny(merged.length + " merged pull requests claim " + short(target) + "; expected exactly one");
  }
  const pr = merged[0];
  const head = pr.head && String(pr.head.sha || "").toLowerCase();
  if (!SHA_PATTERN.test(head || "")) deny("could not read the head commit of pull request #" + pr.number);
  notes.push("Commit came from merged pull request #" + pr.number + ", final head " + head + ".");

  const latestOnTarget = await latestFrancisStatus(get, target, statusCreator);
  if (latestOnTarget) {
    if (latestOnTarget.state !== "success") {
      deny("latest " + STATUS_CONTEXT + " status on " + short(target) + " is " + String(latestOnTarget.state) + ", not success");
    }
    notes.push("Latest " + STATUS_CONTEXT + " status on " + target + " is success.");
    return { ok: true, pr: pr.number, head, target, notes };
  }

  const headCommit = (await get("/git/commits/" + head)).body;
  const headTree = headCommit && headCommit.tree && String(headCommit.tree.sha || "").toLowerCase();
  if (!SHA_PATTERN.test(headTree || "")) deny("could not read the tree of reviewed head " + short(head));
  if (headTree !== targetTree) {
    deny("tree of " + short(target) + " differs from the tree of reviewed head " + short(head) + " of pull request #" + pr.number);
  }
  notes.push("Deployed tree " + targetTree + " is identical to the reviewed head's tree.");

  const latest = await latestFrancisStatus(get, head, statusCreator);
  if (!latest) deny("no " + STATUS_CONTEXT + " status on reviewed head " + short(head) + " of pull request #" + pr.number);
  if (latest.state !== "success") {
    deny("latest " + STATUS_CONTEXT + " status on " + short(head) + " is " + String(latest.state) + ", not success");
  }
  notes.push("Latest " + STATUS_CONTEXT + " status on " + head + " is success.");

  return { ok: true, pr: pr.number, head, target, notes };
}

async function main() {
  try {
    const result = await runGate(process.env, globalThis.fetch);
    for (const note of result.notes) console.log("francis-gate: " + note);
    console.log("francis-gate: PASS");
  } catch (error) {
    const reason = error instanceof GateError ? error.message : "unexpected error: " + (error && error.message ? error.message : String(error));
    console.log("francis-gate: FAIL CLOSED: " + reason);
    process.exitCode = 1;
  }
}

module.exports = { runGate, STATUS_CONTEXT };

if (require.main === module) {
  main();
}
