import { z } from 'zod';

import { lazySchema } from '../lazySchema.js';

/**
 * Structured completion facts rendered as a three-line notification:
 * working-tree size, what the turn did, and the suggested next action.
 */
export const CompletionNotificationSummaryV1Schema = lazySchema(() => z.object({
  v: z.literal(1).default(1),
  filesChanged: z.number().int().nonnegative().nullable().default(null),
  linesAdded: z.number().int().nonnegative().nullable().default(null),
  linesRemoved: z.number().int().nonnegative().nullable().default(null),
  whatDone: z.string().trim().min(1).max(200),
  nextActionLabel: z.string().trim().min(1).max(60).nullable().default(null),
  nextActionPrompt: z.string().trim().min(1).max(200).nullable().default(null),
}).passthrough());

export type CompletionNotificationSummaryV1 = z.infer<typeof CompletionNotificationSummaryV1Schema>;

export const STRICT_LOCAL_ONLY_SUMMARY_MAX_CHARS = 160;

/**
 * Strict local-only notifications never expose the session title, which is
 * usually derived from the first prompt and can contain paths or task details.
 */
export const STRICT_LOCAL_ONLY_NOTIFICATION_TITLE = 'Session';

const CODE_FENCE_PATTERN = /```[\s\S]*?(?:```|$)/g;
const INLINE_CODE_PATTERN = /`[^`\n]*`/g;
const URL_PATTERN = /\b(?:https?|wss?):\/\/\S+/gi;
const WINDOWS_PATH_PATTERN = /\b[A-Za-z]:\\(?:[^\s\\]+\\)*[^\s\\]*/g;
const POSIX_PATH_PATTERN = /(?:^|[\s(])(?:\.{0,2}\/|~\/)[^\s)]+/g;
const RELATIVE_PATH_PATTERN = /(?:^|[\s(])(?:[\w.-]+\/)+[\w.-]+(?:\.[\w-]+)?(?=[\s).,;:]|$)/g;
const FILE_WITH_EXTENSION_PATTERN = /\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|php|cs|cpp|c|h|hpp|json|ya?ml|toml|ini|env|md|txt|log|sql|sh|ps1)\b/gi;
const LONG_TOKEN_PATTERN = /\b[A-Za-z0-9+/_-]{24,}={0,2}\b/g;
const ENV_ASSIGNMENT_PATTERN = /\b[A-Z][A-Z0-9_]{2,}=[^\s]+/g;
const DIFF_LINE_PATTERN = /^(?:diff --git|index [0-9a-f]+\.\.|@@|\+\+\+|---|\+|-)\s?/;
const RAW_DIFF_HEADER_PATTERN = /^(?:diff --git|index [0-9a-f]+\.\.|@@|\+\+\+ |--- )/;

function normalizeText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function truncateAtWordBoundary(value: string, maxChars: number): string {
  if (value.length <= maxChars) return value;
  const slice = value.slice(0, Math.max(0, maxChars - 1));
  const lastSpace = slice.lastIndexOf(' ');
  const trimmed = (lastSpace > Math.floor(maxChars * 0.6) ? slice.slice(0, lastSpace) : slice).trimEnd();
  return `${trimmed}…`;
}

function looksLikeCodeOrLog(value: string): boolean {
  if (!value) return false;
  if (/^[{}[\]();\s]+$/.test(value)) return true;
  const symbols = (value.match(/[{}[\]();=<>|\\]/g) ?? []).length;
  return symbols / value.length > 0.18;
}

/**
 * Strict local-only notifications may carry a short natural-language summary,
 * never file paths, commands, diffs, logs or opaque tokens. The sanitizer is
 * deterministic and runs locally on the machine that owns the session.
 */
export function sanitizeStrictLocalOnlySummary(
  value: unknown,
  maxChars: number = STRICT_LOCAL_ONLY_SUMMARY_MAX_CHARS,
): string | null {
  if (typeof value !== 'string') return null;
  const withoutFences = value.replace(CODE_FENCE_PATTERN, ' ');
  const firstMeaningfulLine = withoutFences
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !DIFF_LINE_PATTERN.test(line));
  if (!firstMeaningfulLine) return null;

  const sanitized = firstMeaningfulLine
    .replace(INLINE_CODE_PATTERN, ' ')
    .replace(URL_PATTERN, ' ')
    .replace(WINDOWS_PATH_PATTERN, ' ')
    .replace(POSIX_PATH_PATTERN, ' ')
    .replace(RELATIVE_PATH_PATTERN, ' ')
    .replace(FILE_WITH_EXTENSION_PATTERN, ' ')
    .replace(ENV_ASSIGNMENT_PATTERN, ' ')
    .replace(LONG_TOKEN_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,.\-–—]+/, '')
    .trim();

  if (!sanitized || looksLikeCodeOrLog(sanitized)) return null;
  return truncateAtWordBoundary(sanitized, Math.max(1, Math.floor(maxChars)));
}

export type StrictLocalOnlyNotificationStatus =
  | 'completed'
  | 'failed'
  | 'approval_waiting'
  | 'input_waiting';

const STRICT_STATUS_PREFIX: Readonly<Record<StrictLocalOnlyNotificationStatus, string>> = {
  completed: 'Completed',
  failed: 'Failed',
  approval_waiting: 'Approval waiting',
  input_waiting: 'Input waiting',
};

export function buildStrictLocalOnlyNotificationBody(params: Readonly<{
  status: StrictLocalOnlyNotificationStatus;
  summaryText?: string | null;
  maxChars?: number;
}>): string {
  const prefix = STRICT_STATUS_PREFIX[params.status];
  const summary = sanitizeStrictLocalOnlySummary(params.summaryText, params.maxChars);
  return summary ? `${prefix} · ${summary}` : prefix;
}

export function buildCompletionNotificationSummaryLines(
  value: CompletionNotificationSummaryV1,
): readonly [string, string, string] {
  const filesChanged = value.filesChanged;
  const linesAdded = value.linesAdded ?? 0;
  const linesRemoved = value.linesRemoved ?? 0;
  const changeLine = filesChanged === null
    ? 'Working-tree size unavailable'
    : filesChanged === 0
      ? 'No working-tree changes'
      : `${filesChanged} file${filesChanged === 1 ? '' : 's'} changed (+${linesAdded}/−${linesRemoved} lines)`;
  const doneLine = `Done: ${value.whatDone}`;
  const nextLine = value.nextActionPrompt
    ? `Next: ${value.nextActionLabel ?? value.nextActionPrompt}`
    : 'Next: review the result';
  return [changeLine, doneLine, nextLine];
}

export function buildCompletionNotificationSummaryBody(
  value: CompletionNotificationSummaryV1,
): string {
  return buildCompletionNotificationSummaryLines(value).join('\n');
}

const MARKDOWN_HEADING_PATTERN = /^#{1,6}\s+/;
const MARKDOWN_HEADING_ONLY_PATTERN = /^#{1,6}\s+\S+\s*$/;
const MARKDOWN_LIST_PREFIX_PATTERN = /^(?:[-*+]|\d+[.)])\s+/;
const MARKDOWN_EMPHASIS_PATTERN = /[*_~]+/g;

/**
 * Turn text is the only durable description of what changed that the daemon
 * already holds. This keeps the notification local (no extra model call) while
 * producing one readable line: first meaningful sentence, no markdown or code.
 */
export function deriveCompletionNotificationDoneText(
  assistantText: unknown,
  maxChars: number = 160,
): string {
  if (typeof assistantText !== 'string') return 'Turn completed';
  const withoutFences = assistantText.replace(CODE_FENCE_PATTERN, ' ');
  const line = withoutFences
    .split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate.length > 0
      && !RAW_DIFF_HEADER_PATTERN.test(candidate)
      && !MARKDOWN_HEADING_ONLY_PATTERN.test(candidate));
  if (!line) return 'Turn completed';
  const cleaned = line
    .replace(MARKDOWN_HEADING_PATTERN, '')
    .replace(MARKDOWN_LIST_PREFIX_PATTERN, '')
    .replace(INLINE_CODE_PATTERN, ' ')
    .replace(MARKDOWN_EMPHASIS_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Turn completed';
  const firstSentence = cleaned.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? cleaned;
  return truncateAtWordBoundary(firstSentence, Math.max(1, Math.floor(maxChars)));
}

export function buildCompletionNotificationSummaryV1(
  params: Readonly<{
    assistantText?: string | null;
    filesChanged?: number | null;
    linesAdded?: number | null;
    linesRemoved?: number | null;
    nextAction?: Readonly<{ label: string; prompt: string }> | null;
    maxDoneChars?: number;
  }>,
): CompletionNotificationSummaryV1 {
  const filesChanged = typeof params.filesChanged === 'number' && Number.isFinite(params.filesChanged)
    ? Math.max(0, Math.trunc(params.filesChanged))
    : null;
  const linesAdded = typeof params.linesAdded === 'number' && Number.isFinite(params.linesAdded)
    ? Math.max(0, Math.trunc(params.linesAdded))
    : null;
  const linesRemoved = typeof params.linesRemoved === 'number' && Number.isFinite(params.linesRemoved)
    ? Math.max(0, Math.trunc(params.linesRemoved))
    : null;
  const nextPrompt = normalizeText(params.nextAction?.prompt).slice(0, 200);
  const nextLabel = normalizeText(params.nextAction?.label).slice(0, 60);
  return {
    v: 1,
    filesChanged,
    linesAdded: filesChanged === null ? null : linesAdded,
    linesRemoved: filesChanged === null ? null : linesRemoved,
    whatDone: deriveCompletionNotificationDoneText(params.assistantText, params.maxDoneChars),
    nextActionLabel: nextPrompt ? (nextLabel || nextPrompt) : null,
    nextActionPrompt: nextPrompt || null,
  };
}
