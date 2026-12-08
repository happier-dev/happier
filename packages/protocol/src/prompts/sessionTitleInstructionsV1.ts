import { trimIdent } from '../strings/trimIdent.js';

export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 = trimIdent(`
  # Session title

  At the start of the session (before you respond to the first user message), you MUST call the change_title tool once to set a short, descriptive session title based on the user's message.

  This title-change tool call is always allowed and does not require asking the user for permission.

  The tool may be exposed under different names depending on the provider. Prefer "mcp__happier__change_title" when available; otherwise use an equivalent alias (for example: change_title).
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1 = trimIdent(`
  ${HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1}

  Call the title tool again if the task changes significantly.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_V1 = HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1;

function normalizeSessionTitleInstruction(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase();
}

// Providers can return only the beginning of the instruction as their title.
const SESSION_TITLE_INSTRUCTION_PREFIX_V1 = normalizeSessionTitleInstruction(
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
).match(/^.*?\bchange_title tool\b/u)?.[0];

export function isHappierSessionTitleInstructionEchoV1(title: string): boolean {
  const prefix = SESSION_TITLE_INSTRUCTION_PREFIX_V1;
  const normalized = normalizeSessionTitleInstruction(title);
  return prefix !== undefined && normalized.startsWith(prefix) && !/^\w/u.test(normalized.slice(prefix.length));
}
