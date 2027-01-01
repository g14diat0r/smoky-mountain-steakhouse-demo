# Workers static assets for smoky-mountain-steakhouse-demo

This repository serves the same `site/` files from Cloudflare Workers static assets, next to the current Pages project. Merging to main starts a gated deploy run (after CI), which still needs Francis's pass and approval of the production environment.

## What this change adds

- `wrangler.jsonc` describes an assets-only Worker named `smoky-mountain-steakhouse-demo`. There is no Worker script (`main`) and no assets binding. Static files in `./site` are served directly.
- `.github/workflows/deploy-workers.yml` is a second production workflow named **Deploy Workers**. It uses the same CI `workflow_run` and `workflow_dispatch` triggers, the same job conditions, the same trusted Francis gate from the default branch, and the same `npm ci` install as `.github/workflows/deploy.yml`. The Workers workflow reads the per-Worker token from `CLOUDFLARE_WORKERS_API_TOKEN` and checks the account ID as a whole string.
- `tests/workers-deploy.test.js` locks those workflow guarantees and the Wrangler config.
- `.gitignore` ignores `.wrangler/` so local Wrangler state is not committed.

`site/_headers` keeps the strict Content-Security-Policy and the `! Access-Control-Allow-Origin` detach line, and adds a `/*.js` rule that sets `Content-Type: text/javascript; charset=utf-8`. This repository has no `_redirects` file. Pretty-URL redirects (`/index.html` to `/`, `/menus` to `/menus/`) come from the platform.

## Wrangler config

```jsonc
{
  "name": "smoky-mountain-steakhouse-demo",
  "compatibility_date": "2027-01-01",
  "assets": {
    "directory": "./site",
    "not_found_handling": "404-page",
    "html_handling": "auto-trailing-slash"
  },
  "workers_dev": true,
  "preview_urls": false
}
```

`not_found_handling` of `404-page` serves `site/404.html` with status 404 for unmatched paths. `html_handling` of `auto-trailing-slash` matches Pages pretty URLs: HTML files without a trailing slash, directory indexes with a trailing slash. `workers_dev` is true so the first deploy can be checked at smoky-mountain-steakhouse-demo.g14diat0r.workers.dev. Turn off `workers_dev` if a custom domain is attached later. `preview_urls` is false. The config has no routes and no custom domains.

Wrangler stays pinned at 4.177.0. `package-lock.json` is unchanged.

## Side-by-side period

Pages and Workers are meant to run together until a later cutover:

| Target | Workflow | Command | Live URL today |
| --- | --- | --- | --- |
| Pages | `.github/workflows/deploy.yml` | `wrangler pages deploy site --project-name smoky-mountain-steakhouse-demo --branch main` | smoky-mountain-steakhouse-demo.pages.dev |
| Workers | `.github/workflows/deploy-workers.yml` | `wrangler deploy` | smoky-mountain-steakhouse-demo.g14diat0r.workers.dev after the first gated deploy |

The Pages workflow is unchanged. Pages deploys still serialize on `pages-production-deploy`. Eligible Workers deploys serialize on `workers-production-deploy`. Ignored Workers runs use their own concurrency group, so an ignored run cannot replace a pending Workers deploy. Both workflows still require Francis's security pass and approval on the `production` environment.

Store the per-Worker token as the production secret `CLOUDFLARE_WORKERS_API_TOKEN`. Exact permission: Account, Workers, Individual Workers, Editor, limited to just these two Workers: `wash-n-go-demo` and `smoky-mountain-steakhouse-demo`. The deploy step still exposes that secret to Wrangler as `CLOUDFLARE_API_TOKEN`.

Both Workers, `wash-n-go-demo` and `smoky-mountain-steakhouse-demo`, must exist before the first deploy, because a per-Worker token can't create them.

## Gated deploy after merge

Merging to main starts a gated deploy run (after CI), which still needs Francis's pass and approval of the production environment. The Workers workflow can also run from a manual dispatch after the same gates. Both Workers must already exist before that first deploy.

After the first deploy, check live headers.

Local checks used during prep: `npm test`, `wrangler deploy --dry-run`, and `wrangler dev --local` against the live Pages site. Those checks do not publish anything.
