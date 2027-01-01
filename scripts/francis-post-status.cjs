#!/usr/bin/env node
"use strict";

// Posts francis/security-review commit statuses as the Francis GitHub App.
// The app must be installed only on g14diat0r/wash-n-go-demo and
// g14diat0r/smoky-mountain-steakhouse-demo. This helper refuses other repos.
// The private key is read only from FRANCIS_APP_PRIVATE_KEY. No key file is used.
// Expected creator login comes from FRANCIS_STATUS_CREATOR, the same value
// stored in both repos as the FRANCIS_STATUS_CREATOR repository variable.
// It must match ^[a-z0-9-]+\[bot\]$.

const crypto = require("node:crypto");

const ALLOWED_REPOS = Object.freeze([
  "g14diat0r/wash-n-go-demo",
  "g14diat0r/smoky-mountain-steakhouse-demo",
]);
const ALLOWED_REPO_SET = new Set(ALLOWED_REPOS);
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const STATES = new Set(["success", "failure", "error", "pending"]);
const CONTEXT = "francis/security-review";
const DEFAULT_DESCRIPTIONS = Object.freeze({
  success: "Francis security review passed",
  failure: "Francis security review failed",
  error: "Francis security review error",
  pending: "Francis security review pending",
});
const API = "https://api.github.com";
const USER_AGENT = "francis-post-status";
const TIMEOUT_MS = 20000;
const ID_PATTERN = /^[0-9]+$/;
const CREATOR_PATTERN = /^[a-z0-9-]+\[bot\]$/;
const STATUS_PAGE_SIZE = 100;
const MAX_STATUS_PAGES = 10;
const KEY_ERROR = "FRANCIS_APP_PRIVATE_KEY is missing or invalid";
const VERIFY_ERROR = "status was posted but verification failed";
const REVOKE_WARNING =
  "warning: failed to revoke the installation token; the token expires within one hour";

class StatusError extends Error {}

function fail(message) {
  throw new StatusError(message);
}

function parseArgs(argv) {
  const out = { repo: "", sha: "", state: "", description: undefined };
  if (!Array.isArray(argv)) fail("invalid arguments");
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--repo" || arg === "--sha" || arg === "--state" || arg === "--description") {
      const value = argv[i + 1];
      if (value === undefined || String(value).startsWith("--")) fail("missing value for " + arg);
      out[arg.slice(2)] = value;
      i += 1;
    } else {
      fail("unknown argument");
    }
  }
  return out;
}

function validateInputs(input) {
  const repo = String(input.repo || "");
  if (!ALLOWED_REPO_SET.has(repo)) fail("repo is not an allowed demo repository");
  const sha = String(input.sha || "").toLowerCase();
  if (!SHA_PATTERN.test(sha)) fail("sha must be a 40-character hex commit SHA");
  const state = String(input.state || "");
  if (!STATES.has(state)) fail("state must be success, failure, error, or pending");
  const description = input.description === undefined ? DEFAULT_DESCRIPTIONS[state] : String(input.description);
  if (description.length > 140) fail("description must be 140 characters or fewer");
  return { repo, sha, state, description };
}

function rsaArmorBegin() {
  return "-----" + "BEGIN " + "RSA " + "PRIVATE " + "KEY" + "-----";
}

function rsaArmorEnd() {
  return "-----" + "END " + "RSA " + "PRIVATE " + "KEY" + "-----";
}

function pkcs8ArmorBegin() {
  return "-----" + "BEGIN " + "PRIVATE " + "KEY" + "-----";
}

function pkcs8ArmorEnd() {
  return "-----" + "END " + "PRIVATE " + "KEY" + "-----";
}

function wrapBase64(body, width) {
  const lines = [];
  for (let i = 0; i < body.length; i += width) {
    lines.push(body.slice(i, i + width));
  }
  return lines.join("\n");
}

function isStrictBase64(value) {
  if (typeof value !== "string" || value.length === 0 || value.length % 4 !== 0) return false;
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(value)) return false;
  try {
    return Buffer.from(value, "base64").toString("base64") === value;
  } catch {
    return false;
  }
}

function countToken(text, token) {
  let count = 0;
  let from = 0;
  while (from <= text.length) {
    const at = text.indexOf(token, from);
    if (at === -1) break;
    count += 1;
    from = at + token.length;
  }
  return count;
}

function looksLikePemArmor(pem) {
  return pem.includes("-----" + "BEGIN ") || pem.includes("-----" + "END ");
}

function rebuildStrictPem(pem) {
  const candidates = [
    { begin: rsaArmorBegin(), end: rsaArmorEnd() },
    { begin: pkcs8ArmorBegin(), end: pkcs8ArmorEnd() },
  ];
  let chosen = null;
  for (const candidate of candidates) {
    if (pem.startsWith(candidate.begin)) {
      chosen = candidate;
      break;
    }
  }
  if (!chosen) fail(KEY_ERROR);
  if (!pem.endsWith(chosen.end)) fail(KEY_ERROR);
  if (countToken(pem, chosen.begin) !== 1) fail(KEY_ERROR);
  if (countToken(pem, chosen.end) !== 1) fail(KEY_ERROR);
  for (const candidate of candidates) {
    if (candidate.begin === chosen.begin) continue;
    if (pem.includes(candidate.begin) || pem.includes(candidate.end)) fail(KEY_ERROR);
  }
  const inner = pem.slice(chosen.begin.length, pem.length - chosen.end.length);
  if (inner.includes("-----")) fail(KEY_ERROR);
  const body = inner.replace(/\s+/g, "");
  if (!isStrictBase64(body)) fail(KEY_ERROR);
  return chosen.begin + "\n" + wrapBase64(body, 64) + "\n" + chosen.end + "\n";
}

function armorBodyOnly(pem) {
  const body = pem.replace(/\s+/g, "");
  if (!isStrictBase64(body)) fail(KEY_ERROR);
  return rsaArmorBegin() + "\n" + wrapBase64(body, 64) + "\n" + rsaArmorEnd() + "\n";
}

function assertRsaPrivateKey(pem) {
  try {
    const keyObject = crypto.createPrivateKey(pem);
    if (!keyObject || keyObject.type !== "private" || keyObject.asymmetricKeyType !== "rsa") {
      fail(KEY_ERROR);
    }
  } catch {
    fail(KEY_ERROR);
  }
}

function loadPrivateKey(raw) {
  if (typeof raw !== "string") fail(KEY_ERROR);
  let pem = raw.trim();
  if (pem === "") fail(KEY_ERROR);
  pem = pem.replace(/\\r\\n/g, "\n").replace(/\\n/g, "\n").trim();
  if (pem === "") fail(KEY_ERROR);
  if (looksLikePemArmor(pem)) {
    pem = rebuildStrictPem(pem);
  } else {
    pem = armorBodyOnly(pem);
  }
  assertRsaPrivateKey(pem);
  return pem;
}

function validateCreator(raw) {
  if (raw === undefined || raw === null || String(raw) === "") fail("FRANCIS_STATUS_CREATOR is missing");
  const creator = String(raw);
  if (!CREATOR_PATTERN.test(creator)) fail("FRANCIS_STATUS_CREATOR is invalid");
  return creator;
}

function base64url(value) {
  return Buffer.from(value).toString("base64url");
}

function mintJwt(appId, privateKeyPem, nowSeconds) {
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({
      iat: nowSeconds - 60,
      exp: nowSeconds + 540,
      iss: String(appId),
    })
  );
  const signingInput = header + "." + payload;
  const signer = crypto.createSign("RSA-SHA256");
  signer.update(signingInput);
  signer.end();
  let signature;
  try {
    signature = signer.sign(privateKeyPem);
  } catch {
    fail(KEY_ERROR);
  }
  return signingInput + "." + base64url(signature);
}

function githubHeaders(authorization) {
  return {
    Accept: "application/vnd.github+json",
    Authorization: authorization,
    "X-GitHub-Api-Version": "2022-11-28",
    "User-Agent": USER_AGENT,
  };
}

async function githubFetch(fetchImpl, url, options) {
  try {
    return await fetchImpl(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    fail("GitHub API request failed");
  }
}

async function readJson(response) {
  try {
    return await response.json();
  } catch {
    fail("GitHub API returned an unreadable response");
  }
}

function headerValue(response, name) {
  if (!response || !response.headers) return "";
  const headers = response.headers;
  if (typeof headers.get === "function") {
    const value = headers.get(name);
    return value == null ? "" : String(value);
  }
  const lower = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (String(key).toLowerCase() === lower) return String(headers[key] == null ? "" : headers[key]);
  }
  return "";
}

function nextPageUrl(response, currentUrl) {
  const link = headerValue(response, "link");
  if (!link) return "";
  const parts = link.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>\s*;\s*rel="?next"?/i);
    if (!match) continue;
    let next;
    try {
      next = new URL(match[1], currentUrl);
    } catch {
      fail(VERIFY_ERROR);
    }
    if (next.origin !== API) fail(VERIFY_ERROR);
    return next.toString();
  }
  return "";
}

async function revokeToken(fetchImpl, token) {
  try {
    const response = await fetchImpl(API + "/installation/token", {
      method: "DELETE",
      headers: githubHeaders("Bearer " + token),
      redirect: "error",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return Boolean(response && response.ok);
  } catch {
    return false;
  }
}

function statusId(value) {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) return String(value);
  if (typeof value === "string" && ID_PATTERN.test(value) && value !== "0") return value;
  return "";
}

async function verifyPostedStatus(fetchImpl, token, repo, sha, postedId, expectedCreator) {
  const id = statusId(postedId);
  if (!id) fail(VERIFY_ERROR);

  let url = API + "/repos/" + repo + "/commits/" + sha + "/statuses?per_page=" + STATUS_PAGE_SIZE;
  for (let page = 0; page < MAX_STATUS_PAGES; page++) {
    let response;
    try {
      response = await githubFetch(fetchImpl, url, {
        method: "GET",
        headers: githubHeaders("Bearer " + token),
      });
    } catch {
      fail(VERIFY_ERROR);
    }
    if (!response || !response.ok) fail(VERIFY_ERROR);
    let body;
    try {
      body = await response.json();
    } catch {
      fail(VERIFY_ERROR);
    }
    if (!Array.isArray(body)) fail(VERIFY_ERROR);
    for (const item of body) {
      if (!item || statusId(item.id) !== id) continue;
      const login = item.creator && item.creator.login;
      const type = item.creator && item.creator.type;
      if (login !== expectedCreator || type !== "Bot") fail(VERIFY_ERROR);
      return login;
    }
    const next = nextPageUrl(response, url);
    if (!next) fail(VERIFY_ERROR);
    url = next;
  }
  fail(VERIFY_ERROR);
}

async function postStatus(options) {
  const env = options.env || {};
  const appId = env.FRANCIS_APP_ID;
  const installationId = env.FRANCIS_APP_INSTALLATION_ID;
  if (!appId) fail("FRANCIS_APP_ID is missing");
  if (!installationId) fail("FRANCIS_APP_INSTALLATION_ID is missing");
  if (!ID_PATTERN.test(String(appId))) fail("FRANCIS_APP_ID is invalid");
  if (!ID_PATTERN.test(String(installationId))) fail("FRANCIS_APP_INSTALLATION_ID is invalid");
  const expectedCreator = validateCreator(env.FRANCIS_STATUS_CREATOR);
  const pem = loadPrivateKey(env.FRANCIS_APP_PRIVATE_KEY);

  const inputs = validateInputs(options);
  const nowSeconds = options.nowSeconds == null ? Math.floor(Date.now() / 1000) : options.nowSeconds;
  const jwt = mintJwt(appId, pem, nowSeconds);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const repoName = inputs.repo.split("/")[1];

  let token = null;
  let result = null;
  let operationError = null;
  let revokeFailed = false;
  try {
    const tokenResponse = await githubFetch(
      fetchImpl,
      API + "/app/installations/" + installationId + "/access_tokens",
      {
        method: "POST",
        headers: {
          ...githubHeaders("Bearer " + jwt),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          repositories: [repoName],
          permissions: { statuses: "write" },
        }),
      }
    );
    if (!tokenResponse.ok) fail("GitHub API returned HTTP " + tokenResponse.status);
    const tokenBody = await readJson(tokenResponse);
    token = tokenBody && tokenBody.token;
    if (typeof token !== "string" || token === "") fail("GitHub API returned an unreadable response");

    const statusResponse = await githubFetch(
      fetchImpl,
      API + "/repos/" + inputs.repo + "/statuses/" + inputs.sha,
      {
        method: "POST",
        headers: {
          ...githubHeaders("Bearer " + token),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          state: inputs.state,
          context: CONTEXT,
          description: inputs.description,
        }),
      }
    );
    if (!statusResponse.ok) fail("GitHub API returned HTTP " + statusResponse.status);
    const statusBody = await readJson(statusResponse);
    const creator = await verifyPostedStatus(
      fetchImpl,
      token,
      inputs.repo,
      inputs.sha,
      statusBody && statusBody.id,
      expectedCreator
    );

    result = {
      repo: inputs.repo,
      sha: inputs.sha,
      state: inputs.state,
      context: CONTEXT,
      creator,
    };
  } catch (error) {
    operationError = error;
  } finally {
    if (token) revokeFailed = !(await revokeToken(fetchImpl, token));
  }

  if (operationError || revokeFailed) {
    const parts = [];
    if (operationError) {
      parts.push(operationError instanceof StatusError ? operationError.message : "unexpected error");
    }
    if (revokeFailed) parts.push(REVOKE_WARNING);
    fail(parts.join("\n"));
  }
  return result;
}

function formatSuccess(result) {
  return [
    "repo: " + result.repo,
    "sha: " + result.sha,
    "state: " + result.state,
    "context: " + result.context,
    "creator: " + result.creator,
  ].join("\n");
}

async function runCli(argv, env, fetchImpl, io) {
  const stdout = io && io.stdout ? io.stdout : process.stdout;
  const stderr = io && io.stderr ? io.stderr : process.stderr;
  try {
    const args = parseArgs(argv);
    const result = await postStatus({
      env,
      repo: args.repo,
      sha: args.sha,
      state: args.state,
      description: args.description,
      fetchImpl,
      nowSeconds: io && io.nowSeconds,
    });
    stdout.write(formatSuccess(result) + "\n");
    return 0;
  } catch (error) {
    const message = error instanceof StatusError ? error.message : "unexpected error";
    stderr.write(message + "\n");
    return 1;
  }
}

module.exports = {
  ALLOWED_REPOS,
  CONTEXT,
  DEFAULT_DESCRIPTIONS,
  parseArgs,
  validateInputs,
  loadPrivateKey,
  validateCreator,
  mintJwt,
  postStatus,
  runCli,
};

if (require.main === module) {
  runCli(process.argv.slice(2), process.env, globalThis.fetch).then((code) => {
    process.exitCode = code;
  });
}
