const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");

const ROOT = path.resolve(__dirname, "..");
const SITE = path.join(ROOT, "site");
const ALLOWED_EXTERNAL = "https://mitchellmanelius.studio/portfolio/mock-businesses/";
const ALLOWED_EMAIL = "founder@mitchellmanelius.studio";
const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const XLINK_NAMESPACE = "http://www.w3.org/1999/xlink";
const PAGES = [
  "index.html",
  "404.html",
  "story/index.html",
  "menus/index.html",
  "cellar/index.html",
  "private-dining/index.html",
  "reservations/index.html",
];

const REQUIRED_HEADERS = {
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; upgrade-insecure-requests",
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "no-referrer",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "X-Permitted-Cross-Domain-Policies": "none",
  "X-Robots-Tag": "noindex, nofollow",
};

function read(filePath) {
  return fs.readFileSync(filePath, "utf8");
}

function walk(dir) {
  if (!fs.existsSync(dir)) {
    return [];
  }
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...walk(full));
    } else {
      files.push(full);
    }
  }
  return files;
}

function trackedFiles() {
  const out = execFileSync("git", ["ls-files", "-z"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return out
    .split("\0")
    .filter(Boolean)
    .map((rel) => path.join(ROOT, rel));
}

function htmlFiles() {
  return walk(SITE).filter((file) => file.endsWith(".html"));
}

function svgFiles() {
  return walk(SITE).filter((file) => file.endsWith(".svg"));
}

function jsFiles() {
  return walk(SITE).filter((file) => file.endsWith(".js"));
}

function cssFiles() {
  return walk(SITE).filter((file) => file.endsWith(".css"));
}

function markupFiles() {
  return htmlFiles().concat(svgFiles());
}

function collectAttrs(html, attr) {
  const values = [];
  const quoted = new RegExp("\\b" + attr + "\\s*=\\s*[\"']([^\"']*)[\"']", "gi");
  const unquoted = new RegExp("\\b" + attr + "\\s*=\\s*([^\\s\"'=<>`]+)", "gi");
  let match;
  while ((match = quoted.exec(html))) {
    values.push(match[1]);
  }
  while ((match = unquoted.exec(html))) {
    values.push(match[1]);
  }
  return values;
}

function resolveInternal(fromFile, href) {
  if (!href || href.startsWith("#") || href.startsWith("mailto:") || href.startsWith("tel:")) {
    return { ok: true, skipped: true };
  }
  if (/^https?:\/\//i.test(href) || href.startsWith("//")) {
    return { ok: href === ALLOWED_EXTERNAL, external: true };
  }
  const clean = href.split("#")[0].split("?")[0];
  if (!clean) {
    return { ok: true, skipped: true };
  }
  let target;
  if (clean.startsWith("/")) {
    target = path.join(SITE, clean.slice(1));
  } else {
    target = path.resolve(path.dirname(fromFile), clean);
  }
  if (clean.endsWith("/") || (fs.existsSync(target) && fs.statSync(target).isDirectory())) {
    target = path.join(target, "index.html");
  }
  if (clean === "/") {
    target = path.join(SITE, "index.html");
  }
  return { ok: fs.existsSync(target), target };
}

function parseHeaders(text) {
  const lines = text.split(/\r?\n/);
  const blocks = [];
  let current = null;
  for (const raw of lines) {
    if (!raw.trim()) {
      continue;
    }
    const trimmed = raw.trim();
    if (trimmed.startsWith("!")) {
      assert.equal(trimmed, "! Access-Control-Allow-Origin", "unexpected header detach line: " + trimmed);
      assert.ok(current, "detach line appeared before a path block");
      continue;
    }
    if (!/^\s/.test(raw)) {
      current = { path: trimmed, headers: {}, names: [] };
      blocks.push(current);
      continue;
    }
    assert.ok(current, "header line appeared before a path block");
    const splitAt = raw.indexOf(":");
    assert.ok(splitAt > 0, "malformed header line: " + raw);
    const name = raw.slice(0, splitAt).trim();
    const value = raw.slice(splitAt + 1).trim();
    assert.equal(current.names.includes(name), false, "duplicate header name: " + name);
    current.names.push(name);
    current.headers[name] = value;
  }
  return blocks;
}

function parseCsp(csp) {
  const directives = {};
  for (const part of csp.split(";")) {
    const trimmed = part.trim();
    if (!trimmed) {
      continue;
    }
    const tokens = trimmed.split(/\s+/);
    directives[tokens[0]] = tokens.slice(1);
  }
  return directives;
}

function assertNoInlineThreats(file, text) {
  const rel = path.relative(ROOT, file);
  assert.doesNotMatch(text, /\sstyle\s*=/i, rel + " has an inline style attribute");
  assert.doesNotMatch(text, /(?:^|[^a-z])style\s*=/i, rel + " has an inline style attribute");
  assert.doesNotMatch(text, /<style\b/i, rel + " has a style element");
  assert.doesNotMatch(
    text,
    /<script\b(?![^>]*\bsrc\s*=)[^>]*>/i,
    rel + " has a script without src"
  );
  assert.doesNotMatch(
    text,
    /(?:^|[\s\/"'`])on[a-z]+\s*=/i,
    rel + " has an inline event handler"
  );
  assert.doesNotMatch(text, /\bformaction\s*=/i, rel + " has a formaction attribute");
  assert.doesNotMatch(
    text,
    /<meta\b[^>]*http-equiv\s*=\s*["']?refresh/i,
    rel + " has a meta refresh"
  );
  assert.doesNotMatch(text, /(?:href|src|action)\s*=\s*["']?\s*javascript:/i, rel + " has a javascript URL");
  assert.doesNotMatch(text, /(?:href|src|action)\s*=\s*["']?\s*\/\//i, rel + " has a protocol-relative URL");
}

function localPathNeedles() {
  return [
    "C:" + "\\",
    "/" + "Users" + "/",
    "/" + "home" + "/",
    "/" + "cursor" + "/",
  ];
}

describe("Smoky Mountain static site", () => {
  it("includes every required page", () => {
    for (const rel of PAGES) {
      assert.equal(fs.existsSync(path.join(SITE, rel)), true, rel + " is missing");
    }
  });

  it("marks every page noindex, nofollow", () => {
    for (const file of htmlFiles()) {
      const html = read(file);
      assert.match(
        html,
        /<meta\s+name=["']robots["']\s+content=["']noindex,\s*nofollow["']\s*\/?>/i,
        path.relative(ROOT, file) + " is missing noindex, nofollow"
      );
    }
  });

  it("disallows all crawling with exact robots.txt lines", () => {
    const robots = read(path.join(SITE, "robots.txt"));
    const lines = robots
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    assert.deepEqual(lines, ["User-agent: *", "Disallow: /"]);
  });

  it("parses a single deny-by-default headers block", () => {
    const raw = read(path.join(SITE, "_headers"));
    assert.match(raw, /^\s*! Access-Control-Allow-Origin\s*$/m);
    assert.equal(/Access-Control-Allow-Origin\s*:/i.test(raw), false, "Access-Control-Allow-Origin must not be set");
    const blocks = parseHeaders(raw);
    assert.equal(blocks.length, 2, "site/_headers must contain the /* block and the exact /*.js Content-Type rule");
    assert.equal(blocks[0].path, "/*");
    assert.equal(blocks[1].path, "/*.js");
    const root = blocks[0];
    assert.equal(Object.prototype.hasOwnProperty.call(root.headers, "Access-Control-Allow-Origin"), false);
    assert.equal(Object.prototype.hasOwnProperty.call(root.headers, "Content-Type"), false, "the /* block must not set Content-Type");

    for (const [name, expected] of Object.entries(REQUIRED_HEADERS)) {
      assert.equal(root.headers[name], expected, "missing or incorrect header: " + name);
    }

    const csp = root.headers["Content-Security-Policy"];
    const directives = parseCsp(csp);
    assert.equal(directives["default-src"][0], "'none'");

    for (const [name, values] of Object.entries(directives)) {
      for (const value of values) {
        assert.equal(value.includes("*"), false, "CSP directive " + name + " contains a wildcard");
        assert.notEqual(value, "'unsafe-inline'", "CSP directive " + name + " allows unsafe-inline");
        assert.notEqual(value, "'unsafe-eval'", "CSP directive " + name + " allows unsafe-eval");
        assert.notEqual(value, "data:", "CSP directive " + name + " allows data:");
      }
    }

    assert.equal(csp.includes("'unsafe-inline'"), false);
    assert.equal(csp.includes("'unsafe-eval'"), false);
    assert.equal(csp.includes("data:"), false);
    assert.equal(/\*/.test(csp), false, "CSP contains a wildcard");
    assert.equal(root.headers["Strict-Transport-Security"].includes("preload"), false);
  });

  it("sets a single JavaScript Content-Type without joining or duplicating it", () => {
    const raw = read(path.join(SITE, "_headers"));
    const blocks = parseHeaders(raw);
    assert.equal(blocks.length, 2);
    assert.equal(blocks[1].path, "/*.js");
    assert.deepEqual(blocks[1].names, ["Content-Type"]);
    assert.equal(blocks[1].headers["Content-Type"], "text/javascript; charset=utf-8");
    assert.equal(blocks[1].headers["Content-Type"].includes(","), false, "Content-Type must not be comma-joined");
    assert.equal((raw.match(/^[ \t]*Content-Type:/gim) || []).length, 1);
    assert.match(raw, /^\/\*\.js\n  Content-Type: text\/javascript; charset=utf-8\n?$/m);
    const scripts = jsFiles();
    assert.equal(scripts.length > 0, true, "site must ship at least one .js file");
    for (const file of scripts) {
      const rel = "/" + path.relative(SITE, file).split(path.sep).join("/");
      assert.equal(rel.endsWith(".js"), true, rel);
    }
  });

  it("shows the return link and demo label on every page", () => {
    for (const file of htmlFiles()) {
      const html = read(file);
      const rel = path.relative(ROOT, file);
      assert.match(
        html,
        /href=["']https:\/\/mitchellmanelius\.studio\/portfolio\/mock-businesses\/["'][^>]*>\s*Return to mitchellmanelius\.studio\s*</,
        rel + " is missing the return link"
      );
      assert.match(
        html,
        /DEMO MOCKUP · Built by mitchellmanelius\.studio/,
        rel + " is missing the demo label"
      );
    }
  });

  it("puts noopener noreferrer on every studio link", () => {
    for (const file of htmlFiles()) {
      const html = read(file);
      const anchors = html.match(/<a\b[^>]*>/gi) || [];
      for (const anchor of anchors) {
        if (!anchor.includes(ALLOWED_EXTERNAL)) {
          continue;
        }
        assert.match(
          anchor,
          /\brel=["'][^"']*\bnoopener\b[^"']*\bnoreferrer\b[^"']*["']|\brel=["'][^"']*\bnoreferrer\b[^"']*\bnoopener\b[^"']*["']/,
          path.relative(ROOT, file) + " studio link is missing rel noopener noreferrer"
        );
      }
    }
  });

  it("allows only the studio URL among http and https links", () => {
    const files = walk(SITE).concat([
      path.join(ROOT, "README.md"),
      path.join(ROOT, "SECURITY.md"),
    ]);
    const urlPattern = /https?:\/\/[^\s"'<>)]+/gi;
    for (const file of files) {
      const text = read(file);
      const matches = text.match(urlPattern) || [];
      for (const raw of matches) {
        const url = raw.replace(/[`'",.;:]+$/g, "");
        const allowed =
          url === ALLOWED_EXTERNAL || url === SVG_NAMESPACE || url === XLINK_NAMESPACE;
        assert.equal(
          allowed,
          true,
          path.relative(ROOT, file) + " contains a disallowed URL: " + url
        );
      }
    }
  });

  it("keeps forms disabled and network calls inert", () => {
    for (const file of htmlFiles()) {
      const html = read(file);
      assert.doesNotMatch(html, /<form\b[^>]*\baction\s*=/i, path.relative(ROOT, file) + " has a form action");
      assert.doesNotMatch(html, /\baction\s*=/i, path.relative(ROOT, file) + " has an action attribute");
      assert.doesNotMatch(html, /\bformaction\s*=/i, path.relative(ROOT, file) + " has a formaction attribute");

      const forms = html.match(/<form\b[\s\S]*?<\/form>/gi) || [];
      for (const form of forms) {
        assert.match(form, /<fieldset\b[^>]*\bdisabled\b/i, path.relative(ROOT, file) + " has an enabled form");
        const controls = form.match(/<(input|select|textarea|button)\b[^>]*>/gi) || [];
        assert.ok(controls.length > 0, path.relative(ROOT, file) + " form has no controls");
        assert.match(form, /<button\b[^>]*\bdisabled\b/i, path.relative(ROOT, file) + " submit control is enabled");
      }
    }
    for (const file of jsFiles()) {
      const text = read(file);
      assert.doesNotMatch(text, /\bfetch\s*\(/, file + " calls fetch");
      assert.doesNotMatch(text, /XMLHttpRequest/, file + " uses XMLHttpRequest");
      assert.doesNotMatch(text, /navigator\.sendBeacon/, file + " uses sendBeacon");
      assert.doesNotMatch(text, /\bWebSocket\b/, file + " uses WebSocket");
    }
  });

  it("rejects inline script, style, handlers, and dangerous URLs in HTML and SVG", () => {
    for (const file of markupFiles()) {
      assertNoInlineThreats(file, read(file));
    }
  });

  it("rejects DOM XSS sinks and string timers in site JavaScript", () => {
    const sinks = [
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\[\s*["']innerHTML["']\s*\]/,
      /\[\s*["']outerHTML["']\s*\]/,
      /\binsertAdjacentHTML\b/,
      /\bdocument\.write\b/,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
      /javascript:/i,
      /navigator\.sendBeacon/,
      /\bWebSocket\b/,
      /\bsetTimeout\s*\(\s*["'`]/,
      /\bsetInterval\s*\(\s*["'`]/,
    ];
    for (const file of jsFiles()) {
      const text = read(file);
      for (const sink of sinks) {
        assert.doesNotMatch(text, sink, path.relative(ROOT, file) + " contains sink " + sink);
      }
    }
  });

  it("contains no data URIs in HTML, CSS, or SVG", () => {
    for (const file of htmlFiles().concat(cssFiles(), svgFiles())) {
      assert.equal(
        /data:/i.test(read(file)),
        false,
        path.relative(ROOT, file) + " contains a data URI"
      );
    }
  });

  it("contains no em dashes", () => {
    for (const file of trackedFiles()) {
      const text = read(file);
      assert.equal(
        text.includes("\u2014"),
        false,
        path.relative(ROOT, file) + " contains an em dash"
      );
    }
  });

  it("scans every tracked file for secrets, personal emails, and local paths", () => {
    const emailPattern = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
    const secretPatterns = [
      /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
      /\b(?:api[_-]?key|secret[_-]?key|access[_-]?token|auth[_-]?token)\b\s*[:=]\s*['"]?[A-Za-z0-9_\-]{8,}/i,
      /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/,
      /\bAKIA[0-9A-Z]{16}\b/,
      /\bsk-[A-Za-z0-9]{20,}\b/,
      /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/,
      /\bAIza[0-9A-Za-z_-]{20,}\b/,
    ];
    const pathNeedles = localPathNeedles();

    for (const file of trackedFiles()) {
      const text = read(file);
      const rel = path.relative(ROOT, file);
      const emails = text.match(emailPattern) || [];
      for (const email of emails) {
        assert.equal(email, ALLOWED_EMAIL, rel + " contains a personal email: " + email);
      }
      for (const pattern of secretPatterns) {
        assert.equal(pattern.test(text), false, rel + " contains a secret-like pattern");
      }
      for (const needle of pathNeedles) {
        assert.equal(text.includes(needle), false, rel + " contains a local filesystem path");
      }
    }
  });

  it("resolves every internal relative link and asset", () => {
    for (const file of htmlFiles()) {
      const html = read(file);
      const refs = collectAttrs(html, "href").concat(collectAttrs(html, "src"));
      for (const ref of refs) {
        const result = resolveInternal(file, ref);
        if (result.external) {
          assert.equal(result.ok, true, path.relative(ROOT, file) + " has unexpected external link " + ref);
          continue;
        }
        assert.equal(result.ok, true, path.relative(ROOT, file) + " has a broken reference: " + ref);
      }
    }
  });

  it("serves the not-found page with root-absolute assets", () => {
    const html = read(path.join(SITE, "404.html"));
    assert.match(html, /href=["']\/styles\/tokens\.css["']/);
    assert.match(html, /href=["']\/styles\/layout\.css["']/);
    assert.match(html, /href=["']\/styles\/components\.css["']/);
    assert.match(html, /href=["']\/assets\/favicon\.svg["']/);
    assert.match(html, /src=["']\/assets\/monogram\.svg["']/);
    assert.match(html, /src=["']\/scripts\/menus\.js["']/);
    assert.doesNotMatch(html, /(?:href|src)=["'](?!\/|https:\/\/mitchellmanelius\.studio\/portfolio\/mock-businesses\/|#)/);
  });

  it("wires the interior render slots to the approved final stills", () => {
    const slots = [
      ["hearth-kitchen", "smoky-mountain-hearth-kitchen.webp"],
      ["private-oak-vault", "smoky-mountain-private-oak-vault.webp"],
      ["cellar-wall", "smoky-mountain-cellar-wall.webp"],
    ];
    const allHtml = htmlFiles().map((file) => read(file)).join("\n");
    for (const [slot, name] of slots) {
      const full = path.join(SITE, "assets/renders", name);
      assert.equal(fs.existsSync(full), true, name + " is missing");
      const data = fs.readFileSync(full);
      assert.equal(data.toString("ascii", 0, 4), "RIFF", name);
      assert.equal(data.toString("ascii", 8, 12), "WEBP", name);
      const figures = (allHtml.match(/<figure\b[^>]*data-render-slot[^>]*>[\s\S]*?<\/figure>/gi) || []).filter(
        (figure) => figure.includes('data-render-slot="' + slot + '"')
      );
      assert.ok(figures.length >= 1, slot + " slot is missing");
      for (const figure of figures) {
        assert.ok(figure.includes("assets/renders/" + name + '"'), slot + " does not use " + name);
        assert.match(figure, /<img\b[^>]*\bwidth="1440"/);
        assert.match(figure, /<img\b[^>]*\bheight="1080"/);
        assert.match(figure, /<img\b[^>]*\bloading="lazy"/);
        assert.match(figure, /<img\b[^>]*\balt="[^"]*[A-Za-z][^"]*"/);
      }
    }
    const actualSlots = collectAttrs(allHtml, "data-render-slot");
    assert.deepEqual([...new Set(actualSlots)].sort(), slots.map(([slot]) => slot).sort());
    for (const file of htmlFiles()) {
      assert.doesNotMatch(read(file), /renders\/(hearth-kitchen|private-oak-vault|cellar-wall)\.svg/, path.relative(ROOT, file));
      assert.doesNotMatch(read(file), /Interior Render Slot/, path.relative(ROOT, file));
    }
    assert.equal(fs.existsSync(path.join(SITE, "assets/favicon.svg")), true);
    assert.equal(fs.existsSync(path.join(SITE, "assets/monogram.svg")), true);
  });

  it("shows the interior detail renders in a lazy loaded gallery", () => {
    const home = read(path.join(SITE, "index.html"));
    const gallery = home.match(/<div class="gallery gallery--details">([\s\S]*?)<\/div>/);
    assert.ok(gallery, "interior details gallery is missing");
    const figures = gallery[1].match(/<figure\b[\s\S]*?<\/figure>/gi) || [];
    assert.equal(figures.length, 3);
    for (const [index, name] of ["booth-aisle", "bar-stools", "table-detail"].entries()) {
      const asset = "assets/renders/smoky-mountain-" + name + ".webp";
      const data = fs.readFileSync(path.join(SITE, asset));
      assert.equal(data.toString("ascii", 8, 12), "WEBP", asset);
      assert.ok(figures[index].includes('src="' + asset + '"'));
      assert.match(figures[index], /<img\b[^>]*\bloading="lazy"/);
      assert.match(figures[index], /<img\b[^>]*\bwidth="1920"/);
      assert.match(figures[index], /<img\b[^>]*\bheight="1080"/);
      assert.match(figures[index], /<img\b[^>]*\balt="[^"]*[A-Za-z][^"]*"/);
    }
  });

  it("uses the three local approved WebP renders in the hero and exterior gallery", () => {
    const home = read(path.join(SITE, "index.html"));
    for (const view of ["interior", "across-street", "storefront"]) {
      const asset = "assets/renders/smoky-mountain-" + view + ".webp";
      const full = path.join(SITE, asset);
      assert.equal(fs.existsSync(full), true, asset + " is missing");
      const data = fs.readFileSync(full);
      assert.equal(data.toString("ascii", 0, 4), "RIFF", asset);
      assert.equal(data.toString("ascii", 8, 12), "WEBP", asset);

      const imgs = (home.match(/<img\b[^>]*>/gi) || []).filter((tag) =>
        tag.includes('src="' + asset + '"')
      );
      assert.equal(imgs.length, 1, asset + " must be referenced once on the home page");
      const img = imgs[0];
      assert.match(img, /\balt="[^"]*[A-Za-z][^"]*"/);
      assert.doesNotMatch(img, /Render Slot/i);
      assert.match(img, /\bwidth="1920"/);
      assert.match(img, /\bheight="1080"/);
    }

    const figures = home.match(/<figure\b[\s\S]*?<\/figure>/gi) || [];
    const hero = figures.find((figure) => figure.includes("smoky-mountain-interior.webp"));
    assert.ok(hero, "hero figure is missing");
    assert.match(hero, /^<figure class="[^"]*\brender-slot--hero\b/);
    assert.match(hero, /<img\b[^>]*\bloading="eager"/);

    const gallery = home.match(/<div class="gallery gallery--exterior">([\s\S]*?)<\/div>/);
    assert.ok(gallery, "exterior gallery is missing");
    const exterior = gallery[1].match(/<figure\b[\s\S]*?<\/figure>/gi) || [];
    assert.equal(exterior.length, 2);
    for (const [index, view] of ["across-street", "storefront"].entries()) {
      assert.ok(exterior[index].includes('src="assets/renders/smoky-mountain-' + view + '.webp"'));
      assert.match(exterior[index], /<img\b[^>]*\bloading="lazy"/);
      assert.match(exterior[index], /<figcaption>[^<]+<\/figcaption>/);
    }
  });

  it("removes the former dining room placeholder and every reference to it", () => {
    assert.equal(fs.existsSync(path.join(SITE, "assets/renders/hero-dining-room.svg")), false);
    for (const file of htmlFiles().concat(cssFiles(), jsFiles())) {
      assert.doesNotMatch(read(file), /hero-dining-room/, path.relative(ROOT, file));
    }
  });

  it("gives every page a unique non-empty meta description", () => {
    const files = htmlFiles();
    assert.equal(files.length, PAGES.length);
    const descriptions = new Set();
    for (const file of files) {
      const name = path.relative(SITE, file);
      const head = read(file).match(/<head\b[^>]*>([\s\S]*?)<\/head>/i);
      assert.ok(head, name + " has no head");
      const tags = (head[1].match(/<meta\b[^>]*>/gi) || []).filter((tag) =>
        /\bname\s*=\s*["']description["']/i.test(tag)
      );
      assert.equal(tags.length, 1, name + " must have exactly one meta description");
      const content = tags[0].match(/\bcontent\s*=\s*"([^"]*)"/i);
      assert.ok(content && content[1].trim(), name + " has an empty meta description");
      const description = content[1].trim().toLowerCase();
      assert.equal(descriptions.has(description), false, name + " repeats a meta description");
      descriptions.add(description);
    }
  });

  it("exposes accessible menu tabs", () => {
    const menus = read(path.join(SITE, "menus/index.html"));
    assert.match(menus, /role=["']tablist["']/);
    for (const label of ["Dinner", "Dry-Aged Cuts", "Cellar", "Tasting"]) {
      assert.match(menus, new RegExp(label));
    }
    assert.equal((menus.match(/role=["']tab["']/g) || []).length, 4);
    assert.equal((menus.match(/role=["']tabpanel["']/g) || []).length, 4);
  });

  it("keeps package.json free of runtime dependencies", () => {
    const pkg = JSON.parse(read(path.join(ROOT, "package.json")));
    assert.equal(pkg.dependencies, undefined);
    assert.deepEqual(pkg.devDependencies, { wrangler: "4.177.0" });
    assert.equal(pkg.optionalDependencies, undefined);
    assert.match(pkg.scripts.test, /node --test/);
  });

  it("pins CI actions and keeps workflow permissions read-only", () => {
    const workflowPath = path.join(ROOT, ".github/workflows/ci.yml");
    assert.equal(fs.existsSync(workflowPath), true, "ci.yml is missing");
    const workflow = read(workflowPath);
    const lines = workflow.split(/\r?\n/);

    assert.equal(/pull_request_target/.test(workflow), false, "pull_request_target is not allowed");
    assert.equal(/write-all/.test(workflow), false, "write-all permissions are not allowed");
    assert.equal(/\|\|\s*true/.test(workflow), false, "swallowed exit codes are not allowed");
    assert.equal(/continue-on-error:\s*true/.test(workflow), false, "continue-on-error is not allowed");
    assert.match(workflow, /^\s*- run: npm test\s*$/m);

    let inJobs = false;
    let inTopPermissions = false;
    const topPermissionLines = [];
    for (const line of lines) {
      if (/^jobs:\s*$/.test(line)) {
        inJobs = true;
        inTopPermissions = false;
        continue;
      }
      if (/^permissions:\s*$/.test(line)) {
        assert.equal(inJobs, false, "job-level permissions are not allowed");
        inTopPermissions = true;
        continue;
      }
      if (inTopPermissions) {
        if (/^\S/.test(line) && line.trim()) {
          inTopPermissions = false;
        } else if (line.trim()) {
          topPermissionLines.push(line.trim());
          continue;
        }
      }
      if (inJobs && /^\s+permissions:/.test(line)) {
        assert.fail("job-level permissions are not allowed");
      }
    }
    assert.deepEqual(topPermissionLines, ["contents: read"]);

    const uses = workflow.match(/^\s*-\s*uses:\s*\S+/gm) || [];
    assert.ok(uses.length >= 2, "ci.yml should pin checkout and setup-node");
    for (const line of uses) {
      const value = line.replace(/^\s*-\s*uses:\s*/, "").trim().split(/\s+/)[0];
      assert.match(
        value,
        /^actions\/(checkout|setup-node)@[0-9a-f]{40}$/,
        "unpinned or unexpected action: " + value
      );
    }

    const checkoutIndex = lines.findIndex((line) => /uses:\s*actions\/checkout@[0-9a-f]{40}/.test(line));
    assert.ok(checkoutIndex >= 0, "checkout step is missing");
    const checkoutBlock = lines.slice(checkoutIndex, checkoutIndex + 6).join("\n");
    assert.match(checkoutBlock, /persist-credentials:\s*false/);
    assert.match(checkoutBlock, /fetch-depth:\s*0/);
  });

  it("ships SECURITY.md and RFC 9116 security.txt", () => {
    const securityMd = path.join(ROOT, "SECURITY.md");
    const securityTxt = path.join(SITE, ".well-known/security.txt");
    assert.equal(fs.existsSync(securityMd), true, "SECURITY.md is missing");
    assert.equal(fs.existsSync(securityTxt), true, "security.txt is missing");

    const txt = read(securityTxt);
    assert.match(txt, /^Contact:\s*mailto:founder@mitchellmanelius\.studio\s*$/m);
    assert.match(txt, /^Preferred-Languages:\s*en\s*$/m);
    const expires = txt.match(/^Expires:\s*(\S+)\s*$/m);
    assert.ok(expires, "security.txt is missing Expires");
    const expiresAt = Date.parse(expires[1]);
    assert.equal(Number.isNaN(expiresAt), false, "Expires is not a valid date");
    const yearMs = 366 * 24 * 60 * 60 * 1000;
    const delta = expiresAt - Date.now();
    assert.ok(delta > 300 * 24 * 60 * 60 * 1000, "Expires should be about one year out");
    assert.ok(delta < yearMs + 7 * 24 * 60 * 60 * 1000, "Expires should not be far beyond one year");
  });
});
