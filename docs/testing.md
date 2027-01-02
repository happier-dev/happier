# Testing and landing

Work in the shared checkout `0.3`, together with everybody else.

## 1. Run the test for what you change

```sh
apps/stack/bin/hstack-exec --cwd=apps/cli -- pnpm exec vitest run src/utils/fs/writeJsonAtomic.test.ts src/utils/fs/moveFileWithCrossDeviceFallback.test.ts
```

- For a focused unit check of the files already in this checkout, use the command above with your own paths. Let the launcher choose placement. It normally runs here in seconds while there is room. More than three named files go to a worker by themselves; don't split files that belong together for that, add `--local` when they are quick unit tests. Use `--base=<commit>` only for another revision, and `--patch=<file>` only for work that can't lie in the checkout yet, such as an open database step: those runs wait for a worker. A checkout run cannot verify a separate patch.
- Put related files with the same package, config and options in **one Vitest invocation**. Keep distinct selectors separate when combining them would hide an unmatched case. Write the test first, see it fail, repair the code, see it pass.
- The types of the files you changed, also here and in about a second: `apps/stack/bin/hstack-exec -- node apps/cli/scripts/typesOfFiles.mjs <files>`.
- A worker takes the files as they are when the run **starts**, not when you ask for it. Don't edit them while it waits.
- **When a worker is needed, everything you ask about one state of the code goes into one run**, tests first, types last. Each part prints its result at once, and a red one doesn't stop the next. Separate runs each wait in line:

  ```sh
  apps/stack/bin/hstack-exec --worker -- sh -c '
    pnpm --dir apps/cli exec vitest run src/session/actions/repositoryWorkflowDefinitions.test.ts; a=$?
    pnpm --dir apps/ui exec vitest run sources/utils/assets/readBundledAssetBytes.test.ts; b=$?
    node apps/cli/scripts/typesOfFiles.mjs apps/cli/src/session/actions/repositoryWorkflowDefinitions.ts apps/ui/sources/utils/assets/readBundledAssetBytes.ts
    exit $((a | b | $?))'
  ```

- Name as many files as belong to the change; the run stays a small one. Slow journeys (`*.slow.e2e.test.ts`) can go in it too; leave `--large` out, those places have the longest wait. The launcher chooses the computer; `--local` keeps a run here. With and without your repair are two states: see the red one before you edit. Keep the handle of a queued run instead of submitting it again.
- CLI integration tests need `--config vitest.integration.config.ts`. They run from source; what a few of them read built is listed in `apps/cli/src/test-setup.integration.ts`.
- If somebody else's unfinished edit breaks your test, tell them and test another part meanwhile.
- `NOT RUN: <file>` or `NOT RUN: no test has a name that matches -t <text>`: the run is red, because Vitest left out something you named. The line says with which `--config` the file runs, where that is known.
- `<command> | tail` hides a failure. Put `set -o pipefail;` before it.

## 2. Land it

```sh
node scripts/git/commitFromPrivateIndex.mjs --message-file message.txt -- <your files>
```

- Land small and often. Only the named files land. Other people's open edits stay as they are.
- A file that also holds somebody else's edit: land your part with `--patch-file part.patch` (from `git diff`) instead of the files.
- `Lines you changed also changed in v0.3`: put both changes in the file and land it with `--merged <file>@<commit>`, as the refusal says.
- `This would undo what others landed`: your copy is older than v0.3. Put your change into the newest version. Use `--merged` only when these lines shall go.
- The message follows Conventional Commits and has a `Lane:` line. It names no AI as author.
- `--catch-up` brings a checkout to the newest version. `--dry-run` checks what would land and pushes nothing.
- It refuses what looks like a key or token, changes to a landed migration, a new file, or a name exported only in an open edit, that a landed file imports by relative path or `@/` but that isn't landed, taking away an exported name that another file still imports that way, a `.rej` or `.orig` file, a Server test that starts to import App code without `.composed.` in its name, and a new dependency without its lockfile entry (`pnpm install --lockfile-only`). It doesn't check that the code loads or that its tests pass: that is yours, before you land.
- Before you land, hand over or end a turn, check once, not after every edit, that what you changed loads: `node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs -e "await import('./<changed file>')"`, about 0.5 s each. Files under `apps/ui` use `@/` names that this loader can't resolve: run their Vitest file instead. Run the package's build when you changed published exports, manifests or generated projections. A missing export, an import of a file that isn't written yet, a stale generated copy or a stray symlink stops everybody.

## 3. See what broke after landing

Types, the builds of packages, generated files and the tests that a change touches are checked on what has landed: mostly within minutes, the types of the apps and of `packages/tests` one reading after the other. The top of `LANDED-types.txt` says when each package was last checked.
The result, with the commit that broke something, is in `.project/tmp/P03-ASSESS-1223/LANDED.md` of the `0.3` folder.
It also names what was not read yet. Land without waiting for an app's types: your own check of an app needs a large place and often waits an hour. For a change in `packages/`, check that package first (4).
Whoever broke it repairs it first. A fault you meet in your own live try you follow (a read-only review reports it) to its end yourself: cause, test, repair at its owner, landing, the same step again. Don't land generated files yourself: they follow within minutes. Releases, and pushes to any branch other than `v0.3`, include the current generated files. On `v0.3`, include a generated module only when your change imports it and it doesn't exist yet. Only the icon registries, the website's pictures and CLIProxyAPI's model list are yours to make and land with your change.

## 4. Run something heavy on another computer

```sh
apps/stack/bin/hstack-exec --worker -- pnpm --dir apps/server run test:db-contract
```

- It takes your open edits along, prints the output here and cleans up after itself. Jobs wait for any eligible worker. Use `--target=<name>` only when the job needs that particular computer. Use `--required-tools=docker` or `--arch=x64` / `--arch=arm64` when only the capability matters.
- `OUT OF MEMORY` (exit code 137) means the run reached its memory limit; it says nothing about your test.
  The usual memory ceiling for a small run is 8 GB. A large run has a ceiling of 20 GB on a worker and 16 GB here. A run of one to three named files that reaches 8 GB on a worker starts again by itself in a large place. These are limits on actual use. Starting a run does not allocate that much memory.
- For builds, browsers, containers, and the whole group once before landing a database, encryption, access or payment change.
- Repeating a red test part of GitHub: only its red files, by name, several in one run where they belong together. A whole part only when the fault shows only there, such as one test disturbing another. Whole parts are GitHub's job.
- A patch on a commit, without your open edits and without a worktree of its own:
  `apps/stack/bin/hstack-exec --base=<commit> --patch=<file> -- pnpm --dir apps/cli exec vitest run src/a.test.ts`.
  Repeat `--patch` for several. `--base` alone shows whether a failure was there before.
- To move a patch to a newer commit, without a copy of the code (about 2 GB each, and many at once have filled the disk):
  `export GIT_INDEX_FILE=<new file in your own folder>; git read-tree <commit>; git apply --cached --3way <patch>; git diff --cached <commit>; rm "$GIT_INDEX_FILE"` prints the moved patch.
  Run it in a shell of its own, so that the variable doesn't reach other Git commands. Read another commit with `git show <commit>:<path>` and `git grep <word> <commit>`.
- `--repo=<folder>` runs a command in another worktree of this repository. One without `node_modules` uses the packages of the main checkout.
- To check the types of one package before you land: `apps/stack/bin/hstack-exec -- pnpm --dir packages/<name> run typecheck`, without `--worker`: it runs at once on this computer, in about a minute. `packages/tests` needs `--worker`. The types of files you changed in `apps/cli`, `apps/ui` or `apps/server`, tests too, at once: `apps/stack/bin/hstack-exec -- node apps/cli/scripts/typesOfFiles.mjs <files>`. It looks at the named files only, so name those that use a changed type too. Don't check these three whole: that happens after each landing and is what counts, read `LANDED-types.txt` in `.project/tmp/P03-ASSESS-1223`. Always use the repository's scripts or `pnpm run tsc`, never a bare `tsc`. `scripts/workspaces/resolveTypeScriptCliInvocation.mjs` alone chooses the compiler; a compiler failure never falls back to another one. Type checks use the pinned `tsrs` where it is supported; builds stay on Microsoft TypeScript 7.1.0-beta, whose verdict is final. A bare `tsc` can pick the TypeScript 5 package that is kept only for its programming interface.

## Dependencies

`pnpm-lock.yaml`, `pnpm-workspace.yaml`, `patches/**`, every `package.json` and `node_modules` are shared: a change there makes everybody's packages refresh. Never run a plain `pnpm install` in the shared checkout.
- Another version from outside, or a change in `patches/**`: prepare and try it in an app seat on a worker (`apps/stack/scripts/qa/app-seat.sh`), without a symlinked `node_modules`. Remove the seat afterwards. Land it yourself: the patch or version and its lockfile lines in one commit.
- Only wiring between our own packages (a workspace package's `package.json`, exports, or another workspace package's dependency on it): apply it yourself, run `pnpm install --lockfile-only`, then install only through the dependency-refresh owner with a real installer.
- A new workspace package lands together with its `pnpm-workspace.yaml` entry and its lockfile importer.
- Ordinary dependency work needs no hold, no window and no forced restart of the development Stack.

## 5. Look at it

The development Stack `main-live` shows open edits. Try your change there like a person would.
Reload the page before you judge: a tab that was open can stop taking changes, and says so only in the browser's console.
In Playwright, reach a plugin's page through `page.frames()`, not `frameLocator` or `contentFrame`: those read the whole page's source again at every look (measured on a large one: 3 seconds and up to 700 MB).
Its Home gathers everybody's edits for up to 20 minutes before it restarts. If you are waiting for yours: `touch ~/.happier/stacks/main-live/reload-now`. The file goes when that reload is over; what failed stands in `reload-failed` beside it. While the Server's source uses a name nobody defines, such as after a lost import, the running Home stays: the log and `NOW.md` name the file and the name.

For a longer try that nobody interrupts, start a Home of your own on a worker. It shows landed code only, and `refresh` restarts just what your landing changed, in about half a minute:

```bash
apps/stack/scripts/qa/app-seat.sh start --owner=<lane> --only=home <label>
apps/stack/scripts/qa/app-seat.sh refresh --owner=<lane> --target=<worker> <label>
apps/stack/scripts/qa/app-seat.sh stop --owner=<lane> <label>
```

Test computers and the other options: `apps/stack/AGENTS.md`, "QA".

## Which tests

| Script | What it runs |
|---|---|
| `test` | unit tests |
| `test:integration` | several real parts of one app |
| `test:e2e:core:fast`, `test:e2e:core:slow` | Home, CLI and daemon together; the slow ones start them from source: build no packages first |
| `test:e2e:ui` | the App in a browser with a real Home |
| `test:db-contract:docker` | PostgreSQL and MySQL |
| `test:agents` | Agents and Providers |

GitHub runs four journeys for every product change: sign in, connect a computer, send and read a reply, reconnect.

Test what a person or caller gets, not how the code is built. Replace only what is outside the process. Leave no skipped tests behind. A test in `apps/server` that imports App sources, and its helpers, have `.composed.` in the name; the test also stands in `apps/server/vitestAppHarnessSpecs.ts`. In `apps/cli` such a test stands in `tsconfig.test-ui.json` instead of `tsconfig.test.json`. Otherwise the App's global types show up as errors in hundreds of other tests. In browser tests, find controls by `testID` and wait until they are enabled.

Every browser that opens a Home, an App or any outside page runs with its sandbox, on nl1 or nl3. Automatic tests whose headless browser opens only our own local test pages (localhost) are exempt and run anywhere.

Phones, voice and native modules: [Checks on real devices and media](device-checks.md).
