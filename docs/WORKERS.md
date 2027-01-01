# Workers static assets prep for smoky-mountain-steakhouse-demo

This repository is preparing to serve the same `site/` files from Cloudflare Workers static assets, next to the current Pages project. Nothing in this change deploys a Worker, creates a Worker, or changes DNS, routes, tokens, or any Cloudflare setting.

## What this change adds

- `wrangler.jsonc` describes an assets-only Worker named `smoky-mountain-steakhouse-demo`. There is no Worker script (`main`) and no assets binding. Static files in `./site` are served directly.
- `.github/workflows/deploy-workers.yml` is a second production workflow named **Deploy Workers**. It uses the same CI `workflow_run` and `workflow_dispatch` triggers, the same job conditions, the same trusted Francis gate from the default branch, the same token and account ID checks, and the same `npm ci` install as `.github/workflows/deploy.yml`.
- `tests/workers-deploy.test.js` locks those workflow guarantees and the Wrangler config.
- `.gitignore` ignores `.wrangler/` so local Wrangler state is not committed.

`site/` is unchanged, including `site/_headers` with the strict Content-Security-Policy and the `! Access-Control-Allow-Origin` detach line. This repository has no `_redirects` file. Pretty-URL redirects (`/index.html` to `/`, `/menus` to `/menus/`) come from the platform.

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

`not_found_handling` of `404-page` serves `site/404.html` with status 404 for unmatched paths. `html_handling` of `auto-trailing-slash` matches Pages pretty URLs: HTML files without a trailing slash, directory indexes with a trailing slash. `workers_dev` is true so a later deploy can be checked at smoky-mountain-steakhouse-demo.g14diat0r.workers.dev. `preview_urls` is false. The config has no routes and no custom domains.

Wrangler stays pinned at 4.177.0. `package-lock.json` is unchanged.

## Side-by-side period

Pages and Workers are meant to run together until a later cutover:

| Target | Workflow | Command | Live URL today |
| --- | --- | --- | --- |
| Pages | `.github/workflows/deploy.yml` | `wrangler pages deploy site --project-name smoky-mountain-steakhouse-demo --branch main` | smoky-mountain-steakhouse-demo.pages.dev |
| Workers | `.github/workflows/deploy-workers.yml` | `wrangler deploy` | not deployed by this change |

The Pages workflow is unchanged. Pages deploys still serialize on `pages-production-deploy`. Workers deploys serialize on `workers-production-deploy`, so one platform cannot cancel the other. Both workflows still require Francis's security pass and approval on the `production` environment.

The existing Cloudflare API token is scoped for Pages. A later Workers deploy will need a token that can edit Workers. That token change is outside this pull request.

## This pull request deploys nothing

Merging this change does not upload `site/` to Workers. The Workers workflow can run only after CI on `main` (or a manual dispatch), Francis's pass, and Mitchell's production approval, and only after a Worker named `smoky-mountain-steakhouse-demo` exists. This prep does not create that Worker.

Local checks used during prep: `npm test`, `wrangler deploy --dry-run`, and `wrangler dev --local` against the live Pages site. Those checks do not publish anything.
