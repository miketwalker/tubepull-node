# Releasing `tubepull-api` to npm

Releases are published by `.github/workflows/release.yml` when a `v*` tag is
pushed. The workflow runs `npm publish --provenance --access public` with
`id-token: write`. It uses npm trusted publishing (OIDC) when that is
configured, and the `NPM_TOKEN` secret when it isn't.

## One-time setup (owner)

npm only lets you add a trusted publisher to a package that already exists, so the first version goes out with a token.

1. **Create the GitHub environment.** In the repo, go to Settings → Environments → New environment and name it `npm`. Optionally add yourself as a required reviewer.
2. **First publish, with a token.**
   1. On https://www.npmjs.com, go to Access Tokens → Generate New Token → Granular Access Token. Give it read and write access to all packages (`tubepull-api` doesn't exist yet) and a short expiry.
   2. In GitHub, go to Settings → Secrets and variables → Actions → New repository secret. Name it `NPM_TOKEN` and paste the token.
   3. Push the first tag (see below). The workflow publishes `tubepull-api@0.1.0` with provenance.
3. **Switch to trusted publishing.**
   1. On npmjs.com, open `tubepull-api` → Settings → Trusted Publisher → GitHub Actions, and enter:
      - Organization or user: `miketwalker`
      - Repository: `tubepull-node`
      - Workflow filename: `release.yml`
      - Environment name: `npm`
   2. Optional, recommended: under Publishing access, choose "Require two-factor authentication and disallow tokens".
   3. Delete the `NPM_TOKEN` secret in GitHub and revoke the token on npm. Later releases use OIDC only.

If you'd rather publish 0.1.0 by hand, run `npm login` and then `npm publish --access public` from a clean checkout of the tag, and skip the `NPM_TOKEN` steps. That release won't have provenance.

## Cutting a release

1. Bump `version` in `package.json` and `VERSION` in `src/version.ts` to the same value, and move the `Unreleased` notes in `CHANGELOG.md` under it.
2. Commit to `main` and make sure CI is green.
3. Tag and push:

   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```

The workflow checks that the tag matches both version strings, then runs typecheck, tests and the build, and publishes.

## Check the package locally

```bash
npm ci
npm run typecheck && npm test && npm run build
npm pack --dry-run
```
