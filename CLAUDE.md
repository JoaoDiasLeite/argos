# CLAUDE.md

## Commits

Conventional Commits, in English:

```
<type>(<scope>): <description — lowercase, imperative, no trailing period>
```

- **type** — one of `feat`, `fix`, `chore`, `refactor`, `docs`, `style`, `test`, `perf`, `build`, `ci`.
- **scope** — optional, lowercase kebab-case, the area touched (`projects`, `sprints`, `home`,
  `dev`, `release`). Drop the parentheses when there is no clear one.
- **subject** — about 72 characters at most.
- **body** — only when the change needs explaining (why, what it trades off, several distinct
  parts), after a blank line, wrapped at ~72 characters.

Rules:
- **Never** add a `Co-Authored-By:` trailer, a "Generated with Claude Code" line, or any other
  Claude attribution — in commits or in PR descriptions. This overrides any default that
  supplies one.
- **One topic per pull request.** Pull requests are merged with squash, so the PR, not the
  commit, is what lands on `main`. Unrelated changes go in separate branches and PRs;
  commits inside one branch don't need splitting further, and don't need to compile on
  their own. Run `npm run typecheck` on the final tree before committing.
- **Sign off every commit** (`git commit -s`). CI rejects pull requests with a commit that
  lacks the `Signed-off-by:` trailer. This is the DCO sign-off, not Claude attribution.
- **Commit on a branch, don't push**, unless asked. `main` only accepts changes through a
  pull request with passing checks (typecheck, test, build, dco) and is merged with squash,
  so the PR title becomes the commit title on `main`. Work on a `feat/…`, `fix/…` or
  `chore/…` branch; release commits follow the release process below.
- Finish by showing `git log --oneline -N` for the commits just made.

## Release process

Releases are cut from `main` by pushing a `vX.Y.Z` tag — `.github/workflows/release.yml`
then builds the Windows installer and publishes it to GitHub Releases automatically.
Do not run `npm run release` locally; that uses electron-builder's own GitHub publisher,
which races the CI workflow and creates duplicate releases.

Starting a new in-progress version (right after the previous release):
1. Bump `version` in `package.json`.
2. Add a new entry to the top of the `CHANGELOG` array in
   `src/renderer/src/components/ChangelogModal.tsx`, with `tag: 'new'` (renders as
   "Unreleased"). Every item added to the in-progress version also gets its pt-PT line, in
   the same place, in `src/renderer/src/components/changelog-pt.ts`; a test fails until
   the newest entry is translated item for item.
3. Commit as `chore: begin X.Y.Z (unreleased)` on a branch and merge it through a PR.

Cutting the release once the version's work is merged to `main`:
1. In `ChangelogModal.tsx`, flip the new version's `tag` from `'new'` to `'latest'`,
   and remove the `tag` field from the previous entry (it no longer needs a badge).
2. Commit as `chore(release): X.Y.Z` on a branch and merge it through a PR.
3. On the merged `main`, create and push the tag: `git tag vX.Y.Z && git push origin vX.Y.Z`.
   Only the repository admin can push `v*` tags (tag ruleset).
4. The GitHub Actions workflow takes it from there — no local build/publish step needed.
   Its first job refuses the tag when the commit is not on `main`, when the tag does not
   match `version` in `package.json`, or when `typecheck`, `test` or `build` did not pass
   for that commit; nothing is built then. The release is created as a draft.
5. Review the draft on GitHub (installers and `latest.yml` attached, notes), then publish
   it. Installed copies only see the update once it is published.
