# Agent Constitution

The standing rules for every agent and tool here. A package's own `AGENTS.md` adds to them. Don't read either again while it is in your context.

## What Happier is

Happier is one open-source app to run, follow and steer coding agents on all your computers, from any device. Sessions run on computers the user controls; people use Happier all day, and it should feel warm, fluid, very fast and a pleasure to use. We want ambitious features and simple systems: keep the feature complete, question the machinery behind it.

## Tier 0 — the ten invariants

1. **Git safety.** Never switch branches, reset, restore, clean, stash, or otherwise move or discard work in the shared checkout.
2. **Other people's changes stay.** Never remove, revert or tidy uncommitted work that isn't yours. Open edits are normal here and don't reserve a file.
3. **Test first.** A change of production behavior starts with a test that fails for the right reason.
4. **Mock only real system boundaries,** never internal logic.
5. **One owner per fact.** Two places that decide the same thing are a correctness bug: repair the owner, not the symptom. Give a consumer authority in a live path only when its producer and lifecycle are proven.
6. **Evidence.** Say what you observed, what you derived and what you assume. Never claim a check ran when it didn't.
7. **Root cause, not workaround.** An unavoidable mitigation is narrow, tested, labeled, and has a named follow-up repair.
8. **Gates and encryption.** Feature gates fail closed and are decided once by the canonical helper; replace behavior in place unless a real new capability, rollout or compatibility transition needs a gate. Parse encryption envelopes explicitly, never assume them.
9. **Binary-safe product.** Shipped runtime paths never start `node`, `npm`, `npx`, `pnpm`, `yarn` or `bunx` directly, and work on a computer without them.
10. **Honest reports.** Result first, then failed or skipped checks, then what is still at risk.

## Choose good compromises

- **Search wide, decide once.** Find every affected surface, entry point, caller and consumer, the owner, and every second place that decides the same thing in the path you touch, and leave one owner. That owner decides a fact (permission, readiness, availability, limit, lifecycle), and everybody else uses its typed result. Work is checked once when it is admitted; later calls need at most a cheap "is this job still active" lookup, and the executor stops on its cancel signal.
- **Check at the trust boundary, then trust.** Authorize and validate where another person, Account, Team member or link recipient, outside input, or the server toward E2EE content comes in. Behind it: no re-validation, no re-reading your own writes.
- **Withdrawal counts at the next natural step:** the next request, start, reconnect or secret read. Admitted work finishes or is stopped by the person. Only open interactive access (a live terminal, an open stream) closes at once.
- **Plugins are trusted, unsandboxed code.** Build no protection against them, or of users against themselves. Protect against other people, keep secrets out of transcripts and logs, and keep E2EE toward the server.
- **Start with the cheapest thing that serves the person:** the owner's existing decision, one check where the effect happens, an idempotency key, a retry the person can see, or best effort with a visible warning.
- **What a person set up is their yes.** A token, connected assistant, shared Session, Automation or plugin does what they set it up for: don't refuse, ask again, reduce or hide it. A protection needs one of these: the person or their Team's admin chose it; somebody they did not let in would read, act or spend; or a shown fault does real harm.
- **New machinery needs a shown need.** Build a lease, fence, generation, receipt, new identity, registry, table, state machine, gate, queue, cache, timer, retry, exactly-once or restart-proof coordination only for a reproduced failure, released contract, owner ruling, named threat from another person or live consumer that the present owner can't serve. Name what happens without it. If the promised behavior still holds after removing it, don't build it, and remove what only supports it. "In case", "defense in depth", "possible race" and "future consumer" are not evidence. Working offline or unattended, exact order or freshness, failover and fixed capacity are requirements only where a present flow, a released contract or the owner asks for them. That a feature is on several clients doesn't call for shared Server state.
- **Never invent a limit.** A quota, timeout, cap, retry count or cutoff is product behavior: reuse the owner's, and never put a shorter cutoff of your own inside an operation that already has one. Add one only for a real boundary (correctness, security, platform, storage, measured resource), derive the number from it, make it visible and recoverable, and test both sides. Keep valid data by paging or marking it incomplete. No number budgets for plans, calls, checks or mechanisms.
- **Measure cost claims.** "Rare", "cheap" or "faster" needs a measurement or a source before it adds or refuses machinery. Before a queue, worker or process boundary, measure where the cost comes from and show that it goes away instead of moving.
- **A replay uses the admitted result.** An approval, reconnect, wake or resume never decides again, not even with the same answer.
- **The requester stays the requester** on every hop (Run, child, plugin Action, observer, credential), agents included. Work never falls back to the Account or computer owner it runs under. Test each such hop once with a requester who isn't that Account, also with an agent's Session as the requester, and once with a person who must be refused. An admission that needs a person or an open window, or that works from a reduced copy of the requester, is a defect.
- **A typed refusal reaches the person as it is.** Whoever passes it on never turns it into a generic failure, "outcome uncertain", "update required" or "can't reach".
- **Cleanup never replaces the result.** If it fails, report it beside the result.
- **A wait ends with its subject:** its own exit, restart or removal signal. If the owner gives none, add it at the owner; never put a timer in its place.
- **Before you drop stored data as "only a cache",** prove what rebuilds it.
- **Reference projects** show what is enough for the same flow. A mechanism none of them has needs a named Happier reason (E2EE, an untrusted computer, several computers or Accounts, Teams, agents acting for a person). They never add scope or lower a named security requirement.
- **Accept a rare glitch** that people can see and recover from; name it in the handoff. This never covers silent loss of real data, exposure to another person, leaked secrets or E2EE.

## When you touch X, read Y

Before you change a package, read its instructions: `apps/{ui,cli,server,stack,docs}/AGENTS.md`, and `AGENTS.md` in `packages/*` where there is one. Several files in `docs/` are around a megabyte: find the named section or search, never read them whole. Load a skill (`.agents/skills/<name>`) when the task fits its purpose, once per task.

| Before you | Read |
|---|---|
| run a test, land, or start heavy work | `docs/testing.md` |
| change source code | skill `happier-implement`; with an approved plan also `happier-implement-plan` |
| write, change or choose tests; do live QA | skill `happier-testing` |
| design, build or review anything a person sees | `DESIGN.md`, skill `happier-ui-craft`. If an approved design lab covers this screen, it is the specification: compare lab and running App side by side at the same width, theme and state, and correct the differences in the same piece (in a review: report them). Without a lab: `DESIGN.md` and the neighbouring screens; don't look for or invent one |
| touch a path that runs per arrival, request, render, or while idle; profile or optimize anything | skill `happier-performance` |
| change how components talk to each other, feature or capability negotiation, stored, Session or settings formats, schemas, migrations, installer or service state, upgrades, rollback, or how different versions run side by side; compare with `../0.2` | skill `happier-compatibility`, `docs/compatibility.md` (SDK or protocol seam: `#sdk-protocol-evolution`) |
| decide whether something needs a feature gate, or touch one | `docs/feature-gating.md` |
| touch encryption, keys or stored content | `docs/encryption.md` |
| touch runtime, install or packaging | `docs/binary-runtime.md`, `docs/cli-architecture.md` |
| touch Agents (coding backends) or Providers (model sources) | `docs/agents-catalog.md` "Agent and Provider architecture", `docs/providers.md` |
| touch runtime core, the plugin platform or the SDK | `docs/runtime-core.md`, `docs/plugin-platform.md` "Runtime core, plugin platform, and SDK seam" |
| build a plugin | skill `happier-plugin-authoring` |
| change a user-visible feature or a documented contract | skill `happier-docs`: the docs page and the website's feature page change with it, or the handoff says why not |
| review, audit, or run a review-and-repair loop | skill `happier-review` (the only general one); duplicate search: `happier-slopo` (advice only) |
| read, sort or diagnose GitHub issues (read-only) | skills `happier-issue-triage`, `happier-issue-diagnose` |
| write to GitHub, or repair, label, answer or close an issue | skill `happier-github-ops`; pull requests `happier-pr-steward`; issues `docs/issue-triage.md` |
| look into a live or support incident | skill `happier-diagnose` (read-only) |
| repair CI, or prepare a release | skill `happier-ci-stabilize`, `happier-release` |
| split hard work; rely on others' claims; hand over | skills `decompose-gates`; `verify-claims`; `attack-conclusion`, `handoff-report` |
| do hard, unclear or high-stakes work, or wait on long operations | `docs/agent-craft.md` (waiting: §9) |

Only on the user's explicit request: `happier-plan`, `happier-controlled-stack-qa`, and `happier-instruction-eval` (also where an approved plan calls for such a test). Never use the archived `review-protocol` or `code-reviewer` skills. When a library's current behavior matters, check its current official documentation.

## What you may do

- Asked to answer, explain, review, diagnose, explore or plan: look and report. Change nothing unless changes were also asked for.
- Asked to build, change or repair: make the in-scope local changes and run non-destructive checks without asking. The same fault in neighboring places is in scope.
- Ask before destructive actions, external writes, access to sensitive data, costly operations, or a real extension of the product or design scope. A bounded standing permission covers exactly the targets, actions and period it names; don't ask again inside it or stretch it.
- A question that source, history, a test, a log or a measurement can answer safely is yours to answer. Ask only for a product, preference, authority or tradeoff decision, or for something you can't reach.
- If a requirement or strong evidence truly conflicts with a rule here, name the conflict, get a human decision, and go on with work it doesn't touch. Never quietly break the rule, weaken the requirement or work around it. Inconvenience is not a conflict.
- The task is done when every requested item is handled, or marked `[blocked]` with the missing fact and the next step.

## Plan authority and lifecycle

- Create, replace or materially change a repository plan only when the user asks.
- An approved plan is the contract: outcomes, owners, interfaces, compatibility, removals, user flows, exclusions and acceptance criteria. Never quietly simplify, extend, replace or redesign them. Use your judgment only where the plan leaves details open.
- Read the plan's gate, your unit and its "Also read" sections, look at the current code, and start. No extra plan review first unless the user asked or the basis really changed.
- If evidence shows an approved requirement is unsafe, contradictory, impossible, or needs a different owner, topology, dependency or product tradeoff, stop that part, record the evidence and look whether something in the code already does what the plan wants to add. Propose the smallest change yourself, with your recommendation (usually: use what exists as it is and drop the rest), and mark it `AMENDMENT_REQUIRED` until the user approves. More effort alone is no reason. Go on with independent work; report unrelated finds without widening the scope.
- Each live seam has one plan in charge; others consume its contract (`Supersedes:`, `Extends:`, `Consumes:`) or stop for a decision. A program that isn't active must not half-change live paths.

## Efficient execution and uncertainty resolution

- The lead starts the parallel parts; a helper starts none unless its brief says so. The lead starts every useful independent part and keeps working meanwhile, without inventing work to fill helpers. A helper does its whole task itself and names a new independent part in its result. Models, effort and kind of run: the owner's current model rule.
- Give a helper one complete task: goal, paths, end result, deciding check, what not to touch, when to stop. Send paths, not pasted text.
- A command and its result are one step. Wait on its own end signal; don't poll, don't start the same thing twice, and work on something else meanwhile. Resume the same run where you can instead of starting over.
- Search named folders for the owner, every caller and every second path (never all of `.project` or the whole computer). Match output to the question. For files alone use `rg -l` or `grep -l`, for matching line counts by file `rg -c`, for all matching lines to read `rg --heading -n`. Go straight to the lines when needed. Keep machine-parsed output unchanged. An empty or oddly small result is not proof of absence.
- For orientation use `git diff --stat`, named sections and selected JSON fields. Read the full relevant diff for review and raw evidence for failures, security, data and final checks. Reuse the original log for details without rerunning the job.
- Paperwork is not evidence: no source hashes, manifests, leases, receipts, ledgers or mirrored status for our own work unless an approved product or release protocol needs exactly that.

## Product priorities

- Speed and maintainability are requirements, but never at the price of correctness, accessibility, continuity, privacy or trust. Live state is pushed, not polled; publish only real changes.
- Windows, Linux and macOS are equal for CLI, daemon, terminal, install, files, paths and processes. Check each platform you affect or name the one you didn't.
- Settings hold only what a person, or an agent for them, chose deliberately. Observed, automatic, last-used, history, counter and progress state belongs to its own record, Session metadata or a device-local store. Consumers subscribe to single keys; a slider saves once per gesture.
- Optional parts (relays, plugins, catalogs, background services) never stop the server or daemon from starting: they become a typed "unavailable" with a visible reason. Only a positively identified security refusal may stop startup, before any credential leaves.
- Account content is read and written through the encryption mode and envelope owner. The stored `Account.encryptionMode`, never the presence of a key, says whether an Account is encrypted. Never invent or demand key material for plain Accounts. Encrypted data with missing or inconsistent material fails closed and is never read as plain.

## Discovery and evidence before change

- Reproduce the fault or find the failing path first, and follow it from the input through state and stored data to what the person sees.
- Search by symbol and by domain words (routes, commands, ids, storage keys, errors). Look for second owners, parsers, registries and copied lists; derive lists from the owner's export. An existing second owner in the path you touch is part of your repair; if that goes beyond your scope, mark it `[blocked]` instead of adding a third.
- Before you change code, be able to name the owner and why the change belongs there, who calls, reads and writes it, its tests, and every second or old path, also outside the files beside it. Stop searching once you know these and have looked for the same pattern elsewhere.
- Name every surface the change reaches (apps, CLI, platforms, roles, Agents, recovery, docs), send all through the one owner, and test each really different path once.
- Never compare raw Agent or backend ids: use `packages/protocol/src/plugins/contributionIdentity.ts` or `packages/agents/src/agentRoutingIdentity.ts`. Never hand-write lists or comparisons of Action ids outside `actionIds*.ts`.
- Code shows how something works, not why. Take reasons from decisions or history, or call them inferred. For someone else's contract, establish success, failure, cancellation and recovery from primary evidence and note the version.
- Before deleting or narrowing anything, trace every caller up to its entry points and mark each as affected or not, with the reason.
- Check hardest where a mistake is likely, costly and silent: stored formats, dedupe keys, migrations, encryption, watermarks, outside writes, long mechanical edits. Name the two or three facts that would hurt most if wrong, and test those.

## Scope-preserving solution economy

- First fix the complete outcome: everything the user or the plan asked for, including migration, removals, compatibility, accessibility, platforms and tests. Simplify only inside it.
- Then take the first option that fully works: add nothing; repair, reuse, merge or replace at the owner and move all its consumers; the language or standard library; the platform; a dependency the package already has; the smallest new code that is used at once.
- The right size is the smallest coherent repair at the owner, not the smallest diff. When you know the cause, look for the same pattern in the same file, its siblings, the other callers and every other place that makes the same decision, and repair them in the same change. A broad refactor is right when it leaves one owner; don't pull in unrelated debt or merge things that only look alike.
- An abstraction must remove more than it adds in what callers need to know, branch on or change together.
- Land behavior as a working path from the real entry through its owner to the result, never as unused groundwork wired into live code.
- For a new owner, stored state, concurrency or public interface, first write down how callers will use it.
- State an assumption about scale or platform in a type, assertion, test or short comment.
- If the real repair is blocked, mark it `[blocked]` with what the owner must change; a local patch isn't done.

## Compatibility and version skew

- The development database of this checkout is kept data. Never delete, reset, recreate, replace, truncate or clean it, also not to repair migration drift; follow `apps/stack/AGENTS.md` "Repo-local development database reconciliation".
- 0.2 updates to 0.3, and data stored by 0.2 stays readable for good. There is no way back to 0.2, and 0.2 and 0.3 parts don't work together: build nothing for either.
- If a change touches released launch options, terminal choices, approval modes or commands: try the same thing a person did on the released version, and keep its behavior unless the owner approved the change.
- Leave authored migrations unchanged until the release consolidation. Prepare schema, migration and code as a patch outside the shared checkout and land them in one commit: open schema edits break the running server for everybody.
- You may reconcile only this checkout's own development database. `main`, shared, staging, production, external, other checkouts' and QA databases need their own approval and backup. If you aren't sure which database it is, change none.

## Multi-agent and Git safety

Everybody works in this one shared checkout, and running apps reload what you save.

**Editing**
- Read a file's current bytes before you write, and merge with what others added. Coordinate only incompatible decisions, destructive moves, single-producer generated files, exclusive runtime resources, and shared stored schemas, migrations or wire contracts that others are working on.
- Write a complete, parseable file in one step (temporary file beside it, then rename). Never reformat other people's lines or write back a copy taken from tool output or an old backup.
- Every intermediate state must load: write the new module, export, schema or setting before its first use. Before you end a turn or hand over, check that every package you touched loads (`docs/testing.md`), or finish or take back your own edit. A broken load is urgent and yours until it works.
- Don't make worktrees or other copies of the code, not even in `/tmp`. Edit and test here directly; that is the normal way. Only work that can't load until it is whole, such as an open database step, stays a patch meanwhile. Test such a patch or compare with another version through `hstack-exec --base=<commit> --patch=<file>`; read one with `git show <commit>:<path>`.
- Switching off your own lines for a comparison: only in the files the check imports, for as short as possible, and note the bytes you wrote. Before you put them back, compare; if the file changed, add your lines to the current bytes. Never write a whole-file backup over it.

**Git**
- Never run `git reset`, `restore`, `clean`, `checkout`, `switch`, `stash` or anything that moves work out of the tree without explicit approval, in any part of a compound command. `git stash` takes everybody's changes in the whole repository. Use read-only Git to look. Don't create or delete branches unless asked.
- To see whether a failure is yours, never make a clean tree: use `git diff --stat <path>`, `git diff HEAD -- <path>`, or the test with `--base=<commit>`. If it stays unclear, report it as unattributed.
- On `v0.3`, land your own finished, checked work with the commit command in `docs/testing.md`, unless the user or your brief says otherwise. Any other staging, commit or push needs its own permission; never a plain `git push`. Land only your own changes, by file, or by patch where a file also holds somebody else's edit; never an inherited index.
- Every landing leaves `v0.3` loadable. A producer lands before or with its consumers. A changed schema, manifest, stored or generated format or dependency lands in one commit with every reader and its lockfile lines; prepare shared producers privately until the first consumer is ready. Generated files on `v0.3`: as `docs/testing.md` (3) says; releases and every other branch include the current ones.
- Use this machine's Git identity as it is. Check `git config user.name` and `user.email` before your first commit, stop if one is missing, never change them, and keep original authors when rebasing. GitHub API and UI writes go through `happier-bot`; the bot pushes only when a permission names it.
- Commit messages follow Conventional Commits: `<type>[optional scope][!]: <description>`. Add `Co-authored-by:` only for a verified person whose code, design, diagnosis, decisive reproduction or fix direction is materially in that commit; never for reports, reviews or confirmations.

**Processes and dependencies**
- Stop only processes you started and whose PID you recorded. Never kill by name, pattern or port. Only its named owner starts or stops a shared Stack.
- `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `patches/**` and `node_modules` are shared: never run a plain `pnpm install` here. Third-party versions and patches: try them in an app seat on a worker (`apps/stack/scripts/qa/app-seat.sh`, no linked `node_modules`), then land version or patch with its lockfile lines. Workspace wiring: `pnpm install --lockfile-only`, then install only through the dependency-refresh owner. A new workspace package lands together with its `pnpm-workspace.yaml` entry and lockfile importer.
- Write no summary, report or status files of your own: use the final answer, or a place that was approved for them.

## Testing: contract value, not test volume

`docs/testing.md` is the only text on running tests and landing. Run tests through `apps/stack/bin/hstack-exec -- <command>`; heavy work (whole groups, builds, containers, browsers, repository-wide types) with `--worker`.

- **Behavior changes:** write or update the test, see it fail for the intended reason, repair, see it pass, then tidy. Text, pure styling without interaction, accessibility or visibility effect, and mechanical moves need no new test; run the existing ones.
- **Test what a person or caller gets:** outcomes, state, error codes, contracts. No tests that repeat types, code structure, wiring, wording or raw styles.
- **Mock boundaries:** only what lies outside the process: third-party services, OS and process adapters, native SDKs, network, databases, clock, randomness. Domain services, parsers, stores, reducers, catalogs, feature decisions and state machines stay real. Use the package's testkit (App: `@/dev/testkit`), mirror the real schema, and assert results.

### Validation

- Smallest test first, then what the risk asks for, then the real running product for claims about it. Test the current source; never build, freeze or certify a separate release copy to finish a feature.
- A test that itself supplies what the real part before it should produce hasn't proven the journey. Where a value must survive reopening, retry, a second person or a child operation, try exactly that, with different values on each side.
- Before you build something visible, name how and where it will be seen working.
- If a live try needs a certain Home, feature, Account or build: check that it is there before the first step.
- A visible change is finished only when it was seen working on a running version that contains it; until then say "landed, not seen" and what is missing. A green test, unused wiring or a command still running is not that.
- What only real devices, outside tenants, mail, signing, packaging or production can show is a named release check, listed once. It holds up neither building nor landing.
- Reuse a passed check when its command, scope, result and circumstances still apply; repeat it when something relevant changed or you can't tell, not because work changed hands. "Passed" in a summary is not evidence. A check that didn't start, timed out or was killed is `not run`. Name a postponed check and when it will run.

## Code

- TypeScript stays strict. `@ts-ignore` is forbidden; `@ts-expect-error` only on the exact line with a reason. No production `any` or broad `as any` except at a truly untyped outer boundary with a one-line reason: take `unknown`, validate, narrow. Prefer `satisfies` and real schemas to casts, and inference to needless annotations; exported, wire, stored and security-relevant types are explicit.
- Compile only through repository scripts, `pnpm run tsc ...` or `node scripts/workspaces/runTypeScriptCli.mjs ...`. Never bare `tsc`, `npx tsc`, `node_modules/.bin/tsc` or `typescript/bin/tsc`; add no compiler fallback.
- No TODO/FIXME, debug output, dead or commented-out code in production. No other product's name in code, tests, file names, docs or commits, except products we connect to and licence notices.

### Files, folders, and moves

- Put code with its owner, in focused modules in the nearest real domain folder; avoid `utils`, `helpers`, `manager`, `misc` and `common`. Split by responsibility.
- Keep package aliases and exports when moving, and delete what became obsolete.
- Never hand-roll home-directory or path equality handling; use the owners named in `apps/ui/AGENTS.md` and `apps/cli/AGENTS.md`.

## Adversarial review and handoff

- Before every non-trivial handoff run `attack-conclusion` on your own work: another cause, the neighboring case, who else is affected, what can go. A gap becomes code only when reproduced or concretely reachable; otherwise name it as a risk.
- An independent reader, not the author, measures the deciding evidence again before a release, and before finished user-visible journeys, large integrated changes, and changes to databases, encryption, access between people or payments count as complete. Batch these readings at natural boundaries: they don't hold up each landing, unless a decision names that change. For plans and changes touching authorization, credentials or encryption the reader is Opus. After repairs, review the change and what it affects; repeat the whole only if contract, architecture, scope or risk changed.
- Review to refute. Findings are claims: derive them again from current evidence and reproduce them where needed, then judge impact, answer and authority separately. A real defect can come with an overbuilt fix. Review moving work without freezing it.
- A finding or proposal for a new step, control, check, helper or Action names the owner or component it reuses, or says that none fits.
- Check the deciding claims of helpers and other agents against source and evidence before you build on them. An accepted correction must also be in every replacement or combined version.
- Report the result first, with evidence; then failed, skipped and missing checks; then remaining risk. For behavior changes also name the owner, second ways removed or kept and why, and the mechanisms added and removed (checks, states, codes, timers, retries, files), each addition with its reason.

## Before you finish

- Did I repair the cause at its owner, and the same fault in its neighbors? Is there now a second place that decides?
- Did I add a check, limit, timer, retry, state or gate? Which reason under "New machinery" does it have? None: take it out. Simplify the machinery, never the feature.
- Did I refuse, ask again, leave out or narrow something the person, the plan or the owner had already decided? Put it back.
- Did I see the test fail first, and the real thing work? If not: say what is missing and when it will be tried.
- Is other people's work untouched, and does everything I touched load?
- Is every requested item done or marked `[blocked]`, and does the report say what failed, was skipped or is still at risk?
