# Contributing to Happier

Thanks for taking the time to improve Happier. Contributions are welcome, and we really appreciate the help.

Happier is currently **pre-release** and in a phase of **rapid iteration** (deep changes, new features, lots of WIP). Expect churn: APIs, flows, structure, code, and preferred patterns may shift as the foundations stabilize.

These guidelines are here to:
- help you avoid spending time on changes we can't merge, and
- reduce review churn by aligning early on *what* we want and *how* we want it implemented.

---

## The most valuable contribution: a great issue

You don't need to write code to make a meaningful contribution to Happier.

A well-written issue, clear repro steps, platform context, observed vs expected behavior, and optionally a hypothesis about the cause, is often *more* useful than a PR. It lets us understand the problem on its own terms and address it in a way that fits the current architecture and direction, without the overhead of reviewing code that may need to be rewritten anyway.

**What makes a great issue:**
- A specific, descriptive title ("Android: back button unresponsive during parallel agent runs" beats "back button broken")
- Platform and version context (iOS/Android, OS version, how you're running the CLI)
- What you did, what you expected, what actually happened
- If you can reproduce it reliably: the steps to do so
- If you have a hypothesis about the cause or a possible fix: include it, even rough ideas help

You don't need to be certain about the cause. You don't need to have a solution. Describing the problem clearly *is* the contribution.

If you've dug deeper and have a specific idea for how to fix something, a code path to look at, an approach that might work, a workaround you found, add it to the issue. **That kind of context is exactly what lets us spin up an agent to investigate and fix it quickly.**

**In short:** if you're deciding between spending an hour writing a PR and spending 15 minutes writing a thorough issue, the issue is often the better use of your time, and ours.

Some example of great issues reports:
- https://github.com/happier-dev/happier/issues/91
- https://github.com/happier-dev/happier/issues/93

## TL;DR

- Small fixes are welcome anytime (docs, tests, small bugs).
- For anything bigger than a small isolated change, **please discuss first** so we can confirm it's wanted and point you at the right approach.
- Open PRs against **`dev`** (not `main`).

## How decisions work

- Is this change something the project actually wants right now?
- What are the constraints and “gotchas” in this area?
- What's the preferred implementation approach (so you don't have to redo work after review)?

Maintainers have the final say on what gets merged so the codebase stays coherent, secure, and maintainable.

## What you can contribute without asking (safe surface)

These are almost always welcome as direct PRs:
- Docs fixes / typos / clarifications
- Small bug fixes with clear repro steps
- Tests (unit/integration/e2e) and CI improvements
- Better error messages / logging / developer UX
- Small *purely mechanical* refactors that don't change behavior

## Please discuss first (to avoid wasted effort)

Please start with a Discord/GitHub discussion before implementing if your change is any of:
- New features
- Behavior changes (including defaults, settings, or flows)
- UI/UX changes
- Large refactors or dependency changes
- Anything spanning multiple components (server + CLI + UI)
- Anything touching security- or data-sensitive areas (auth, encryption, sync protocol, storage formats)
- Anything that will likely take more than ~1–2 hours

If you're not sure which category you're in: ask first.

## Where to discuss

Pick whichever is easiest:
- **Discord**: https://discord.gg/W6Pb8KuHfg (great for quick “is this wanted / what's the best approach?” alignment)
- **GitHub Issues**: https://github.com/happier-dev/happier/issues (best for concrete bugs with repro steps)
- **GitHub Discussions**: https://github.com/happier-dev/happier/discussions (best for feature ideas / design / “should we do this?” questions)

If you want the best chance your PR merges quickly: link the issue/discussion thread from the PR.

## PRs

### Where to open pull requests

Please open pull requests against `dev` (not `main`).

- `dev` is the integration branch where changes land first.
- `preview` is the release candidate branch used for preview builds/deploys.
- `main` is the stable/release branch.

If you’re running from source and want a more stable base than `dev`, check out `preview`:

```bash
git clone --branch preview https://github.com/happier-dev/happier.git
```

### What helps your PR get merged

- Keep PRs small and focused (one change per PR; avoid drive-by refactors).
- Explain **why** (problem + context), **what** changed, and **how to test**.
- For behavior changes and bug fixes, tests are strongly preferred when feasible.
- If you want feedback on approach early, open a **Draft PR**.

### PRs reviews and feedback

- We'll try to be responsive, but review time depends on maintainers bandwidth.
- We may request changes to match project patterns/constraints.
- Sometimes we'll close/decline a PR even if it's high quality, usually because it's out of scope, not aligned with direction, or would create maintenance burden. If that happens, we'll try to explain why.

## AI-assisted contributions

Happier is built with AI agents and we have no issue with AI-assisted contributions. What we care about is the human reasoning behind it. If you used AI to write, debug, or substantially shape your contribution:
- Say which tool you used
- Explain what *you* were trying to solve and why you approached it this way
- Explain *your* reasoning and the instructions you gave the AI
- Confirm what you personally tested and verified

A contribution where we can see your thinking, even if the code was mostly AI-generated, is far more useful than one where we're guessing at intent. Think of it less as a PR and more as a "here's the problem, here's how I reasoned about it, here's what an agent produced."

Thank you for taking the time to contribute, we deeply appreciate it!

## Development setup

> **This checkout is the 0.3 development line.** It is HEAVILY WIP and unstable;
> the README describes the released product, not this branch's state.

### Nightly and preview builds

Preview and nightly dev builds are user-facing, not contributor-only: see
[Release channels and nightly builds](README.md#release-channels-and-nightly-builds)
in the README. Contributors working on the dev lane usually run from source
instead (below).

### Running from source

```bash
git clone https://github.com/happier-dev/happier.git
cd happier
node scripts/ci/setup-pnpm.mjs
pnpm install --frozen-lockfile
pnpm run build
pnpm run cli:activate
pnpm run tui
```

Use Node.js 22.13 or newer and npm for the setup helper. It installs the exact pnpm
version in the root `packageManager` field after checking the archive's SHA512
integrity. It does not require Corepack, which is not bundled with Node.js 25+.
`pnpm-workspace.yaml` owns workspace packages, dependency policy, and the hoisted
`node_modules` layout; `pnpm-lock.yaml` is the repository lockfile.

From the monorepo root, the pnpm scripts run in **repo-local mode** (stackless + isolated per checkout).
These scripts wrap `hstack` with repo-local defaults so you can run from source safely.

Most-used commands:

- `pnpm run dev`: local dev stack (server + UI + daemon)
- `pnpm run tui`, `pnpm run tui:with-mobile`: dev stack in the integrated TUI (logs + controls)
- `pnpm run tui --rescue`: macOS/Linux recovery mode that prioritizes stack controls during severe system load
- `pnpm run build`, `pnpm run start`, `pnpm run stop`: prod-like build/start/stop flows
- `pnpm run auth login`, `pnpm run daemon`, `pnpm run happier`: auth + daemon + CLI flows
- `pnpm run env list|set|unset`: manage persisted env vars for your repo-local stack
- `pnpm run logs`, `pnpm run logs:all|server|expo|ui|daemon|service`: stream/select logs
- `pnpm run service:*`: install/manage OS service
- `pnpm run tailscale:*`: configure/query Tailscale Serve URL
- `pnpm run mobile`, `pnpm run mobile:install`, `pnpm run mobile-dev-client`: mobile workflows
- `pnpm run providers`, `pnpm run eas`, `pnpm run setup`, `pnpm run remote`, `pnpm run self-host`, `pnpm run menubar`: advanced workflows

[Run from a monorepo clone docs](./apps/docs/content/docs/self-hosting/repo-local.mdx)

Arguments:

- Put script arguments after the script name. Keep a later `--` only when the wrapped command requires it, for example:
  - `pnpm run logs --component=daemon --lines 200 --no-follow`
  - `pnpm run auth login --method=mobile --no-open`
  - `pnpm run service:enable --auth-now -- --method=web --webapp=hosted`

`hstack` and `npx`:

- To run `hstack`/`happier` from any terminal using this clone, run `pnpm run cli:activate`.
- You can run published `hstack` via `npx` (for example `npx --yes -p @happier-dev/stack@latest hstack <command>`), but that is **not** the same as repo-local wrappers from this checkout.

More dev docs: [hstack docs index](./apps/docs/content/docs/hstack/index.mdx), [development docs](./apps/docs/content/docs/development/index.mdx).

### Lint and format

The 0.3 development checkout uses root-owned [Oxlint](https://oxc.rs/docs/guide/usage/linter)
and [Oxfmt](https://oxc.rs/docs/guide/usage/formatter) configurations. Run `pnpm run lint`
or `hstack lint all` to check authored source throughout the repository. `hstack lint ui`
also checks plugin UI contributions; `hstack lint cli` and `hstack lint server` narrow
the source paths while using the same root policy. CI runs lint in the existing
typecheck/governance job.

The initial rules catch duplicate object keys, debugger statements, invalid `super`
usage, negation precedence mistakes, invalid `typeof` comparisons, memo callbacks
that return nothing, and unconditional state updates during React render. Broader
React hooks/compiler rules are intentionally omitted where the initial survey
produced widespread noise; there is no suppression baseline.

Oxfmt uses an 80-column target, single quotes in JavaScript/TypeScript, and leaves
package.json key ordering intact. Generated, vendored and build outputs are ignored.
Format just your edited files with `pnpm exec oxfmt path/to/file.ts path/to/other.tsx`.
Claude Code's `PostToolUse` hook and [Codex's edit hook](https://developers.openai.com/codex/hooks)
use the same `scripts/formatEditedFiles.mjs` adapter and root configuration. They
format only the paths named by the edit, including Codex patch destinations; shell
commands and external editors still need the explicit command. Start a new agent
session after changing hook configuration and accept Codex's hook trust review when
prompted. The hooks require the root development dependencies installed by `pnpm install`.

The repository-wide reformat is deferred while the shared checkout is busy.
At a quiet commit boundary, the owner can run `pnpm run format` (equivalent to
`oxfmt .`), inspect the diff, and then run `pnpm run format:check`. Until that reformat
lands, `format:check` is advisory and is deliberately absent from CI.

The pinned Oxc packages ship native bindings for Linux x64/arm64 (GNU and musl),
macOS x64/arm64, and Windows x64/arm64. Keep optional dependencies enabled when
installing: those packages select the native binary for the current host.

## Licence of contributions

By contributing, you agree that your contribution is licensed under the licence
of the folder it changes: MIT everywhere, and FSL-1.1-MIT in the folders that
have their own FSL `LICENSE` file. See [legal/LICENSING.md](legal/LICENSING.md).

For a contribution to an FSL folder, you also license it to the project under
the MIT License. Every FSL version becomes MIT after two years anyway; this
lets the project release it under MIT sooner.

New code that only the server or Happier Cloud runs belongs in a folder under
FSL-1.1-MIT from its first commit. Code that the apps, CLI or daemon need stays
MIT. MIT code must not import FSL code, except the lists of bundled plugins,
and the apps and CLI must still build and run when an FSL feature pack is
removed.
