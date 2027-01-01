# Claude Code

- `AGENTS.md` is loaded through the root `CLAUDE.md`; don't read it again.
- A background helper can't ask for permission. When a tool call is refused, don't repeat it: report the tool, the command and the missing permission. Run commands that need a person's yes in the foreground.
- Before you brief, build, capture or judge anything a person sees, read `.claude/references/ui-orchestration.md` and load `happier-ui-craft`.

## Helpers and Happier runs

- The owner's current model rule says who does what, and whether as a Claude helper or a Happier run (programme work: `.project/tmp/P03-ASSESS-1223/MODELS.md`). Without one, use Claude's own helpers, and Happier runs only when the user asks for them or for another backend, provider, model or account.
- Set model and effort at every start; helpers inherit the Session's setting otherwise. Never change backend, provider, model or account quietly, also not after a failure. Standard speed only: go on with the same run where it accepts a message and stays on Standard, otherwise start a fresh one from its notes.
- Find the current contract with `action_spec_search` and `action_spec_get`, and valid values with `action_options_resolve`; don't guess. Bounded work: `subagents.delegate.start`; finer control: `execution.run.start`. Leave `sessionId` out to host the run in this Session; name another Session only when you are authorized to.
- Wait with `execution.run.wait` or the run's own end signal. A timeout or reconnect says nothing about the run: check `execution.run.get` once and wait again.
- `session.spawn_new` creates an independent lasting Session; it is not ordinary delegation.
- A helper's record starts with the verdict, then the deciding evidence and what is still missing. No fixed length.
- Keep one lead Session. Compact it after a finished milestone and keep decisions, open duties, evidence paths and what wakes you.
