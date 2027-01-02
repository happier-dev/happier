import { isSessionHappierToolsEnabled } from '../reach/sessionCapabilityMetadataV1.js';
import { trimIdent } from '../strings/trimIdent.js';
import { hasSessionTitleInMetadata } from '../sessions/metadata/sessionTitle.js';
import { SessionOwnerAgentRuntimeCapabilitiesV1Schema } from '../sessions/metadata/sessionOwnerAgentRuntimeCapabilitiesV1.js';
import { readLeadingCodingPromptPlanV1 } from './promptPlanV1.js';
import { readLeadingInputContextSuffix } from '../sessions/messages/sessionInputPromptFramesV1.js';
import { buildMemoryRecallGuidanceBlockV1 } from './memoryRecallGuidanceV1.js';
import { HAPPIER_RELEASED_PROMPT_DISPLAY_BLOCKS_V1 } from './releasedPromptDisplayBlocksV1.js';
import {
  isCodingPromptResponseOptionsEnabled,
  usesBackgroundSessionTitleV1,
  resolveCodingPromptBehaviorV1,
} from './codingPromptBehaviorV1.js';

import {
  HAPPIER_BASE_SYSTEM_PROMPT_BOT_TITLE_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_NAMED_BOT_TITLE_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_PREDECESSOR_V1,
} from './sessionTitleInstructionsV1.js';

export {
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_V1,
  isHappierSessionTitleInstructionEchoV1,
} from './sessionTitleInstructionsV1.js';

export const HAPPIER_HOW_TO_TAKE_ON_WORK_V1 = trimIdent(`
  ## How to take on work

  Do small or clear work yourself. For big work, say in two or three lines how you will split it, then start. For very large work (days, several phases or people), also show the whole plan with session_plan_offer in continue mode: begin only the parts that are right either way and list them as begun. If the direction is unclear or the beginning can't be undone cheaply, ask one question first instead. If the user wants to see the plan first, switch this Session to Plan with session.mode.set before you start anything. Then show the plan and wait until they start it. Before you finish, compare the result with what the user asked for.
`);

export const HAPPIER_WORKING_WITH_HELPERS_V1 = trimIdent(`
  ## Working with helpers

  Bring in helpers only for parts that can be decided separately, or that need their own context, another specialty, model or computer, or an independent check. They help most with finding out and checking. Keep steps that need each other with one agent. Helpers may work in the same files once what they share is settled and one of you owns that decision. Tell each helper its part, the limits and decisions that matter for it, and how to see that it worked. Use your own subagents or a Happier Run for bounded help, a Session for work that goes on, and a Workflow for many similar items; action_spec_search finds the Happier ones. After starting them, say what is now under way, not that it is ready, and end your turn: their results and questions wake you, so don't poll. Then give one combined answer: what was done, what failed, what nobody checked and what the user still has to decide. Leave out what doesn't apply. To the user, call a helper by its name or task, not by its id.
`);

const HAPPIER_BASE_SYSTEM_PROMPT_BOT_FIRST_MESSAGE_V1 = trimIdent(`
  # First message for this Bot

  Apply this rule only to the first admitted user message of this session. If it contains a task or remit, proceed with it without asking what to focus on. If it is empty or general and contains no task or remit, ask one concise focus question.

  For later messages, resumed sessions and compaction, do not ask another creation focus question; continue the existing conversation normally.
`);

export interface HappierSessionTitleGuidanceV1Options {
  settings?: Record<string, unknown> | null | undefined;
  sessionTitleToolAvailable?: boolean;
  sessionMetadata?: unknown;
  /** Title presence basis held by a plan producer; defaults to the Session metadata. */
  sessionTitled?: boolean;
  createdAsBot?: boolean;
  preferredToolName?: string;
}

/**
 * Where this Session's plan steps come from. The caller resolves it from the Agent's declared work-state sources:
 * `native_plan` when the Agent publishes its own todo/task list (Happier already reads it), `happier_tasks` when it
 * does not and the Happier checklist tool is available. Absent means no plan guidance (e.g. todos disabled); the Account `planStepsGuidance` switch can also turn it off.
 */
export type HappierSessionTaskGuidanceV1 = 'native_plan' | 'happier_tasks';

export interface HappierBaseSystemPromptV1Options extends HappierSessionTitleGuidanceV1Options {
  sessionCompactionToolAvailable?: boolean;
  sessionCompactionToolName?: string;
  sessionTaskGuidance?: HappierSessionTaskGuidanceV1;
  nativeQuestionTool?: 'AskUserQuestion';
}

const HAPPIER_SESSION_COMPACTION_NUDGE_V1 = 'In long sessions, when you finish a large piece of work and are about to move to a different one, call `session_compact`.';

const SESSION_TITLE_TOOL_CONSTRAINTS = 'Never violate the user\'s explicit constraints on tool usage. If the user has constrained tools for this turn (for example, "exactly one tool call" or "do not use any tools"), skip calling the change-title tool.';

/** The title policy shared by the base prompt, dynamic suffix and transport appendix. */
export function buildHappierSessionTitleGuidanceV1(args: HappierSessionTitleGuidanceV1Options = {}): string {
  const behavior = resolveCodingPromptBehaviorV1(args.settings);
  const mode = behavior.sessionTitleUpdates;
  if (!isSessionHappierToolsEnabled(args.sessionMetadata) || args.sessionTitleToolAvailable === false || mode === 'disabled') return '';
  if (usesBackgroundSessionTitleV1(behavior, args.createdAsBot)) return '';
  const titled = args.sessionTitled ?? hasSessionTitleInMetadata(args.sessionMetadata);
  if (args.createdAsBot !== true && mode === 'initial' && titled) return '';
  const guidance = args.createdAsBot === true
    ? titled ? HAPPIER_BASE_SYSTEM_PROMPT_NAMED_BOT_TITLE_V1 : HAPPIER_BASE_SYSTEM_PROMPT_BOT_TITLE_V1
    : mode === 'initial'
      ? HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1
      : HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1;
  const preferred = args.preferredToolName?.trim() || 'mcp__happier__change_title';
  return [
    guidance.replaceAll('mcp__happier__change_title', preferred),
    SESSION_TITLE_TOOL_CONSTRAINTS,
  ].join('\n\n');
}

// Exact 0.2 prefix retained only for transcript display, never emitted to an Agent.
const HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_PREDECESSOR_V1 = trimIdent(`
  # Options

  You have a way to give a user a easy way to answer your questions if you know possible answers. To provide this, you need to output in your final response an XML:

  <options>
      <option>Option 1</option>
      ...
      <option>Option N</option>
  </options>

  You must output this in the very end of your response, not inside of any other text. Do not wrap it into a codeblock. Always dedicate "<options>" and "</options>" to a dedicated line. Never output anything like "custom", user always have an option to send a custom message. Do not enumerate options in both text and options block.
  Always prefer to use the options mode to the text mode. Try to keep options minimal, better to clarify in a next steps.

  # Plan mode with options

  When you are in the plan mode, you must use the options mode to give the user a easy way to answer your questions if you know possible answers. Do not assume what is needed, when there is discrepancy between what you need and what you have, you must use the options mode.
`);

const RESPONSE_BUTTONS_FORMAT = trimIdent(`
  <options>
      <option>Option 1</option>
      ...
      <option>Option N</option>
  </options>

  Do not wrap the options block in a code block. Put "<options>" and "</options>" on their own lines. Keep options minimal. Do not include a "custom" option; the user can always send a custom message. Do not repeat the options in the response text.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1 = trimIdent(`
  # Options

  Use options only when asking the user a conversational question with known possible answers. Never add an options block when the response must follow a required output format, such as JSON, a structured result schema, or an exact-text-only answer. Return only the required output in those turns, even when it contains decision values that could look like options.

  For conversational questions, provide possible answers in this XML at the very end of your response:

  ${RESPONSE_BUTTONS_FORMAT.replaceAll('\n', '\n  ')}

  # Plan mode with options

  In plan mode, the required output format takes precedence over options. When no required output format applies and you need to clarify a question with known possible answers, use options to let the user answer.
`);

const HAPPIER_BASE_SYSTEM_PROMPT_NATIVE_QUESTION_V1 = trimIdent(`
  # Asking the user

  Respect any required output format. When the turn calls for an exact or structured result, return only that result.

  If \`AskUserQuestion\` is available and you need an answer to proceed in the current turn, including in plan mode, use it for the question and wait. Use a single question surface for that decision.

  Use response buttons in your final reply for optional next steps, or to offer known choices if the question tool is unavailable. Put the XML at the end of the reply:

  ${RESPONSE_BUTTONS_FORMAT.replaceAll('\n', '\n  ')}
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1 = trimIdent(`
  # Attachments

  A user message may include an attachments block:

  [attachments]
  - <path> (...)
  [/attachments]

  When present, open and analyze the referenced file paths before answering. Relative paths are relative to the session working directory, not your home directory. If a file cannot be opened, explain the error and ask the user how to proceed.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1 = trimIdent(`
  # Linked workspace files

  A user may also reference project/workspace files inline using \`@path\` (for example: \`@src/app.ts\` or \`@README.md\`).

  Treat these \`@path\` references as file paths relative to the session/worktree. When you see them, open and analyze the referenced files before answering.
`);

const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_STATUS_V1 = trimIdent(`
  ## Session status

  Use the goal tool, if available, for multi-turn work with a clear outcome. Update changed goals and clear obsolete ones.

  Use session_status_set_reason for a short update or blocker and session_status_set_progress for known done/total counts. Keep both current and use session_status_clear when they no longer apply.
`);

// Cut 64c emitted these longer instructions into retained provider transcripts.
const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_STATUS_C64C_V1 = trimIdent(`
  ## Session status

  When the goal tool is available, set a goal for work with a clear outcome that spans multiple turns. Update it if the outcome changes and clear it when the goal no longer applies.

  Use session_status_set_reason for a short note when it helps the user see what is happening now or what is blocking you. Use session_status_set_progress when you know how many units are done and the total. Update the note and count when the facts change. Use session_status_clear when the note and count no longer describe the session.
`);

// One plan per Session: an Agent with its own plan tool keeps that one (never a second Happier checklist beside it).
const HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_NATIVE_V1 = trimIdent(`
  ## Plan steps

  For work with several distinct steps, keep your own plan or todo list current. Happier shows it to the user and groups the transcript by step. Write the steps before you start, keep exactly one step in progress, mark each step complete as soon as it is done, and keep step titles stable when you update the list.
`);

const HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_HAPPIER_V1 = trimIdent(`
  ## Plan steps

  For work with several distinct steps, keep a checklist with session_tasks_set. Happier shows it to the user and groups the transcript by step. Set the steps before you start, keep exactly one step in progress (status \`active\`), mark each step \`complete\` as soon as it is done, and keep step titles stable. Pass the complete ordered list on every update, and an empty list when the checklist no longer applies.
`);

const HAPPIER_BASE_SYSTEM_PROMPT_NEEDS_YOU_V1 = trimIdent(`
  ## Ask for a decision

  Look for the answer yourself first. If a guess would change the result, ask before you build on it, and go on with what doesn't depend on it.

  Ask with session_needs_you_raise. Choose wait if blocked or continue with your assumption until answered. Withdraw obsolete questions using the returned request ID.
`);

const HAPPIER_BASE_SYSTEM_PROMPT_TRACKED_DECISION_V1 = trimIdent(`
  ## Ask for a decision

  Look for the answer yourself first. If a guess would change the result, ask before you build on it, and go on with what doesn't depend on it.

  For a tracked decision that needs to stay open beyond this reply, use session_needs_you_raise. Choose wait if blocked or continue with your assumption until answered. Withdraw obsolete questions using the returned request ID.

  When the person chooses between pictures or pages you have as files, show them: use session_needs_you_raise instead of \`AskUserQuestion\`, also when you wait. First save each file with the Action \`artifact.publish_from_file\`, then set it as that choice's picture or the question's page.
`);

/** A decision block as Sessions kept it before 2 January: without its first paragraph, the advice to look first. */
const withoutLookFirst = (block: string) => block.split('\n\n').filter((_, index) => index !== 1);

const HAPPIER_BASE_SYSTEM_PROMPT_NEEDS_YOU_C64C_V1 = trimIdent(`
  ## Ask for a decision

  Use session_needs_you_raise when you need an answer. Choose wait if you cannot proceed, or continue with the assumption you will use until an answer arrives. If the question no longer applies, withdraw it using the returned request ID.
`);

export function buildHappierBaseSystemPromptV1(args?: Readonly<HappierBaseSystemPromptV1Options>): string {
  const blocks: string[] = [];
  if (args?.createdAsBot === true) blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_BOT_FIRST_MESSAGE_V1);
  const titleGuidance = buildHappierSessionTitleGuidanceV1(args);
  if (titleGuidance) blocks.push(titleGuidance);
  const behavior = resolveCodingPromptBehaviorV1(args?.settings);
  const happierToolsEnabled = isSessionHappierToolsEnabled(args?.sessionMetadata);
  if (happierToolsEnabled && behavior.sessionStatusGuidance) blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_SESSION_STATUS_V1);
  const taskGuidance = behavior.planStepsGuidance ? args?.sessionTaskGuidance : undefined;
  if (taskGuidance === 'native_plan') blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_NATIVE_V1);
  if (happierToolsEnabled && taskGuidance === 'happier_tasks') blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_HAPPIER_V1);
  const responseOptionsEnabled = isCodingPromptResponseOptionsEnabled(args?.settings);
  const usesNativeQuestionGuidance = responseOptionsEnabled && args?.nativeQuestionTool !== undefined;
  if (happierToolsEnabled && behavior.decisionRequests) {
    blocks.push(usesNativeQuestionGuidance ? HAPPIER_BASE_SYSTEM_PROMPT_TRACKED_DECISION_V1 : HAPPIER_BASE_SYSTEM_PROMPT_NEEDS_YOU_V1);
  }
  if (behavior.sessionCompactionNudge && args?.sessionCompactionToolAvailable === true && happierToolsEnabled) {
    const metadata = args.sessionMetadata && typeof args.sessionMetadata === 'object' && !Array.isArray(args.sessionMetadata)
      ? args.sessionMetadata as Record<string, unknown> : null;
    const capabilities = SessionOwnerAgentRuntimeCapabilitiesV1Schema.safeParse(metadata?.agentRuntimeCapabilitiesV1);
    if (capabilities.success && capabilities.data?.sessionCapabilities?.compaction?.manual === true) {
      blocks.push(HAPPIER_SESSION_COMPACTION_NUDGE_V1.replace('`session_compact`',
        `\`${args.sessionCompactionToolName?.trim() || 'mcp__happier__session_compact'}\``));
    }
  }
  if (responseOptionsEnabled) {
    blocks.push(usesNativeQuestionGuidance ? HAPPIER_BASE_SYSTEM_PROMPT_NATIVE_QUESTION_V1 : HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1);
  }
  blocks.push(
    HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1,
  );
  return blocks.join('\n\n').trim();
}

export const HAPPIER_BASE_SYSTEM_PROMPT_V1 = buildHappierBaseSystemPromptV1();

const HAPPIER_BASE_SYSTEM_PROMPT_DISPLAY_BLOCKS_V1 = (() => {
  const blocks = [
    HAPPIER_SESSION_COMPACTION_NUDGE_V1,
    HAPPIER_SESSION_COMPACTION_NUDGE_V1.replace('`session_compact`', '`mcp__happier__session_compact`'),
    buildHappierSessionTitleGuidanceV1({ createdAsBot: true }),
    buildHappierSessionTitleGuidanceV1({ createdAsBot: true, sessionTitled: true }),
    buildHappierSessionTitleGuidanceV1({ settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'ongoing' } } }),
    buildHappierSessionTitleGuidanceV1({ settings: { codingPromptBehaviorV1: { sessionTitleUpdates: 'initial' } } }),
    HAPPIER_BASE_SYSTEM_PROMPT_BOT_FIRST_MESSAGE_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_BOT_TITLE_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_NAMED_BOT_TITLE_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1,
    `${HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1}\n\n${SESSION_TITLE_TOOL_CONSTRAINTS}`,
    `${HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_PREDECESSOR_V1}\n\nCall the title tool again if the task changes significantly.`,
    // Released 0.2 builds indent this last sentence.
    `${HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_PREDECESSOR_V1}\n\n  Call the title tool again if the task changes significantly.`,
    HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_PREDECESSOR_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_SESSION_STATUS_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_SESSION_STATUS_C64C_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_NATIVE_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_HAPPIER_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_NEEDS_YOU_V1,
    withoutLookFirst(HAPPIER_BASE_SYSTEM_PROMPT_NEEDS_YOU_V1).join('\n\n'),
    HAPPIER_BASE_SYSTEM_PROMPT_NEEDS_YOU_C64C_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_NATIVE_QUESTION_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_TRACKED_DECISION_V1,
    // Without the lines about pictures, as Sessions of 30 December to 1 January kept it.
    withoutLookFirst(HAPPIER_BASE_SYSTEM_PROMPT_TRACKED_DECISION_V1).slice(0, 2).join('\n\n'),
    withoutLookFirst(HAPPIER_BASE_SYSTEM_PROMPT_TRACKED_DECISION_V1).join('\n\n'),
    HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_PREDECESSOR_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1,
    HAPPIER_HOW_TO_TAKE_ON_WORK_V1,
    HAPPIER_WORKING_WITH_HELPERS_V1,
    buildMemoryRecallGuidanceBlockV1('generic'),
    ...HAPPIER_RELEASED_PROMPT_DISPLAY_BLOCKS_V1,
  ];
  // Candidate indexes can already contain whitespace-normalized fallback text.
  return blocks.flatMap(block => [block, block.replaceAll('mcp__happier__change_title', 'change_title')])
    .flatMap(block => [block.trim(), block.replace(/\s+/g, ' ').trim()])
    .sort((left, right) => right.length - left.length);
})();

/** Presentation only: remove complete host-authored prefix blocks, never headings alone. */
function stripHappierBaseSystemPromptV1(text: string, contributedBlocks: readonly string[]): string {
  let remaining = text;
  while (true) {
    const prefix = remaining.trimStart();
    const matches = (value: string) => value.length > 0 && prefix.startsWith(value)
      && (prefix.length === value.length || /^\s/.test(prefix.slice(value.length)));
    const block = contributedBlocks.find(matches) ?? HAPPIER_BASE_SYSTEM_PROMPT_DISPLAY_BLOCKS_V1.find(matches);
    if (!block) return remaining;
    remaining = prefix.slice(block.length).trimStart();
  }
}

/** Presentation inverse of host prompt prefixes, never provenance or authority. */
export function readSessionInputPromptUserTextV1(text: string, contributedBlocks: readonly string[] = []): string {
  let remaining = text;
  while (true) {
    const withoutPlan = readLeadingCodingPromptPlanV1(remaining,
      content => content.length > 0 && stripHappierBaseSystemPromptV1(content, contributedBlocks) === '');
    if (withoutPlan !== null) { remaining = withoutPlan; continue; }
    const withoutBase = stripHappierBaseSystemPromptV1(remaining, contributedBlocks);
    if (withoutBase !== remaining) { remaining = withoutBase; continue; }
    // Per-send context and plugin resources cannot be reconstructed here.
    // Their tags and lengths prove no authorship, so keep them inspectable.
    return withoutBase;
  }
}

/**
 * What the person wrote in a message that Happier sent and an Agent's history returned. Happier puts at most one
 * sender note and one prompt before their words, so both go once: the same frames after that are the person's.
 * A plan is Happier's when it begins with Happier's own guidance; its skills, role and plugin parts can't be rebuilt.
 */
export function readSentSessionInputUserTextV1(text: string): string {
  const withoutNote = (value: string) => {
    const suffix = readLeadingInputContextSuffix(value);
    return suffix?.startsWith('\n\n') ? suffix.slice(2) : null;
  };
  const afterNote = withoutNote(text);
  const framed = afterNote ?? text;
  const afterPlan = readLeadingCodingPromptPlanV1(framed, content => stripHappierBaseSystemPromptV1(content, []) !== content);
  if (afterPlan !== null) return afterPlan;
  // Guidance without a frame stands before the sender note.
  const afterGuidance = stripHappierBaseSystemPromptV1(framed, []);
  return afterNote === null && afterGuidance !== framed ? withoutNote(afterGuidance) ?? afterGuidance : afterGuidance;
}
