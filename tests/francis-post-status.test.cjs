"use strict";

const { describe, it, before } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const {
  mintJwt,
  postStatus,
  runCli,
  loadPrivateKey,
  CONTEXT,
} = require("../scripts/francis-post-status.cjs");

const REPO = "g14diat0r/wash-n-go-demo";
const SHA = "a".repeat(40);
const APP_ID = "4242";
const INSTALLATION_ID = "8484";
const TOKEN = "ghs_installation_token_secret_value";
const CREATOR = "francis-security-review[bot]";
const STATUS_ID = 424242;
const TOKEN_URL = "https://api.github.com/app/installations/" + INSTALLATION_ID + "/access_tokens";
const POST_STATUS_URL = "https://api.github.com/repos/" + REPO + "/statuses/" + SHA;
const READBACK_URL = "https://api.github.com/repos/" + REPO + "/commits/" + SHA + "/statuses?per_page=100";
const REVOKE_URL = "https://api.github.com/installation/token";
const VERIFY_ERROR = "status was posted but verification failed";
const REVOKE_WARNING =
  "warning: failed to revoke the installation token; the token expires within one hour";
const KEY_ERROR = "FRANCIS_APP_PRIVATE_KEY is missing or invalid";

function collectIo() {
  let stdout = "";
  let stderr = "";
  return {
    stdout: { write(chunk) { stdout += String(chunk); } },
    stderr: { write(chunk) { stderr += String(chunk); } },
    text() { return stdout + stderr; },
    out() { return stdout; },
    err() { return stderr; },
  };
}

function jsonResponse(status, body, headers) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: headers || { get() { return null; } },
    json: async () => body,
  };
}

function postedStatus(overrides = {}) {
  return {
    id: STATUS_ID,
    state: "success",
    context: CONTEXT,
    creator: { login: CREATOR, type: "Bot" },
    ...overrides,
  };
}

function assertNoSecrets(text, secrets) {
  for (const secret of secrets) {
    if (!secret) continue;
    assert.equal(text.includes(secret), false);
  }
  assert.equal(text.includes("BEGIN"), false);
  assert.equal(text.includes("Bearer"), false);
}

describe("francis-post-status", () => {
  let privateKey;
  let publicKey;
  let pem;

  before(() => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    privateKey = pair.privateKey;
    publicKey = pair.publicKey;
    pem = privateKey.export({ type: "pkcs1", format: "pem" });
  });

  function env(overrides = {}) {
    return {
      FRANCIS_APP_ID: APP_ID,
      FRANCIS_APP_PRIVATE_KEY: pem,
      FRANCIS_APP_INSTALLATION_ID: INSTALLATION_ID,
      FRANCIS_STATUS_CREATOR: CREATOR,
      ...overrides,
    };
  }

  function mockFetch(handlers) {
    const calls = [];
    const impl = async (url, options) => {
      calls.push({ url, options });
      if (typeof handlers === "function") return handlers(url, options, calls);
      const handler = handlers[url];
      if (!handler) {
        return jsonResponse(404, { message: "unexpected " + url });
      }
      return handler(url, options, calls);
    };
    impl.calls = calls;
    return impl;
  }

  function successFetch(options = {}) {
    const creator = options.creator || { login: CREATOR, type: "Bot" };
    const readback = options.readback === undefined ? [postedStatus({ creator })] : options.readback;
    return mockFetch((url) => {
      if (url === TOKEN_URL) {
        return jsonResponse(201, { token: TOKEN, expires_at: "2027-01-01T16:00:00Z" });
      }
      if (
        url === POST_STATUS_URL ||
        url === "https://api.github.com/repos/g14diat0r/smoky-mountain-steakhouse-demo/statuses/" + SHA
      ) {
        return jsonResponse(201, postedStatus({ creator, id: options.postId === undefined ? STATUS_ID : options.postId }));
      }
      if (
        url === READBACK_URL ||
        url === "https://api.github.com/repos/g14diat0r/smoky-mountain-steakhouse-demo/commits/" + SHA + "/statuses?per_page=100"
      ) {
        if (options.readbackStatus && options.readbackStatus !== 200) {
          return jsonResponse(options.readbackStatus, { message: "readback failed" });
        }
        return jsonResponse(200, readback);
      }
      if (url === REVOKE_URL) {
        if (options.revoke === "http") return jsonResponse(500, { message: "revoke failed " + TOKEN });
        if (options.revoke === "network") throw new Error("revoke network " + TOKEN);
        return jsonResponse(204, {});
      }
      return jsonResponse(500, { message: "unexpected endpoint" });
    });
  }

  function decodeJwt(jwt) {
    const parts = jwt.split(".");
    assert.equal(parts.length, 3);
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const verifier = crypto.createVerify("RSA-SHA256");
    verifier.update(parts[0] + "." + parts[1]);
    verifier.end();
    const ok = verifier.verify(publicKey, Buffer.from(parts[2], "base64url"));
    return { header, payload, ok, jwt };
  }

  function jwtFromCalls(fetchImpl) {
    const tokenCall = fetchImpl.calls.find((call) => call.url === TOKEN_URL);
    if (!tokenCall) return "";
    const authorization = tokenCall.options.headers.Authorization || "";
    return authorization.startsWith("Bearer ") ? authorization.slice("Bearer ".length) : "";
  }

  it("mints an RS256 JWT with the required claims and a valid signature", () => {
    const now = 1_800_000_000;
    const jwt = mintJwt(APP_ID, pem, now);
    const decoded = decodeJwt(jwt);
    assert.equal(decoded.ok, true);
    assert.deepEqual(decoded.header, { alg: "RS256", typ: "JWT" });
    assert.equal(decoded.payload.iat, now - 60);
    assert.equal(decoded.payload.exp, now + 540);
    assert.equal(decoded.payload.iss, APP_ID);
    assert.equal(jwt.includes("+") || jwt.includes("/") || jwt.includes("="), false);
  });

  it("posts a restricted installation token and commit status, verifies creator, then revokes the token", async () => {
    const fetchImpl = successFetch();
    const now = 1_800_000_100;
    const result = await postStatus({
      env: env(),
      repo: REPO,
      sha: SHA,
      state: "success",
      fetchImpl,
      nowSeconds: now,
    });
    assert.deepEqual(result, {
      repo: REPO,
      sha: SHA,
      state: "success",
      context: CONTEXT,
      creator: CREATOR,
    });
    assert.equal(fetchImpl.calls.length, 4);

    const tokenCall = fetchImpl.calls[0];
    assert.equal(tokenCall.url, TOKEN_URL);
    assert.equal(tokenCall.options.method, "POST");
    assert.equal(tokenCall.options.redirect, "error");
    assert.equal(tokenCall.options.headers.Accept, "application/vnd.github+json");
    assert.equal(tokenCall.options.headers["X-GitHub-Api-Version"], "2022-11-28");
    assert.equal(tokenCall.options.headers["User-Agent"], "francis-post-status");
    assert.equal(tokenCall.options.headers.Authorization.startsWith("Bearer "), true);
    const jwt = tokenCall.options.headers.Authorization.slice("Bearer ".length);
    const decoded = decodeJwt(jwt);
    assert.equal(decoded.ok, true);
    assert.equal(decoded.payload.iss, APP_ID);
    assert.equal(decoded.payload.iat, now - 60);
    assert.equal(decoded.payload.exp, now + 540);
    assert.deepEqual(JSON.parse(tokenCall.options.body), {
      repositories: ["wash-n-go-demo"],
      permissions: { statuses: "write" },
    });

    const statusCall = fetchImpl.calls[1];
    assert.equal(statusCall.url, POST_STATUS_URL);
    assert.equal(statusCall.options.method, "POST");
    assert.equal(statusCall.options.redirect, "error");
    assert.equal(statusCall.options.headers.Authorization, "Bearer " + TOKEN);
    assert.equal(statusCall.options.headers.Accept, "application/vnd.github+json");
    assert.equal(statusCall.options.headers["X-GitHub-Api-Version"], "2022-11-28");
    assert.equal(statusCall.options.headers["User-Agent"], "francis-post-status");
    assert.deepEqual(JSON.parse(statusCall.options.body), {
      state: "success",
      context: CONTEXT,
      description: "Francis security review passed",
    });

    const readCall = fetchImpl.calls[2];
    assert.equal(readCall.url, READBACK_URL);
    assert.equal(readCall.options.method, "GET");
    assert.equal(readCall.options.headers.Authorization, "Bearer " + TOKEN);
    assert.equal(readCall.options.redirect, "error");

    const revokeCall = fetchImpl.calls[3];
    assert.equal(revokeCall.url, REVOKE_URL);
    assert.equal(revokeCall.options.method, "DELETE");
    assert.equal(revokeCall.options.headers.Authorization, "Bearer " + TOKEN);
    assert.equal(revokeCall.options.redirect, "error");
  });

  it("prints only repo, sha, state, context, and creator on success", async () => {
    const fetchImpl = successFetch();
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "failure", "--description", "Needs another look"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 0);
    assert.equal(
      io.out(),
      ["repo: " + REPO, "sha: " + SHA, "state: " + "failure", "context: " + CONTEXT, "creator: " + CREATOR, ""].join("\n")
    );
    assert.equal(io.err(), "");
    assertNoSecrets(io.text(), [pem, TOKEN, jwtFromCalls(fetchImpl)]);
  });

  it("does not leak secrets or raw bodies when GitHub returns an error", async () => {
    const fetchImpl = mockFetch((url) => {
      if (url.includes("/access_tokens")) {
        return jsonResponse(201, { token: TOKEN });
      }
      if (url.includes("/statuses/") && !url.includes("/commits/")) {
        return {
          ok: false,
          status: 403,
          json: async () => ({ message: "secret body " + TOKEN + " " + pem }),
        };
      }
      return jsonResponse(204, {});
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.equal(io.err(), "GitHub API returned HTTP 403\n");
    const text = io.text();
    assertNoSecrets(text, [pem, TOKEN, jwtFromCalls(fetchImpl)]);
    assert.equal(text.includes("secret body"), false);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
  });

  it("rejects invalid repo, sha, state, and overlong description before any network call", async () => {
    const cases = [
      { argv: ["--repo", "g14diat0r/other-demo", "--sha", SHA, "--state", "success"], pattern: /allowed demo repository/ },
      { argv: ["--repo", REPO, "--sha", "abc", "--state", "success"], pattern: /40-character hex/ },
      { argv: ["--repo", REPO, "--sha", SHA, "--state", "ok"], pattern: /state must be/ },
      { argv: ["--repo", REPO, "--sha", SHA, "--state", "success", "--description", "x".repeat(141)], pattern: /140 characters/ },
    ];
    for (const item of cases) {
      const fetchImpl = successFetch();
      const io = collectIo();
      const code = await runCli(item.argv, env(), fetchImpl, io);
      assert.equal(code, 1);
      assert.match(io.err(), item.pattern);
      assert.equal(fetchImpl.calls.length, 0);
    }
  });

  it("exits nonzero with a short message when required env is missing", async () => {
    for (const missing of ["FRANCIS_APP_ID", "FRANCIS_APP_PRIVATE_KEY", "FRANCIS_APP_INSTALLATION_ID", "FRANCIS_STATUS_CREATOR"]) {
      const current = env();
      delete current[missing];
      const fetchImpl = successFetch();
      const io = collectIo();
      const code = await runCli(["--repo", REPO, "--sha", SHA, "--state", "pending"], current, fetchImpl, io);
      assert.equal(code, 1);
      if (missing === "FRANCIS_APP_PRIVATE_KEY") assert.match(io.err(), /FRANCIS_APP_PRIVATE_KEY is missing or invalid/);
      else assert.match(io.err(), new RegExp(missing + " is missing"));
      assert.equal(fetchImpl.calls.length, 0);
    }
  });

  it("accepts an env key with literal newlines", async () => {
    assert.equal(pem.includes("\n"), true);
    const fetchImpl = successFetch();
    const result = await postStatus({
      env: env({ FRANCIS_APP_PRIVATE_KEY: "\n" + pem + "\n" }),
      repo: REPO,
      sha: SHA,
      state: "success",
      fetchImpl,
    });
    assert.equal(result.creator, CREATOR);
    assert.equal(decodeJwt(jwtFromCalls(fetchImpl)).ok, true);
  });

  it("accepts an env key with CRLF literal newlines", async () => {
    const crlf = pem.replace(/\n/g, "\r\n");
    const fetchImpl = successFetch();
    const result = await postStatus({
      env: env({ FRANCIS_APP_PRIVATE_KEY: crlf }),
      repo: "g14diat0r/smoky-mountain-steakhouse-demo",
      sha: SHA,
      state: "pending",
      fetchImpl,
    });
    assert.equal(result.repo, "g14diat0r/smoky-mountain-steakhouse-demo");
    assert.equal(result.state, "pending");
    assert.deepEqual(JSON.parse(fetchImpl.calls[0].options.body).repositories, ["smoky-mountain-steakhouse-demo"]);
  });

  it("accepts an env key with \\n escapes", async () => {
    const escaped = pem.trim().replace(/\n/g, "\\n");
    assert.equal(escaped.includes("\n"), false);
    assert.equal(loadPrivateKey("  " + escaped + "  ").includes("\n"), true);
    const fetchImpl = successFetch();
    const result = await postStatus({
      env: env({ FRANCIS_APP_PRIVATE_KEY: escaped }),
      repo: REPO,
      sha: SHA,
      state: "success",
      fetchImpl,
    });
    assert.equal(result.creator, CREATOR);
    assert.equal(decodeJwt(jwtFromCalls(fetchImpl)).ok, true);
  });

  it("accepts an env key with \\r\\n escapes", async () => {
    const escaped = pem.trim().replace(/\n/g, "\\r\\n");
    const fetchImpl = successFetch();
    const result = await postStatus({
      env: env({ FRANCIS_APP_PRIVATE_KEY: "\t" + escaped + "\n" }),
      repo: REPO,
      sha: SHA,
      state: "error",
      fetchImpl,
    });
    assert.equal(result.state, "error");
    assert.equal(decodeJwt(jwtFromCalls(fetchImpl)).ok, true);
  });

  it("fails closed on a missing or invalid env key and ignores FRANCIS_APP_PRIVATE_KEY_PATH", async () => {
    const cases = [
      { FRANCIS_APP_PRIVATE_KEY: undefined },
      { FRANCIS_APP_PRIVATE_KEY: "" },
      { FRANCIS_APP_PRIVATE_KEY: "   " },
      { FRANCIS_APP_PRIVATE_KEY: "not-a-pem" },
      { FRANCIS_APP_PRIVATE_KEY: undefined, FRANCIS_APP_PRIVATE_KEY_PATH: "/tmp/ignored-private-key.pem" },
      { FRANCIS_APP_PRIVATE_KEY: "not-a-pem", FRANCIS_APP_PRIVATE_KEY_PATH: pem },
    ];
    for (const overrides of cases) {
      const current = env(overrides);
      if (overrides.FRANCIS_APP_PRIVATE_KEY === undefined) delete current.FRANCIS_APP_PRIVATE_KEY;
      const fetchImpl = successFetch();
      const io = collectIo();
      const code = await runCli(["--repo", REPO, "--sha", SHA, "--state", "success"], current, fetchImpl, io);
      assert.equal(code, 1);
      assert.equal(io.err(), KEY_ERROR + "\n");
      assert.equal(fetchImpl.calls.length, 0);
      assertNoSecrets(io.text(), [pem, TOKEN]);
    }

    const fetchImpl = successFetch();
    const result = await postStatus({
      env: env({ FRANCIS_APP_PRIVATE_KEY_PATH: "/tmp/ignored-private-key.pem" }),
      repo: REPO,
      sha: SHA,
      state: "success",
      fetchImpl,
    });
    assert.equal(result.creator, CREATOR);
  });

  it("fails before any network call when FRANCIS_STATUS_CREATOR is missing or invalid", async () => {
    const cases = [
      { value: undefined, pattern: /FRANCIS_STATUS_CREATOR is missing/ },
      { value: "", pattern: /FRANCIS_STATUS_CREATOR is missing/ },
      { value: "francis-security-review", pattern: /FRANCIS_STATUS_CREATOR is invalid/ },
      { value: "Francis-security-review[bot]", pattern: /FRANCIS_STATUS_CREATOR is invalid/ },
      { value: "francis-security-review[bot] ", pattern: /FRANCIS_STATUS_CREATOR is invalid/ },
    ];
    for (const item of cases) {
      const current = env();
      if (item.value === undefined) delete current.FRANCIS_STATUS_CREATOR;
      else current.FRANCIS_STATUS_CREATOR = item.value;
      const fetchImpl = successFetch();
      const io = collectIo();
      const code = await runCli(["--repo", REPO, "--sha", SHA, "--state", "success"], current, fetchImpl, io);
      assert.equal(code, 1);
      assert.match(io.err(), item.pattern);
      assert.equal(fetchImpl.calls.length, 0);
    }
  });

  it("warns and exits nonzero when token revoke fails with an HTTP error", async () => {
    const fetchImpl = successFetch({ revoke: "http" });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.equal(io.out(), "");
    assert.equal(io.err(), REVOKE_WARNING + "\n");
    assert.match(io.err(), /expires within one hour/);
    assertNoSecrets(io.text(), [pem, TOKEN, jwtFromCalls(fetchImpl)]);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
  });

  it("warns and exits nonzero when token revoke fails with a network rejection", async () => {
    const fetchImpl = successFetch({ revoke: "network" });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.equal(io.out(), "");
    assert.equal(io.err(), REVOKE_WARNING + "\n");
    assertNoSecrets(io.text(), [pem, TOKEN, jwtFromCalls(fetchImpl)]);
  });

  it("reports both a posting failure and a revoke HTTP failure", async () => {
    const fetchImpl = mockFetch((url) => {
      if (url === TOKEN_URL) return jsonResponse(201, { token: TOKEN });
      if (url === POST_STATUS_URL) return jsonResponse(403, { message: "secret body " + TOKEN + " " + pem });
      if (url === REVOKE_URL) return jsonResponse(502, { message: "revoke failed " + TOKEN });
      return jsonResponse(500, { message: "unexpected endpoint" });
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.equal(io.out(), "");
    assert.equal(io.err(), "GitHub API returned HTTP 403\n" + REVOKE_WARNING + "\n");
    const text = io.text();
    assertNoSecrets(text, [pem, TOKEN, jwtFromCalls(fetchImpl)]);
    assert.equal(text.includes("secret body"), false);
  });

  it("reports both a posting failure and a revoke network rejection", async () => {
    const fetchImpl = mockFetch((url) => {
      if (url === TOKEN_URL) return jsonResponse(201, { token: TOKEN });
      if (url === POST_STATUS_URL) return jsonResponse(403, { message: "nope " + TOKEN });
      if (url === REVOKE_URL) throw new Error("revoke exploded " + TOKEN);
      return jsonResponse(500, { message: "unexpected endpoint" });
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.equal(io.out(), "");
    assert.equal(io.err(), "GitHub API returned HTTP 403\n" + REVOKE_WARNING + "\n");
    assertNoSecrets(io.text(), [pem, TOKEN, jwtFromCalls(fetchImpl)]);
  });

  it("fails verification when the readback creator login differs", async () => {
    const fetchImpl = successFetch({
      readback: [postedStatus({ creator: { login: "other-bot[bot]", type: "Bot" } })],
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.equal(io.out(), "");
    assert.match(io.err(), /status was posted but verification failed/);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
    assertNoSecrets(io.text(), [pem, TOKEN, jwtFromCalls(fetchImpl)]);
  });

  it("fails verification when the creator login matches but type is User", async () => {
    const fetchImpl = successFetch({
      readback: [postedStatus({ creator: { login: CREATOR, type: "User" } })],
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.match(io.err(), /status was posted but verification failed/);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
  });

  it("fails verification when the readback status has no creator", async () => {
    const fetchImpl = successFetch({
      readback: [postedStatus({ creator: null })],
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.match(io.err(), /status was posted but verification failed/);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
  });

  it("fails verification when the new status is absent from readback", async () => {
    const fetchImpl = successFetch({
      readback: [postedStatus({ id: STATUS_ID + 1 })],
    });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.match(io.err(), /status was posted but verification failed/);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
  });

  it("fails verification when the POST response has no status id", async () => {
    const fetchImpl = successFetch({ postId: null });
    const io = collectIo();
    const code = await runCli(
      ["--repo", REPO, "--sha", SHA, "--state", "success"],
      env(),
      fetchImpl,
      io
    );
    assert.equal(code, 1);
    assert.match(io.err(), /status was posted but verification failed/);
    assert.equal(fetchImpl.calls.some((call) => call.url === READBACK_URL), false);
    assert.equal(fetchImpl.calls.some((call) => call.url === REVOKE_URL), true);
  });

  it("normalizes armored, flattened, body-only, and escaped keys in memory", () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const armored = pair.privateKey.export({ type: "pkcs1", format: "pem" });
    const lines = String(armored).trim().split(/\r?\n/);
    const body = lines.slice(1, -1).join("");
    const flattened = String(armored).trim().split(/\r?\n/).join(" ");
    const escaped = String(armored).trim().replace(/\n/g, "\\n");
    const escapedCrlf = String(armored).trim().replace(/\n/g, "\\r\\n");
    const bodySpaced = "  \n" + body.slice(0, 24) + " \n\t" + body.slice(24, 80) + "  " + body.slice(80) + "\n  ";

    function assertUsableRsa(normalized) {
      let usable = false;
      try {
        const key = crypto.createPrivateKey(normalized);
        usable = key.type === "private" && key.asymmetricKeyType === "rsa";
      } catch {
        usable = false;
      }
      assert.equal(usable, true);
      let same = false;
      try {
        const left = crypto.createPrivateKey(normalized).export({ type: "pkcs1", format: "der" });
        const right = pair.privateKey.export({ type: "pkcs1", format: "der" });
        same = Buffer.compare(left, right) === 0;
      } catch {
        same = false;
      }
      assert.equal(same, true);
    }

    assert.equal(String(armored).includes("\n"), true);
    assert.equal(flattened.includes("\n"), false);
    assert.equal(escaped.includes("\n"), false);
    assertUsableRsa(loadPrivateKey(armored));
    assertUsableRsa(loadPrivateKey("\n" + armored + "\n"));
    assertUsableRsa(loadPrivateKey(flattened));
    assert.equal(loadPrivateKey(flattened).includes("\n"), true);
    assertUsableRsa(loadPrivateKey(body));
    assertUsableRsa(loadPrivateKey(bodySpaced));
    assertUsableRsa(loadPrivateKey(escaped));
    assertUsableRsa(loadPrivateKey(escapedCrlf));
  });

  it("accepts PKCS8 armored RSA keys in multiline and flattened form", () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const armored = pair.privateKey.export({ type: "pkcs8", format: "pem" });
    const multiline = String(armored).trim();
    const flattened = multiline.split(/\r?\n/).join(" ");

    function assertUsableRsa(normalized) {
      let usable = false;
      try {
        const key = crypto.createPrivateKey(normalized);
        usable = key.type === "private" && key.asymmetricKeyType === "rsa";
      } catch {
        usable = false;
      }
      assert.equal(usable, true);
      let same = false;
      try {
        const left = crypto.createPrivateKey(normalized).export({ type: "pkcs8", format: "der" });
        const right = pair.privateKey.export({ type: "pkcs8", format: "der" });
        same = Buffer.compare(left, right) === 0;
      } catch {
        same = false;
      }
      assert.equal(same, true);
    }

    assert.equal(multiline.includes("\n"), true);
    assert.equal(flattened.includes("\n"), false);
    assertUsableRsa(loadPrivateKey(multiline));
    assertUsableRsa(loadPrivateKey(flattened));
  });

  it("rejects leading junk, trailing junk, concatenated keys, and mismatched armor", () => {
    const pair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const other = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const armored = String(pair.privateKey.export({ type: "pkcs1", format: "pem" })).trim();
    const armoredOther = String(other.privateKey.export({ type: "pkcs1", format: "pem" })).trim();
    const lines = armored.split(/\r?\n/);
    const otherLines = armoredOther.split(/\r?\n/);
    const flattened = lines.join(" ");
    const flattenedOther = otherLines.join(" ");
    const wrongEnd = "-----" + "END " + "PRIVATE " + "KEY" + "-----";
    const mismatchedMultiline = [lines[0], ...lines.slice(1, -1), wrongEnd].join("\n");
    const mismatchedFlattened = [lines[0], lines.slice(1, -1).join(" "), wrongEnd].join(" ");
    const cases = [
      "leading-junk\n" + armored,
      "leading-junk " + flattened,
      armored + "\ntrailing-junk",
      flattened + " trailing-junk",
      armored + "\n" + armoredOther,
      flattened + " " + flattenedOther,
      mismatchedMultiline,
      mismatchedFlattened,
    ];

    for (const value of cases) {
      let threw = false;
      let message = "";
      let hasCause = false;
      try {
        loadPrivateKey(value);
      } catch (error) {
        threw = true;
        message = error && typeof error.message === "string" ? error.message : "";
        hasCause = Boolean(error && error.cause != null);
      }
      assert.equal(threw, true);
      assert.equal(message === KEY_ERROR, true);
      assert.equal(hasCause, false);
      assert.equal(message.includes(value), false);
      assert.equal(message.includes(lines[1] || ""), false);
      assert.equal(message.includes(otherLines[1] || ""), false);
      assert.equal(message.includes("leading-junk"), false);
      assert.equal(message.includes("trailing-junk"), false);
    }
  });

  it("rejects garbage key input without echoing any part of it", () => {
    const garbage = "definitely-not-a-key-VALUE-9f3a";
    let threw = false;
    let message = "";
    let hasCause = false;
    try {
      loadPrivateKey(garbage);
    } catch (error) {
      threw = true;
      message = error && typeof error.message === "string" ? error.message : "";
      hasCause = Boolean(error && error.cause != null);
    }
    assert.equal(threw, true);
    assert.equal(message, KEY_ERROR);
    assert.equal(hasCause, false);
    assert.equal(message.includes(garbage), false);
    assert.equal(message.includes(garbage.slice(0, 8)), false);
    assert.equal(message.includes(garbage.slice(-8)), false);
    assert.equal(message.includes("VALUE"), false);
    assert.equal(message.includes("9f3a"), false);
  });

  it("uses the CLI entrypoint and fails closed without contacting the network when env is missing", () => {
    const result = spawnSync(process.execPath, [path.join(__dirname, "..", "scripts", "francis-post-status.cjs"), "--repo", REPO, "--sha", SHA, "--state", "success"], {
      encoding: "utf8",
      env: {
        ...process.env,
        FRANCIS_APP_ID: "",
        FRANCIS_APP_PRIVATE_KEY: "",
        FRANCIS_APP_PRIVATE_KEY_PATH: "/tmp/ignored-private-key.pem",
        FRANCIS_APP_INSTALLATION_ID: "",
        FRANCIS_STATUS_CREATOR: "",
      },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /FRANCIS_APP_ID is missing/);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr.includes(TOKEN), false);
    assert.equal(result.stderr.includes(pem), false);
  });
});
