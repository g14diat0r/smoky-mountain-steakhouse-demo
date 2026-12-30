# Deploying smoky-mountain-steakhouse-demo

Production deploys of `site/` to the Cloudflare Pages project `smoky-mountain-steakhouse-demo` (live at smoky-mountain-steakhouse-demo.pages.dev) run from GitHub Actions, and only after two approvals, in this order:

1. **Francis's security pass**, recorded as a commit status on the exact pull request head he reviewed.
2. **Mitchell's own sign-off**, given with the Approve button on the `production` environment.

If either approval is missing, nothing is deployed.

## What runs

`.github/workflows/deploy.yml` runs on every push to `main` and when started by hand with "Run workflow" (`workflow_dispatch`). It has three jobs:

| Job | What it does |
| --- | --- |
| `deploy-test` | Runs `npm test` on the commit being deployed. |
| `francis-gate` | Runs `scripts/francis-gate.cjs`. Passes only if that commit came from exactly one merged pull request into `main`, the pull request's final head commit has a latest `francis/security-review` status of `success`, the deployed commit's tree is identical to that head's tree, and the commit is still the tip of `main`. |
| `deploy` | Waits for approval on the `production` environment. After approval it re-runs the Francis gate, checks that the Cloudflare token is present, installs the pinned Wrangler 4.177.0 with `npm ci` from the committed `package-lock.json`, and runs `./node_modules/.bin/wrangler pages deploy site --project-name smoky-mountain-steakhouse-demo --branch main`. |

Wrangler is the repository's only npm dependency, pinned exactly as a devDependency in `package.json`. `package-lock.json` records every transitive dependency and its integrity hash, and `npm ci` fails if the lockfile does not match. The install step has no Cloudflare token in its environment and skips package install scripts (`--ignore-scripts`). The deploy step runs the locally installed binary, so it downloads no packages.

The site and its tests need no npm packages. The existing CI workflow (`.github/workflows/ci.yml`) is unchanged and still runs `npm test` without installing anything. Runs are serialized by the `pages-production-deploy` concurrency group, and a deploy in progress is never cancelled by a newer run.

## How Francis records a pass

Francis reviews the pull request and, when it passes, sets a commit status on the pull request's **final head SHA** (the head commit shown on the pull request, not the merge commit on `main`):

```
POST /repos/g14diat0r/smoky-mountain-steakhouse-demo/statuses/<PR head SHA>

{
  "state": "success",
  "context": "francis/security-review",
  "description": "Francis security review passed"
}
```

With the GitHub CLI:

```
gh api -X POST repos/g14diat0r/smoky-mountain-steakhouse-demo/statuses/<PR head SHA> -f state=success -f context=francis/security-review -f description="Francis security review passed"
```

Through the GitHub connector, the equivalent is the "create a commit status" call with the same repository, SHA, state and context. Francis has no separate GitHub identity, so the status shows as g14diat0r. The gate checks the context and state, not who set it.

Rules for the pass:

- Set it on the head SHA. A status on the merge commit does not count.
- Any new push to the pull request creates a new head SHA with no status, so the old pass no longer applies and Francis reviews again.
- To withdraw a pass, post the same context on the same SHA with `"state": "failure"`. The gate uses the latest status for the context.
- Francis should set the status only after his review passes, and only on the head he reviewed.

## Why each gate fails closed

**The Francis check fails, so the deploy job never starts.** `deploy` has `needs: francis-gate`. GitHub skips a job whose dependency failed, so a failed gate means `deploy` never starts, no approval is requested, and the Cloudflare token is never read. The gate exits non-zero for every uncertain case:

- no `francis/security-review` status on the reviewed head, or its latest state is `pending`, `failure` or `error`;
- the commit was pushed directly to `main` without a pull request;
- more than one merged pull request claims the commit;
- the deployed tree differs from the reviewed head's tree (for example, `main` moved and the merge combined other changes);
- the commit is no longer the tip of `main`, so an old commit cannot be redeployed over a newer one;
- the run is not on `refs/heads/main` (a manual run from another branch);
- any GitHub API error, timeout, permission error or unreadable response.

The deploy job runs the same gate again after approval, so a pass withdrawn, or `main` moving, while the run waited for approval also stops the deploy.

**The environment isn't approved, so the job never runs and the token is never exposed.** `deploy` references the `production` environment, which lists `g14diat0r` as a required reviewer. GitHub holds the job before any step runs until that reviewer approves. Environment secrets are only released to a job that uses the environment, and only after its protection rules pass, so `CLOUDFLARE_API_TOKEN` is not available to `deploy-test`, `francis-gate`, pull request runs, or a waiting or rejected deploy. If the approval is rejected, the job does not run. Because the approval is requested only after `francis-gate` succeeds, the Approve button appears only once Francis's pass has been verified.

**The environment or secret is missing, so the deploy fails.** If the `production` environment has no `CLOUDFLARE_API_TOKEN` secret, the "Require the Cloudflare token" step fails before Wrangler runs. If Wrangler itself cannot authenticate, it exits non-zero and the job fails.

One caveat: if a workflow references an environment that does not exist, GitHub creates it automatically with **no protection rules and no secrets**. An automatically created `production` would not ask for Mitchell's approval. The missing secret would still stop the deploy, but the second approval would be gone. So Mitchell must create and configure `production` **before** this pull request is merged, and should confirm that required reviewers are set before approving anything.

## What Mitchell sets up (before merging this pull request)

Do these in each repository, `smoky-mountain-steakhouse-demo`.

### 1. Create the `production` environment

1. Open the repository on GitHub, then **Settings**, then **Environments**, then **New environment**.
2. Name it `production` and select **Configure environment**.
3. Under **Deployment protection rules**, select **Required reviewers**, add `g14diat0r`, and leave **Prevent self-review** unchecked so you can approve runs you started. Select **Save protection rules**.
4. Under **Deployment branches and tags**, choose **Selected branches and tags**, add a rule for the branch `main`, and leave every other branch out.
5. If **Allow administrators to bypass configured protection rules** is shown, leave it unchecked so the approval cannot be skipped.

### 2. Create the Cloudflare API token

1. Sign in at dash.cloudflare.com with the account that owns the Pages projects.
2. Go to **My Profile**, then **API Tokens**, then **Create Token**, then **Custom token**. Cloudflare's current docs describe the same place as the profile icon, then **Settings**, then **API credentials**, then **API Tokens**, then **Create Token**, then **Create Custom Token**.
3. Give the token only this permission: **Account**, then **Cloudflare Pages**, then **Edit**.
4. Under **Account Resources**, choose **Include**, then the account `3528536e52b51f61b33d0e5bb2643227`.
5. Create the token and copy it. Cloudflare shows it only once.

The same token can be used for both demo repositories, or you can create one token per repository.

### 3. Store the token as an environment secret

1. In the repository, go to **Settings**, then **Environments**, then `production`.
2. Under **Environment secrets**, select **Add secret**.
3. Name it `CLOUDFLARE_API_TOKEN`, paste the token, and save.

Do not add it as a repository secret. As an environment secret it is only available to the approved `deploy` job.

`CLOUDFLARE_ACCOUNT_ID` is not a secret. The workflow sets it directly.

### 4. Optional: make the Francis pass a merge requirement

In **Settings**, then **Branches**, edit the `main` protection rule and add `francis/security-review` to the required status checks, next to `test`. A pull request then cannot be merged normally until Francis has passed its current head. This is optional: the deploy gate already refuses to deploy without the pass. Note that `enforce_admins` is off, so an admin can still bypass branch protection.

### 5. Merge and approve

After Francis reviews this pull request, merge it. The merge commit itself was not produced from a Francis-passed head unless this pull request gets a `francis/security-review` status, so the first deploy run after merging is expected to stop at `francis-gate` unless Francis passes this pull request's head. Later changes deploy through their own pull requests.

To deploy, open the **Deploy** workflow run for the commit on `main`. When `francis-gate` is green, `deploy` shows **Review deployments**. Select `production`, then **Approve and deploy**.

## Limits

- The status is trusted because only people with write access can set commit statuses, and `g14diat0r` is the only collaborator. It cannot prove which person or bot set it.
- Both Pages projects report a GitHub source in the Cloudflare API, but every deployment so far is a direct upload (`ad_hoc`), neither repository has a webhook, and this morning's merges did not deploy on their own. If Cloudflare's Git integration were ever turned on for production builds, it would deploy on merge without these gates. Leave it off.
