import { trimIdent } from '../strings/trimIdent.js';

const SESSION_TITLE_HEADING = '# Session title';
const SESSION_TITLE_INITIAL_QUALIFIER = 'Unless the user supplied an explicit title or name,';

export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1 = trimIdent(`
  ${SESSION_TITLE_HEADING}

  At the start of the Session, before you respond to the first user message, call the change_title tool only if the Session has no title. Choose a short, descriptive title based on the user's message. If the Session already has a title, leave it.

  The tool may be exposed under different names depending on the provider. Prefer "mcp__happier__change_title" when available; otherwise use an equivalent alias (for example: change_title).
`);

// Ongoing naming and earlier initial-mode transcripts share this wording.
export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1 = trimIdent(`
  ${SESSION_TITLE_HEADING}

  ${SESSION_TITLE_INITIAL_QUALIFIER} at the start of the session (before you respond to the first user message), you MUST call the change_title tool once to set a short, descriptive session title based on the user's message.

  Preserve any explicit title or name supplied by the user instead of replacing it automatically.

  This title-change tool call is always allowed and does not require asking the user for permission.

  The tool may be exposed under different names depending on the provider. Prefer "mcp__happier__change_title" when available; otherwise use an equivalent alias (for example: change_title).
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1 = trimIdent(`
  ${HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1}

  Call the title tool again if the task changes significantly, while preserving an explicit title or name supplied by the user.
`);

export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_V1 = HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_ONGOING_V1;

// The moving 0.2 predecessor (f18aba940c) emits this earlier title policy.
export const HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_PREDECESSOR_V1 = HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1
  .replace(`${SESSION_TITLE_INITIAL_QUALIFIER} at`, 'At')
  .replace('\n\nPreserve any explicit title or name supplied by the user instead of replacing it automatically.', '');

export const HAPPIER_BASE_SYSTEM_PROMPT_BOT_TITLE_V1 = trimIdent(`
  ${SESSION_TITLE_HEADING}

  At the start of the session, before you respond to the first user message, if this Bot is unnamed, use the change_title tool to choose a short persona name that reflects its remit. Preserve an explicit title or name supplied by the user. An empty title is automatic naming, and a generic "New bot" placeholder is not an explicit name.

  This title-change tool call is allowed and does not require asking the user for permission.

  The tool may be exposed under different names depending on the provider. Prefer "mcp__happier__change_title" when available; otherwise use an equivalent alias (for example: change_title).

  Keep this persona name as tasks change; rename it only when the user asks.
`);

/** For a Bot that has its name already, chosen by the person or taken from its template. */
export const HAPPIER_BASE_SYSTEM_PROMPT_NAMED_BOT_TITLE_V1 = trimIdent(`
  ${SESSION_TITLE_HEADING}

  This Bot already has a name, shown as its session title. Keep it, also when its template or instructions use another name. Use the change_title tool only when the user asks for another name, or when the name is just the generic "New bot" placeholder.

  The tool may be exposed under different names depending on the provider. Prefer "mcp__happier__change_title" when available; otherwise use an equivalent alias (for example: change_title).
`);

function normalizeSessionTitleInstruction(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase();
}

// Native titles and previews can contain just the beginning of a host-authored title block.
const SESSION_TITLE_INITIAL_SIGNATURE = normalizeSessionTitleInstruction(`${SESSION_TITLE_HEADING} ${SESSION_TITLE_INITIAL_QUALIFIER}`);
const SESSION_TITLE_INITIAL_INSTRUCTION = normalizeSessionTitleInstruction(HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1);
const SESSION_TITLE_INSTRUCTION_PREFIXES_V1 = [
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_LEGACY_INITIAL_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_BOT_TITLE_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_NAMED_BOT_TITLE_V1,
  HAPPIER_BASE_SYSTEM_PROMPT_SESSION_TITLE_PREDECESSOR_V1,
].map(instruction => normalizeSessionTitleInstruction(instruction).match(/^.*?\bchange_title tool\b/u)?.[0])
  .filter(prefix => prefix !== undefined);

export function isHappierSessionTitleInstructionEchoV1(title: string): boolean {
  const normalized = normalizeSessionTitleInstruction(title);
  // Kimi Code 2.9.0 can cut a framed prompt before the tool-name marker. Match
  // the exact instruction from its distinctive opening clause up to the cut.
  return (normalized.startsWith(SESSION_TITLE_INITIAL_SIGNATURE) && SESSION_TITLE_INITIAL_INSTRUCTION.startsWith(normalized))
    || SESSION_TITLE_INSTRUCTION_PREFIXES_V1.some(prefix =>
      normalized.startsWith(prefix) && !/^\w/u.test(normalized.slice(prefix.length)));
}
