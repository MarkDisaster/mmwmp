# Admin deploy to Cloudflare Pages

This page describes how the admin SPA (`apps/admin`) is hosted on Cloudflare Pages and shows how to
deploy it by hand. It is for developers who maintain the admin deploy.

## Pages project

| Item               | Value                                                                                                                |
| ------------------ | -------------------------------------------------------------------------------------------------------------------- |
| Project name       | GitHub Actions variable `CF_PROJECT_NAME`                                                                            |
| Deployed directory | `apps/admin/dist`                                                                                                    |
| Production branch  | `main`: a deploy with `--branch=main` is the production deployment                                                   |
| Staging            | A deploy with `--branch=test` is a preview deployment of the branch `test`                                           |
| Git integration    | None. Only CI (or a manual deploy) deploys the admin.                                                                |
| Credentials in CI  | Secrets `CF_API_TOKEN` and `CF_ACCOUNT_ID`, passed to Wrangler as `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` |

The build gets its variables from CI, not from Cloudflare Pages: `VITE_API_URL` comes from the
environment variable `API_URL` of the GitHub environment `production` or `staging`
([ci.md](ci.md#deploy-admin-job)).

### Files that Cloudflare Pages reads

- `apps/admin/public/_redirects` (`/* /index.html 200`): every path returns `index.html`, so the
  client-side routing (TanStack Router) works on a reload or a deep link.
- `apps/admin/public/_headers`: sends `X-Robots-Tag: noindex, nofollow` on every path.

Vite copies both files from `public/` to `dist/`.

## Automatic deploy

The `deploy-admin` job of `.github/workflows/ci.yml` deploys the admin after a green `build` job on a
push to `main` or `test`. It builds the admin and runs, in `apps/admin`:

```bash
pnpm exec wrangler pages deploy dist --project-name="$CF_PROJECT_NAME" --branch="$PAGES_BRANCH"
```

`PAGES_BRANCH` is the name of the pushed branch. The project name and the branch reach the script
through `env:`, not through `${{ }}` expressions
([GitHub: secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)).

Wrangler is a dev dependency of the admin, so `pnpm exec` runs the lockfile version (Cloudflare
recommends a local install,
[install and update Wrangler](https://developers.cloudflare.com/workers/wrangler/install-and-update/)).
It is in the admin, not in the root, because the API Docker build installs the root dev dependencies
(`turbo prune` keeps them) and Wrangler with `workerd` is over 200 MB.

## Deploy the admin by hand

Use a manual deploy only when CI cannot deploy.

1. Log in to Cloudflare with `pnpm --dir apps/admin exec wrangler login`, or export
   `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID`.
2. Build the admin with the API address of the target environment:

   ```bash
   VITE_API_URL=https://api.marek.media pnpm exec turbo build --filter=@mm/admin --force
   ```

   For error reporting, also set the `VITE_SENTRY_*` variables
   ([configuration.md](configuration.md#admin-variables)).

3. Deploy the build. Use `--branch main` for production or `--branch test` for staging:

   ```bash
   cd apps/admin
   pnpm exec wrangler pages deploy dist --project-name <project-name> --branch main
   ```

4. Open the admin and check that it loads and that you can log in.
