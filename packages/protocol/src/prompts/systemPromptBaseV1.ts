import { trimIdent } from '../strings/trimIdent.js';
import { isSessionHappierToolsEnabled } from '../mcpServers/sessionSelectionV1.js';
import {
  isCodingPromptResponseOptionsEnabled,
  resolveCodingPromptBehaviorV1,
  resolveCodingPromptSessionTitleInstructionModeV1,
} from './codingPromptBehaviorV1.js';

import {
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1,
} from './sessionTitleInstructionsV1.js';

export {
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_V1,
  isHappierSessionTitleInstructionEchoV1,
} from './sessionTitleInstructionsV1.js';

const RESPONSE_OPTIONS_XML = trimIdent(`
  <options>
      <option>Option 1</option>
      ...
      <option>Option N</option>
  </options>
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1 = trimIdent(`
  # Options

  You have a way to give a user a easy way to answer your questions if you know possible answers. To provide this, you need to output in your final response an XML:

  ${RESPONSE_OPTIONS_XML.replaceAll('\n', '\n  ')}

  You must output this in the very end of your response, not inside of any other text. Do not wrap it into a codeblock. Always dedicate "<options>" and "</options>" to a dedicated line. Never output anything like "custom", user always have an option to send a custom message. Do not enumerate options in both text and options block.
  Always prefer to use the options mode to the text mode. Try to keep options minimal, better to clarify in a next steps.

  # Plan mode with options

  When you are in the plan mode, you must use the options mode to give the user a easy way to answer your questions if you know possible answers. Do not assume what is needed, when there is discrepancy between what you need and what you have, you must use the options mode.
`);

function buildNativeQuestionGuidance(nativeQuestionTool: string): string {
  return trimIdent(`
    # Asking the user

    If the \`${nativeQuestionTool}\` tool is available and you need a decision before you can proceed, including in plan mode, ask with that tool and wait for the answer. Ask once and keep the choices few.

    Use response buttons in your final reply for optional next steps, or to offer known choices if the question tool is unavailable.
  `) + '\n\n' + RESPONSE_OPTIONS_XML + '\n\n'
    + 'Put the options block at the very end of your response, outside any code block. Put each options tag on its own line. Keep the options few and avoid repeating them in prose. The user can always reply in their own words.';
}

export const HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1 = trimIdent(`
  # Attachments

  A user message may include an attachments block:

  [attachments]
  - <path> (...)
  [/attachments]

  When present, open and analyze the referenced file paths before answering. If an image attachment is already included inline in the user message, analyze it directly and do not call \`view_image\` or file-read tools on the same path. Relative paths are relative to the session working directory, not your home directory. If a file cannot be opened, explain the error and ask the user how to proceed.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1 = trimIdent(`
  # Linked workspace files

  A user may also reference project/workspace files inline using \`@path\` (for example: \`@src/app.ts\` or \`@README.md\`).

  Treat these \`@path\` references as file paths relative to the session/worktree. When you see them, open and analyze the referenced files before answering.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_DIAGRAMS_V1 = trimIdent(`
  # Diagrams

  A \`mermaid\` code block in your Markdown reply renders as a diagram in Happier. Use one when a structure you changed or explained (architecture, data flow, before and after) is clearer as a diagram than as prose; otherwise answer in prose.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_V1 = trimIdent(`
  # Plan steps

  When you keep a plan or todo list for work with several distinct steps, Happier shows it to the user. Write the steps before you start, keep exactly one step in progress, mark each step complete as soon as it is done, and keep step titles stable when you update the list.
`);

export function buildHappierBaseSystemPromptV1(args?: Readonly<{
  settings?: Record<string, unknown> | null | undefined;
  sessionTitleToolAvailable?: boolean;
  nativeQuestionTool?: string;
  sessionMetadata?: unknown;
}>): string {
  const blocks: string[] = [];
  const sessionTitleUpdatesMode = resolveCodingPromptSessionTitleInstructionModeV1(args?.settings, args?.sessionMetadata);
  const titleToolAvailable = args?.sessionTitleToolAvailable !== false && isSessionHappierToolsEnabled(args?.sessionMetadata);
  if (titleToolAvailable && sessionTitleUpdatesMode === 'initial') {
    blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1);
  } else if (titleToolAvailable && sessionTitleUpdatesMode === 'ongoing') {
    blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1);
  }
  if (isCodingPromptResponseOptionsEnabled(args?.settings)) {
    blocks.push(args?.nativeQuestionTool
      ? buildNativeQuestionGuidance(args.nativeQuestionTool)
      : HAPPIER_BASE_SYSTEM_PROMPT_OPTIONS_V1);
  }
  const behavior = resolveCodingPromptBehaviorV1(args?.settings);
  if (behavior.planStepsGuidance) blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_PLAN_STEPS_V1);
  if (behavior.visualSuggestions) blocks.push(HAPPIER_BASE_SYSTEM_PROMPT_DIAGRAMS_V1);
  blocks.push(
    HAPPIER_BASE_SYSTEM_PROMPT_ATTACHMENTS_V1,
    HAPPIER_BASE_SYSTEM_PROMPT_LINKED_WORKSPACE_FILES_V1,
  );
  return blocks.join('\n\n').trim();
}

export const HAPPIER_BASE_SYSTEM_PROMPT_V1 = buildHappierBaseSystemPromptV1();
