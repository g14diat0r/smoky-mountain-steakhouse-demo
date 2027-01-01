# Deploying smoky-mountain-steakhouse-demo

Production deploys of `site/` to the Cloudflare Pages project `smoky-mountain-steakhouse-demo` (live at smoky-mountain-steakhouse-demo.pages.dev) run from GitHub Actions, and only after two approvals, in this order:

1. **Francis's security pass**, recorded as a commit status on the exact pull request head he reviewed, or on the merged commit on `main`.
2. **Mitchell's own sign-off**, given with the Approve button on the `production` environment.

If either approval is missing, nothing is deployed.

## What runs

`.github/workflows/deploy.yml` runs when the `CI` workflow completes on `main` (`workflow_run`) and when started by hand with "Run workflow" (`workflow_dispatch`). It has three jobs. Every job runs only for `workflow_dispatch`, or when the completed CI run succeeded, was triggered by `push`, targeted `main`, and came from this repository. Pull request CI runs, fork runs, and failed CI runs do not deploy.

The commit being deployed (`TARGET_SHA`) is `github.event.workflow_run.head_sha` for a `workflow_run`, and `github.sha` for `workflow_dispatch`. The Francis gate script is always checked out from the default branch into `trusted-gate`, so the gate logic comes from protected `main` rather than from the commit being deployed.

| Job | What it does |
| --- | --- |
| `deploy-test` | Checks out `TARGET_SHA` and runs `npm test` on the commit being deployed. |
| `francis-gate` | Checks out `scripts/francis-gate.cjs` from the default branch into `trusted-gate` and runs `node trusted-gate/scripts/francis-gate.cjs`. It does not check out or execute the deployed commit. The step receives `FRANCIS_STATUS_CREATOR` from the repository variable `vars.FRANCIS_STATUS_CREATOR`. Passes only if that commit came from exactly one merged pull request into `main`, the commit is still the tip of `main`, and either the latest `francis/security-review` status on that commit is `success`, or that commit has no Francis status, the pull request's final head has a latest status of `success`, and the deployed tree is identical to that head's tree. For `workflow_run`, the gate is given `GITHUB_REF=refs/heads/main`. For `workflow_dispatch`, it is given `github.ref`, so a dispatch from another branch still fails closed. |
| `deploy` | Checks out `TARGET_SHA` and the trusted gate from the default branch. Waits for approval on the `production` environment. After approval it re-runs the trusted Francis gate with the same `FRANCIS_STATUS_CREATOR` repository variable, checks that the Cloudflare token is present, checks that the whole repository variable `CLOUDFLARE_ACCOUNT_ID` is exactly 32 lowercase hex characters with no newline, installs the pinned Wrangler 4.177.0 with `npm ci` from the committed `package-lock.json`, and runs `./node_modules/.bin/wrangler pages deploy site --project-name smoky-mountain-steakhouse-demo --branch main`. |

Wrangler is the repository's only npm dependency, pinned exactly as a devDependency in `package.json`. `package-lock.json` records every transitive dependency and its integrity hash, and `npm ci` fails if the lockfile does not match. The install step has no Cloudflare token in its environment and skips package install scripts (`--ignore-scripts`). The deploy step runs the locally installed binary, so it downloads no packages.

The site and its tests need no npm packages. The existing CI workflow (`.github/workflows/ci.yml`) is unchanged and still runs `npm test` without installing anything. Eligible Deploy runs (`workflow_dispatch`, or a successful `push` CI run on `main` from this repository) share the `pages-production-deploy` concurrency group, and a deploy in progress is never cancelled by a newer run. Deploy runs that the job filters ignore, such as a completed CI run from a fork pull request, use a unique `pages-deploy-ignored-<run id>` group so they cannot replace a pending production deploy.

## How Francis records a pass

Francis reviews the pull request and, when it passes, sets a commit status as the studio GitHub App on the pull request's **final head SHA** (the head commit shown on the pull request). After a squash or stacked merge, he also sets the status on the merged commit on `main`:

```
POST /repos/g14diat0r/smoky-mountain-steakhouse-demo/statuses/<PR head SHA>

{
  "state": "success",
  "context": "francis/security-review",
  "description": "Francis security review passed"
}
```

The request must be authenticated as the GitHub App installation. A personal `gh` login as `g14diat0r` would create a status the gate ignores.

Francis posts that status as the studio GitHub App, not as `g14diat0r`. GitHub records the creator as the app bot login, for example `francis-security-review[bot]`, with `creator.type` of `Bot`. The gate reads the exact bot login from the repository variable `FRANCIS_STATUS_CREATOR` and counts a `francis/security-review` status only when `creator.login` exactly equals that value and `creator.type` is `Bot`. Statuses from `g14diat0r`, from any other account or bot, or with no creator, are ignored on both the deployed commit and the pull request head. If `FRANCIS_STATUS_CREATOR` is unset, empty, or not a GitHub App bot login, the gate fails closed before any API call. There is no fallback to `g14diat0r`.

Rules for the pass:

- Set it on the head SHA. After a squash or stacked merge, also set it on the merge commit on `main`.
- Any new push to the pull request creates a new head SHA with no status, so the old pass no longer applies and Francis reviews again.
- To withdraw a pass, post the same context on the same SHA with `"state": "failure"` as the same app bot. The gate uses the latest trusted app status for the context, by `created_at`.
- Francis should set the status only after his review passes, on the head he reviewed, and on the `main` commit after he has checked the merged tree.

The gate also passes when the latest `francis/security-review` status from the configured app bot on the commit being deployed is `success`. After any squash or stacked merge, Francis checks the merged tree and re-posts on the main commit. If that commit has no trusted Francis status, the gate uses the pull-request-head path above. If the latest trusted Francis status on the deployed commit is `pending`, `failure`, `error`, or any other state besides `success`, the gate denies immediately. A later failure from `g14diat0r` or from another bot does not override an app success.

## Why each gate fails closed

**The Francis check fails, so the deploy job never starts.** `deploy` has `needs: francis-gate`. GitHub skips a job whose dependency failed, so a failed gate means `deploy` never starts, no approval is requested, and the Cloudflare token is never read. The gate exits non-zero for every uncertain case:

- `FRANCIS_STATUS_CREATOR` is unset, empty, or not a GitHub App bot login;
- a latest trusted app `francis/security-review` status on the deployed commit that is not `success`; or, when that commit has no trusted Francis status, no trusted success status on the reviewed head, or the head's latest trusted state is `pending`, `failure` or `error`;
- the commit was pushed directly to `main` without a pull request;
- more than one merged pull request claims the commit;
- the deployed commit has no Francis status and its tree differs from the reviewed head's tree (for example, `main` moved and the merge combined other changes);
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
4. Under **Account Resources**, choose **Include**, then the Cloudflare account whose ID is stored in the repository variable `CLOUDFLARE_ACCOUNT_ID`.
5. Create the token and copy it. Cloudflare shows it only once.

The same token can be used for both demo repositories, or you can create one token per repository.

### 3. Store the token as an environment secret

1. In the repository, go to **Settings**, then **Environments**, then `production`.
2. Under **Environment secrets**, select **Add secret**.
3. Name it `CLOUDFLARE_API_TOKEN`, paste the token, and save.

Do not add it as a repository secret. As an environment secret it is only available to the approved `deploy` job.

`CLOUDFLARE_ACCOUNT_ID` is not a secret. The ID lives in the repository variable `CLOUDFLARE_ACCOUNT_ID` (**Settings > Secrets and variables > Actions > Variables**). The workflow reads that variable and refuses to deploy unless the whole value is exactly 32 lowercase hex characters. A value that contains a newline is rejected, including a multiline value that happens to contain one valid line.

### 4. Store the Francis app bot login as a repository variable

1. In the repository, go to **Settings**, then **Secrets and variables**, then **Actions**, then **Variables**.
2. Add `FRANCIS_STATUS_CREATOR`.
3. Set the value to the GitHub App bot login GitHub assigned to the studio app, for example `francis-security-review[bot]`. The value must be lowercase letters, digits, or hyphens followed by the literal `[bot]`.
4. Both deploy gate steps read `vars.FRANCIS_STATUS_CREATOR`. If the variable is missing or malformed, the gate fails closed.

Do not set this variable to `g14diat0r`. Statuses posted by that account are ignored.

### 5. Optional: make the Francis pass a merge requirement

In **Settings**, then **Branches**, edit the `main` protection rule and add `francis/security-review` to the required status checks, next to `test`. A pull request then cannot be merged normally until Francis has passed its current head. This is optional: the deploy gate already refuses to deploy without the pass. Note that `enforce_admins` is off, so an admin can still bypass branch protection.

### 6. Merge and approve

After Francis reviews this pull request, merge it. The merge commit itself was not produced from a Francis-passed head unless this pull request gets a `francis/security-review` status, so the first deploy run after merging is expected to stop at `francis-gate` unless Francis passes this pull request's head. Later changes deploy through their own pull requests.

To deploy, wait for the **CI** workflow to finish on `main`, then open the **Deploy** workflow run started by that completion (or start **Deploy** by hand on `main`). When `francis-gate` is green, `deploy` shows **Review deployments**. Select `production`, then **Approve and deploy**.

## Limits

- The gate trusts a `francis/security-review` status only when GitHub records the configured app bot login as its creator and `creator.type` is `Bot`. Statuses from `g14diat0r` and from other accounts are ignored. The repository variable `FRANCIS_STATUS_CREATOR` must name that bot login. There is no fallback creator.
- Both Pages projects report a GitHub source in the Cloudflare API, but every deployment so far is a direct upload (`ad_hoc`), neither repository has a webhook, and this morning's merges did not deploy on their own. If Cloudflare's Git integration were ever turned on for production builds, it would deploy on merge without these gates. Leave it off.
