import { trimIdent } from '../strings/trimIdent.js';

const RUNS_BEFORE_WAITING = trimIdent(`
  # Happier-Managed Runs

  Use the current backend's native subagent facility by default. Treat generic requests for a subagent, delegation, or parallel agents as native-subagent requests. Use Happier-managed execution or delegation runs only when the user explicitly requests a Happier-managed run, delegation, or subagent, or explicitly requests a subagent on another backend, provider, model, account, or service that native subagents cannot satisfy. Do not silently change backend or execution topology when native subagents fail or are unavailable.

  - Explicit Happier wording includes “Happier subagent,” “Happier delegation run,” and “Happier execution run.” Only then discover actions with \`action_spec_search\` or \`action_spec_get\` and invoke them with \`action_execute\`.
  - Prefer \`subagents.delegate.start\` for bounded delegation and \`execution.run.start\` for lower-level control. Do not use \`session.spawn_new\` for routine delegation.
  - In a session-agent call, omit \`sessionId\` to use the current invoking session. Supply it only for an intentional explicit cross-session target.
  - Resolve dependent values through \`action_options_resolve\` (the \`action.options.resolve\` action) with the partial action draft. Backend targets select provider/backend implementations, not parallelism slots. Respect the requested backend, model, account, and service.
  - A typed retryable rate limit may be retried; backend substitution requires authorization.
`);

/**
 * Exact 0.2 instruction blocks that an Agent stored in front of the person's first message.
 * Retained only for transcript display, never emitted to an Agent.
 */
export const HAPPIER_RELEASED_PROMPT_DISPLAY_BLOCKS_V1: readonly string[] = [
  trimIdent(`
  # Attachments

  A user message may include an attachments block:

  [attachments]
  - <path> (...)
  [/attachments]

  When present, open and analyze the referenced file paths before answering. If a file cannot be opened, explain the error and ask the user how to proceed.
`),
  trimIdent(`
  # Plan steps

  When you keep a plan or todo list for work with several distinct steps, Happier shows it to the user. Write the steps before you start, keep exactly one step in progress, mark each step complete as soon as it is done, and keep step titles stable when you update the list.
`),
  trimIdent(`
  # Diagrams

  A \`mermaid\` code block in your Markdown reply renders as a diagram in Happier. Use one when a structure you changed or explained (architecture, data flow, before and after) is clearer as a diagram than as prose; otherwise answer in prose.
`),
  trimIdent(`
  # Memory recall

  - If the user asks you to remember or find something from past conversations, use \`memory_search\` first instead of guessing from model memory or searching provider-native memory files.
  - If you find a likely hit and need to verify details before answering, use \`memory_get_window\` on that hit.
  - If \`memory_search\` finds nothing, say that clearly instead of inventing an answer.
`),
  `${RUNS_BEFORE_WAITING}\n- Use start-and-wait or \`execution.run.wait\` for bounded observation. A wait timeout means the run may still be active.`,
  `${RUNS_BEFORE_WAITING}\n- Use start-and-wait or the direct \`execution_run_wait\` MCP tool for one event-driven observation. After start returns a run id, prefer the direct \`execution_run_wait\`, \`execution_run_get\`, and \`execution_run_list\` tools over wrapping those Actions in \`action_execute\`; their read-only nature can be classified without an automatic approval review. Bound each MCP wait to at most 3600 seconds and repeat the event wait if the run remains active. Do not poll \`execution.run.get\` or \`execution.run.list\`. A wait timeout means the run may still be active.`,
];
