/**
 * Parsed Claude Unified TUI screen state — the ONE shared screen-state owner for
 * startup readiness, in-flight steer safe-window decisions, and runtime-control
 * (slash-command / mode-cycle) safe windows.
 *
 * Parsing operates on host-captured pane text (tmux `capture-pane -p` / zellij dump);
 * a defensive local normalization strips stray ANSI/control sequences. This is for
 * readiness, steering, and control verification ONLY — never for screen-derived
 * permission approval without a correlated tool occurrence. Markers are keyed to real Claude Code 2.1.170–2.1.174 probe
 * captures; newer versions add fixtures rather than mutating these in place.
 */

import { parseClaudeNativePermissionScreen } from './tuiControls/nativePermissionScreen.js';
import { parseClaudeNativeQuestionScreen, type ClaudeNativeQuestionPresentation } from './tuiControls/nativeQuestionScreen.js';
import { matchesClaudeRenderedLines } from './tuiControls/nativeScreenCapture.js';

import { hasComposerLineStyleEvidence, SGR_SEQUENCE_PREFIX } from './composerStyleEvidence.js';

export type ClaudeTuiModeMarker = 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' | 'auto';
export type ClaudeUnifiedResumeChoiceAnswer = 'resume_from_summary' | 'resume_full_session';
export type ClaudeUnifiedSafeguardPauseChoice = 'switch_model' | 'edit_prompt_and_retry';

export type ClaudeUnifiedSafeguardPauseDialogOption = Readonly<{
  choice: ClaudeUnifiedSafeguardPauseChoice;
  label: string;
  modelLabel?: string | undefined;
}>;

export type ClaudeUnifiedGenericNumberedDialog = Readonly<{
  context: readonly string[];
  options: readonly Readonly<{ choice: string; label: string }>[];
  /** Native first-run notices with a single explicit continuation, not a selection list. */
  confirmKey?: 'Enter';
  /** Stable, bounded representation of the exact visible context and options. */
  signature: string;
}>;

export type ClaudeUnifiedDialogSelectionPresentation = Readonly<{
  kind: 'indexed' | 'focused';
  options: readonly Readonly<{
    label: string;
    focused: boolean;
    shortcut?: string | undefined;
  }>[];
}>;

export type ClaudeScreenState = Readonly<{
  text: string;
  inputBoxInteractive: boolean;
  generating: boolean;
  slashPickerOpen: boolean;
  permissionEditorOpen: boolean;
  permissionPromptVisible: boolean;
  trustFolderPromptVisible: boolean;
  switchModelDialogVisible: boolean;
  modelPickerVisible: boolean;
  /** Claude usage/session-limit prompt opened by `/rate-limit-options`; provider is unavailable. */
  usageLimitDialogVisible: boolean;
  /** Provider-owned automatic continuation wait; an empty composer still accepts new prompts. */
  usageLimitWaitVisible: boolean;
  /** `Change effort level?` confirmation dialog (live probe 2.1.173, incident cmq8y3nlx L6). */
  effortChangeDialogVisible: boolean;
  /** Claude heavy-session startup interstitial asking whether to resume from summary or full history. */
  resumeChoiceDialogVisible: boolean;
  /** Recognized options on the heavy-session resume interstitial, in visible option order. */
  resumeChoiceDialogOptions: readonly ClaudeUnifiedResumeChoiceAnswer[];
  /** Fable-safeguard pause chooser: "Session paused" with switch/retry options. */
  safeguardPauseDialogVisible: boolean;
  /** Recognized options on the Fable-safeguard pause chooser, in visible option order. */
  safeguardPauseDialogOptions: readonly ClaudeUnifiedSafeguardPauseDialogOption[];
  autoModeSafetyDialogVisible: boolean;
  /**
   * A `❯`-numbered selection dialog whose heading matches NO recognized matcher (P-B fail-closed):
   * e.g. a confirmation added by a newer Claude build. Typing answers it and Escape declines it, so
   * controls/steering must fail closed (`requires_interactive_control`) instead of touching it.
   */
  unrecognizedConfirmationDialogVisible: boolean;
  /** Safe bounded capture of the currently visible numbered block, including recognized dialogs. */
  visibleNumberedDialog: ClaudeUnifiedGenericNumberedDialog | null;
  /** Current provider-rendered selection mechanics, used to derive answers at send time. */
  visibleDialogSelection: ClaudeUnifiedDialogSelectionPresentation | null;
  /** Native question correlated by the hook-owned occurrence before answering. */
  nativeQuestionPresentation: ClaudeNativeQuestionPresentation | null;
  /** Safe generic presentation, or null when the numbered prompt is incomplete/ambiguous. */
  unrecognizedConfirmationDialog: ClaudeUnifiedGenericNumberedDialog | null;
  /** Lowercased target level from the dialog body ("Switching to high means…"), when visible. */
  effortChangeDialogTarget: string | null;
  /**
   * Latest effort confirmation row on screen by position (screens keep older confirmations in
   * scrollback; the lowest row is the most recent). `kept` = the dialog was declined
   * ("Kept effort level as <x>"); `set` = an applied confirmation.
   */
  latestEffortConfirmation: Readonly<{ kind: 'set' | 'kept'; level: string }> | null;
  /** Count of visible "Kept effort level as" rows; lets callers detect a NEW decline vs stale rows. */
  keptEffortNoticeCount: number;
  queuedMessageBannerVisible: boolean;
  userDraftPresent: boolean;
  /**
   * Agents/selection panel that actually OWNS keyboard input: a `❯ ◯ …` focused cursor row, or
   * the `↑/↓ to select` header with NO interactive composer on screen. The hint header alone is
   * NOT enough: while background agents run, Claude renders a PASSIVE tasks footer
   * (`⏺ main … ↑/↓ to select · Enter to view` + unfocused `◯` rows) below a fully interactive
   * composer (remote-dev live incident cmq9x64qc — the hint-only matcher starved steering with
   * `selection_list` for the whole background-agent wait). Typing on that screen drives the
   * composer, so it must stay steerable. This also covers a clipped foreground choice that
   * still owns input but has no corresponding app dialog.
   */
  selectionListVisible: boolean;
  /**
   * Exact (trimmed) content of the BOTTOM composer line, `''` when the composer is empty and null
   * when no composer line is found. The control modules use it to (a) detect a leftover
   * slash-command draft that passes the safe-window check with the picker closed and (b) prove the
   * composer holds EXACTLY the typed command before Enter — a concatenated leftover otherwise
   * submits `/effort medium/effort medium` (incident cmq7pyqkj, U1).
  */
  composerContent: string | null;
  /** Active shell input is verification-only, never a message-ready composer. */
  shellComposerContent: string | null;
  composerCursorRelation: 'at_content_start' | 'inside_or_after_content' | null;
  modeMarker: ClaudeTuiModeMarker | null;
  completeModeMarker: ClaudeTuiModeMarker | null;
  visibleModel: string | null;
  visibleEffort: string | null;
  modelConfirmationCount: number;
  effortConfirmationCount: number;
}>;

export type ClaudeScreenParseContext = Readonly<{
  /** Zero-based terminal cursor coordinates, when supplied by the terminal host. */
  cursor?: Readonly<{ x: number; y: number }> | undefined;
}>;

const MAX_CURSOR_PROVEN_PLAIN_PLACEHOLDER_CHARS = 120;

// An item of its own: `(10s · esc to interrupt)`, or in the footer `auto mode on (shift+tab to cycle) · esc to interrupt · ← for agents`.
const ESC_TO_INTERRUPT = /(?:^|[(\u00b7])[^\S\n]*esc to interrupt[^\S\n]*(?:$|[)\u00b7])/im;
// Real spinner lines do not always carry "esc to interrupt" (remote-dev live capture 2026-06-11:
// `✽ Billowing… (10m 24s · ↓ 20.4k tokens)`). Detect the spinner-line shape: an
// animation glyph, a status word, an ellipsis, then a parenthesized status group. Completion lines
// (`✳ Crunched for 6s`) have no parenthesized group and must NOT match.
const GENERATING_SPINNER_LINE = /(?:^|\n)[^\S\n]*[\u2736\u273b\u273d\u2733\u00B7\u2217*][^\S\n]+\S+\u2026[^\S\n]*\(/u;
const QUEUED_MESSAGE_BANNER = /press up to edit queued messages/i;
const MODEL_PICKER = /^[^\S\n]*Select model[^\S\n]*\n[^\S\n]*Your pick is the default for new sessions\. For other models, use --model\.[^\S\n]*$/m;
const SWITCH_MODEL_DIALOG = /^[^\S\n]*switch model\?[^\S\n]*$/im;
// Claude renders the focused-row cursor according to terminal capabilities. Real captures include
// Unicode `❯`, narrow Unicode `›`, and ASCII `>`; treat them as one terminal presentation detail
// everywhere that parses a selection row. Dialogs must still satisfy their full semantic shape.
const SELECTION_FOCUS_GLYPH_SOURCE = '[>›❯]';
const OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE = `(?:${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]*)?`;
const RESUME_CHOICE_DIALOG_HEADING = /this session is\b[\s\S]{0,220}\b(?:tokens?|old)\b/i;
export const RESUME_CHOICE_FROM_SUMMARY_OPTION = /^resume from summary\b/iu;
export const RESUME_CHOICE_FULL_SESSION_OPTION = /^resume full session\b/iu;
const SAFEGUARD_PAUSE_DIALOG_HEAD = /\bsession paused\b/i;
const SAFEGUARD_PAUSE_DIALOG_BODY = /\bsafeguards flagged this message\b/i;
const SAFEGUARD_PAUSE_SWITCH_OPTION = /\bswitch to\s+(.+?)\s*$/i;
const SAFEGUARD_PAUSE_RETRY_OPTION = /\bedit prompt and retry(?:\s+with\s+(.+?))?\s*$/i;
// The failure heading can be cropped and paid alternatives vary. Read semantics from the
// parsed choices so neither focus nor option index changes recognition. Claude 2.1.316's
// usage-based chooser shortens the cancel choice to "Stop" alongside automatic continuation.
const USAGE_LIMIT_DIALOG_HEADING = /\bwhat do you want to do\?/i;
const USAGE_LIMIT_WAIT_OPTION = /\bwait\b[^\n]*\blimit\b[^\n]*\breset(?:s)?\b/i;
const USAGE_LIMIT_AUTOMATIC_OPTION = /^wait here, then continue automatically(?: shortly| at .+| when the limit resets)$/i;
// Live probe 2026-06-11 (Claude Code 2.1.173, tmux): `/effort <level>` on a conversation cached at a
// different effort opens "Change effort level? … ❯ 1. Yes, switch to <level>  2. No, go back".
// Escape / "No, go back" prints `Kept effort level as <current>` (incident cmq8y3nlx, L6).
const EFFORT_CHANGE_DIALOG = /^[^\S\n]*change effort level\?[^\S\n]*$/im;
// 2.1.274 startup nudge ("Use Fable 5.1 at high effort by default?"): the same effort decision,
// rendered as an unindexed chooser ("Keep xhigh" / "Switch Fable 5.1 to high effort").
const EFFORT_DEFAULT_NUDGE_DIALOG = /\buse\s+\S.*?\s+at\s+([a-z]+)\s+effort by default\?/i;
// Selection-dialog option shape shared by every observed confirmation dialog (2.1.170 Switch
// model?, 2.1.173 Change effort level?): a terminal focus glyph directly on a numbered option line.
// Used to fail closed on dialogs we do NOT recognize. Composer prompt echoes (`❯ <prompt>`) only
// match when the prompt itself starts with `<digit>.` — accepted false-positive toward safety.
const NUMBERED_SELECTION_OPTION = new RegExp(
  `(?:^|\\n)[^\\S\\n]*${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]*\\d+\\.`,
  'u',
);
const NUMBERED_DIALOG_OPTION_LINE = new RegExp(
  `^[^\\S\\n]*${OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE}(\\d+)\\.[^\\S\\n]+(.+?)[^\\S\\n]*$`,
  'u',
);
const FOCUSED_SELECTION_LINE = new RegExp(`^[^\\S\\n]*${SELECTION_FOCUS_GLYPH_SOURCE}`, 'u');
const FOCUSED_UNINDEXED_SELECTION_LINE = new RegExp(
  `^[^\\S\\n]*${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]+(?!\\d+\\.|[◯◉○●◐◑])(.+?)[^\\S\\n]*$`,
  'u',
);
// Claude Code uses "Esc to disable" for external CLAUDE.md import consent.
const SELECTION_CONFIRM_HINT = /enter to confirm[^\n]*esc to (?:cancel|disable)\b/i;
// Claude Code 2.1.336 can clip the workspace trust chooser to the focused exit row and its footer.
const CLIPPED_WORKSPACE_TRUST_EXIT_CONFIRMATION = new RegExp(
  `(?:^|\\n)[^\\S\\n]*${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]+No, exit[^\\S\\n]*\\n\\s*Enter to confirm · Esc to cancel\\s*$`,
  'iu',
);
// Claude Code 2.1.280 live capture: the automatic wait is a footer, not a numbered chooser.
const USAGE_LIMIT_WAIT_FOOTER = /(?:^|\n)[^\S\n]*continuing automatically[^\n]*\besc to cancel\b/i;
// Rewind is a sparse message selector: `(current)` can be the only visible focused row.
const REWIND_SELECTION = /(?:^|\n)[^\S\n]*rewind[^\S\n]*\n[\s\S]*\brestore the code and\/or conversation to the point before[\s\S]*(?:^|\n)[^\S\n]*[>\u203a\u276f][^\S\n]+[^\n]+[\s\S]*\benter to continue[^\n]*\besc to cancel[^\n]*\s*$/iu;
const EFFORT_CHANGE_DIALOG_TARGET = /switching to\s+([a-z]+)\s+means the full history/i;
const PERMISSION_PROMPT = /^[^\S\n]*do you want to proceed\?[^\S\n]*$/im;
// The native /permissions editor renders a tab row.
const PERMISSION_EDITOR_HEADER = /^[^\S\n]*permissions[^\S\n]+recently denied[^\S\n]+allow[^\S\n]+ask[^\S\n]+deny[^\S\n]+workspace[^\S\n]*$/im;
const TRUST_FOLDER_PROMPT = /(?:do you trust the files in this folder\?|quick safety check:\s*is this a project you created or one you trust\?)/i;
export const CLAUDE_WORKSPACE_TRUST_LABELS = {
  accept: /^yes, (?:i trust this folder|proceed)$/iu,
  reject: /^no, exit$/iu,
};
const WORK_PROMPT = /what would you like to work on\?/i;

// `[1m]`-tolerant: the echo carries whatever id was typed, suffix included.
const MODEL_CONFIRMATION = /set model to\s+(.+?)(?:\s+and saved\b|\s*$)/gim;
const MODEL_STATUS_LINE = /\bmodel:\s*([^\n]+?)\s*$/im;
// Real 2.1.170 text is "Set effort level to <x>" (including `ultracode`); older builds
// said "Set reasoning effort to <x>".
const EFFORT_CONFIRMATION = /set (?:reasoning )?effort (?:level )?to\s+([a-z]+)\b/gim;
const EFFORT_KEPT_NOTICE = /kept effort level as\s+([a-z]+)\b/gim;
const EFFORT_STATUS_LINE = /\beffort:\s*([a-z]+)\b/im;

// Match input candidates in screen order. Radio options are never drafts. Numbered
// candidates need the surrounding composer rules because they share the chooser glyph.
const COMPOSER_LINE = /^[^\S\n]*(?:[\u2502|][^\S\n]*)?((?:>|\u203a|\u276f)(?![^\S\n]*[\u25ef\u25c9\u25cb\u25cf\u25d0\u25d1])|!(?=[\s\S]*\n[^\S\n]*! for shell mode(?:\s|$)))[^\S\n]*(.*?)[^\S\n]*(?:[\u2502|][^\S\n]*)?(?:\n|$)/m;
const NUMBERED_COMPOSER_CONTENT = /^\d+\./u;
// Native horizontal rules can carry labels between runs of rule glyphs. Closing rules
// are at column zero so an indented separator in the draft remains draft text.
const HORIZONTAL_COMPOSER_RULE = /[\u2500\u2501]+(?:[^\S\n]+\S[^\n]*?[^\S\n]+[\u2500\u2501]+)?/u;
// The complete upward-overflow label distinguishes a scrolled composer from other
// labelled rules. Leave the next row's delimiter available for composer ordering.
const SCROLLED_COMPOSER = new RegExp(
  String.raw`(?:^|\n)(?=[^\n]*[\u2500\u2501][^\S\n]+\u2191[^\S\n]+[1-9]\d*[^\S\n]+more[^\S\n]+[\u2500\u2501])${HORIZONTAL_COMPOSER_RULE.source}\n(?<draft>(?:(?:[^\S\n][^\n]*)?\n)+)${HORIZONTAL_COMPOSER_RULE.source}(?=\n|$)`,
  'dgu',
);
const FOCUSED_SLASH_SUGGESTION = /^\/\S+[^\S\n]{2,}\S/u;
const SLASH_SUGGESTION_LINE = /(?:^|\n)[^\S\n]*\/[a-z][a-z0-9-]*\b/i;
// Agents/selection panel (remote-dev live capture 2026-06-12): the selector header renders
// `↑/↓ to select` and the focus cursor renders as `❯ ◯ <agent-type> <title>` rows. The cursor
// row must never read as a composer draft (false `user_draft` steer veto with a misleading
// "clear the draft" notice), and typing/Enter on a focused selector drives the SELECTOR, so it
// is a blocking overlay for controls and steering.
const SELECTION_LIST_HINT = /\u2191\/\u2193 to select/;
const SELECTION_CURSOR_ROW = new RegExp(
  `(?:^|\\n)[^\\S\\n]*${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]*[◯◉○●◐◑]`,
  'u',
);

// eslint-disable-next-line no-control-regex
const ANSI_SEQUENCE = /\u001B\[[0-9;?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)?/gu;

/** Defensive normalization: strip ANSI/control noise and normalize line endings. */
export function normalizeClaudeCapturedScreen(rawText: string): string {
  return rawText
    .replace(ANSI_SEQUENCE, '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map((line) => line.replace(/[^\S\n]+$/gu, ''))
    .join('\n');
}

function tailLines(text: string, count: number): string {
  return text.split('\n').slice(-count).join('\n');
}

function readConfirmationRows(pattern: RegExp, text: string): Readonly<{ last: RegExpExecArray | null; count: number }> {
  let last: RegExpExecArray | null = null;
  let count = 0;
  for (const match of text.matchAll(pattern)) {
    last = match as RegExpExecArray;
    count += 1;
  }
  return { last, count };
}

// Blank or vertical-only rows can be intentional paragraphs.
const COMPOSER_BORDER_LINE = new RegExp(
  String.raw`^(?:${HORIZONTAL_COMPOSER_RULE.source}|[\s\u2500\u2501\u2014\u2570\u256f\u256d\u256e\u2502|]*[\u2500\u2501\u2014\u2570\u256f\u256d\u256e][\s\u2500\u2501\u2014\u2570\u256f\u256d\u256e\u2502|]*)$`,
  'u',
);
// Status glyphs that can follow the composer when no border is rendered (fail-closed stop set).
const COMPOSER_CONTINUATION_STOP = /^[\s]*(?:[\u23f5\u2190\u23fa\u273b\u2736\u00B7]|\u26a0)/;

/**
 * Continuation lines of a soft-wrapped composer draft (remote-dev C11 live capture): a draft
 * longer than the pane width wraps onto indented lines inside the composer box. Capturing only
 * the `❯` line truncated the draft, so an own-injected leftover could never exact-match the
 * own-text registry. Continuation = indented, non-border, non-status lines between the composer
 * line and the box bottom border.
 */
type ComposerContinuation = Readonly<{ lines: string[]; closingRuleIndex: number | null }>;

function readComposerContinuation(text: string, afterIndex: number): ComposerContinuation {
  const rest = text.slice(afterIndex);
  const lines = rest.length === 0 ? [] : rest.split('\n');
  const continuation: string[] = [];
  let closingRuleIndex: number | null = null;
  let nextLineIndex = afterIndex;
  for (const rawLine of lines) {
    const lineIndex = nextLineIndex;
    nextLineIndex += rawLine.length + 1;
    // Strip box border verticals so `│   wrapped text   │` reads as an indented line.
    const line = rawLine.replace(/^[^\S\n]*[\u2502|]/, '').replace(/[\u2502|][^\S\n]*$/, '');
    if (COMPOSER_BORDER_LINE.test(line)) {
      closingRuleIndex = lineIndex;
      break;
    }
    if (COMPOSER_CONTINUATION_STOP.test(line)) break;
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      continuation.push('');
      continue;
    }
    if (!/^[^\S\n]/.test(line)) break;
    continuation.push(trimmed);
  }
  while (continuation.at(-1) === '') continuation.pop();
  return { lines: continuation, closingRuleIndex };
}

function hasComposerLeadingBorder(text: string, match: RegExpExecArray): boolean {
  if (match.index === 0) return false;
  const previousLineEnd = match.index - 1;
  const previousLineStart = text.lastIndexOf('\n', previousLineEnd - 1) + 1;
  const previousLine = text.slice(previousLineStart, previousLineEnd);
  return COMPOSER_BORDER_LINE.test(previousLine.trimStart());
}

type ComposerMatch = Readonly<{ line: RegExpExecArray; framedContinuation: ComposerContinuation | null }>;

type ComposerDraftRange = readonly [start: number, end: number];

function readComposerFrames(text: string): {
  latest: ComposerMatch | null;
  draftRanges: ComposerDraftRange[];
  focusedSlashSuggestion: boolean;
} {
  let latest: ComposerMatch | null = null;
  let focusedSlashSuggestion = false;
  const draftRanges: ComposerDraftRange[] = [];
  for (const line of text.matchAll(new RegExp(COMPOSER_LINE.source, 'gm'))) {
    // A verified composer frame owns its indented rows, even if a draft quotes a prompt or option.
    if ((latest?.framedContinuation?.closingRuleIndex ?? 0) > line.index) continue;

    const isMessageComposer = line[1] !== '!';
    const framedContinuation = isMessageComposer && hasComposerLeadingBorder(text, line)
      ? readComposerContinuation(text, line.index + line[0].length)
      : null;
    const closingRuleIndex = framedContinuation?.closingRuleIndex;
    // Claude puts the highlighted slash suggestion below the actual composer, using the same prompt glyph.
    if (closingRuleIndex == null
      && latest?.framedContinuation?.closingRuleIndex != null
      && latest.line[2]?.startsWith('/')
      && FOCUSED_SLASH_SUGGESTION.test(line[2] ?? '')) {
      focusedSlashSuggestion = true;
      continue;
    }
    const isNumberedDraft = isMessageComposer && NUMBERED_COMPOSER_CONTENT.test(line[2] ?? '');
    if (closingRuleIndex != null && (isNumberedDraft || framedContinuation?.lines.length)) {
      draftRanges.push([line.index, closingRuleIndex]);
    }
    if (isNumberedDraft && (closingRuleIndex == null || NUMBERED_SELECTION_OPTION.test(text.slice(closingRuleIndex)))) {
      continue;
    }
    latest = { line, framedContinuation };
    focusedSlashSuggestion = false;
  }
  return { latest, draftRanges, focusedSlashSuggestion };
}

function blankDraftRows(text: string, ranges: ComposerDraftRange[]): string {
  let selectionText = '';
  let previousEnd = 0;
  for (const [start, end] of ranges.sort(([left], [right]) => left - right)) {
    if (end <= previousEnd) continue;
    selectionText += text.slice(previousEnd, start);
    selectionText += text.slice(Math.max(previousEnd, start), end).replace(/[^\n]+/g, '');
    previousEnd = end;
  }
  return selectionText + text.slice(previousEnd);
}

/**
 * Walk one RAW (ANSI-bearing) screen line and return its visible characters annotated with the
 * SGR dim (faint, code 2) state active at each character. Codes 0/empty and 22 clear dim.
 */
function readStyledLineRuns(rawLine: string): ReadonlyArray<Readonly<{ char: string; dim: boolean; inverse: boolean }>> {
  const runs: Array<Readonly<{ char: string; dim: boolean; inverse: boolean }>> = [];
  let dim = false;
  let inverse = false;
  let index = 0;
  while (index < rawLine.length) {
    if (rawLine.startsWith(SGR_SEQUENCE_PREFIX, index)) {
      const end = rawLine.indexOf('m', index + 2);
      const body = end === -1 ? null : rawLine.slice(index + 2, end);
      if (body !== null && /^[0-9;]*$/.test(body)) {
        const codes = (body.length === 0 ? '0' : body).split(';');
        for (let codeIndex = 0; codeIndex < codes.length; codeIndex += 1) {
          const code = codes[codeIndex];
          // Extended colors encode their mode as the next parameter (`38;2;r;g;b` / `38;5;n`).
          // The RGB mode `2` must not be mistaken for the standalone SGR faint attribute.
          if (code === '38' || code === '48' || code === '58') {
            const colorMode = codes[codeIndex + 1];
            if (colorMode === '2') codeIndex += 4;
            else if (colorMode === '5') codeIndex += 2;
            continue;
          }
          if (code === '' || code === '0') {
            dim = false;
            inverse = false;
          } else if (code === '2') dim = true;
          else if (code === '7') inverse = true;
          else if (code === '22') dim = false;
          else if (code === '27') inverse = false;
        }
        index = end + 1;
        continue;
      }
    }
    if (rawLine.charCodeAt(index) === 0x1b) {
      // Non-SGR escape: skip the introducer; the shared stripper semantics are close enough for
      // a per-line dim walk (stray sequence bytes read as non-dim visible chars, fail-closed).
      index += 1;
      continue;
    }
    runs.push({ char: rawLine[index], dim, inverse });
    index += 1;
  }
  return runs;
}

/**
 * Claude Code renders empty-composer placeholder/suggestion text DIM (SGR 2) — remote-dev live
 * capture, 2.1.174 zellij `dump-screen --ansi`: `❯ \x1b[2m\x1b[23mcheck the output`. The
 * contextual-suggestion family has arbitrary wording (no `Try "<hint>"` quoting), so styling plus
 * the terminal cursor position are the honest discriminators from a real typed draft (which
 * renders at normal intensity). Fail-closed when neither source proves an empty composer.
 */
function composerContentIsDimPlaceholder(
  rawText: string,
  content: string,
  cursorRelation: ClaudeScreenState['composerCursorRelation'],
): boolean {
  if (content.length === 0) return false;
  if (!rawText.includes(SGR_SEQUENCE_PREFIX)) return false;
  const rawLines = rawText.replace(/\r\n?/gu, '\n').split('\n');
  for (let lineIndex = rawLines.length - 1; lineIndex >= 0; lineIndex -= 1) {
    const rawLine = rawLines[lineIndex];
    const stripped = rawLine.replace(ANSI_SEQUENCE, '');
    if (!stripped.includes(content)) continue;
    // Only composer-shaped lines qualify; transcript echoes are handled identically (bottom-most
    // matching line wins, mirroring lastMatch over the normalized text).
    if (!/[>\u203a\u276f]/.test(stripped)) continue;
    const runs = readStyledLineRuns(rawLine);
    const visible = runs.map((run) => run.char).join('');
    const start = visible.lastIndexOf(content);
    if (start === -1) return false;
    let checkedVisibleContent = false;
    let sawDimContent = false;
    for (let i = start; i < start + content.length; i += 1) {
      if (/[^\S\n]/u.test(runs[i]?.char ?? '')) continue;
      checkedVisibleContent = true;
      if (runs[i]?.dim === true) {
        sawDimContent = true;
        continue;
      }
      // tmux renders the placeholder character under the real cursor as inverse video. Permit
      // only that first cell when the host cursor independently proves the input starts there.
      if (i === start && cursorRelation === 'at_content_start' && runs[i]?.inverse === true) continue;
      return false;
    }
    return checkedVisibleContent && sawDimContent;
  }
  return false;
}

function lineIndexAt(text: string, index: number): number {
  let line = 0;
  for (let position = 0; position < index && position < text.length; position += 1) {
    if (text[position] === '\n') line += 1;
  }
  return line;
}

function readComposerContentStartColumn(line: string): number | null {
  const promptIndex = line.search(/[>\u203a\u276f]/u);
  if (promptIndex === -1) return null;
  const rest = line.slice(promptIndex + 1);
  const firstContentOffset = rest.search(/[^\s\u00a0\u2502|]/u);
  return firstContentOffset === -1 ? promptIndex + 1 : promptIndex + 1 + firstContentOffset;
}

export function isPlainComposerCaptureAmbiguous(params: Readonly<{
  rawText: string;
  screen: Pick<ClaudeScreenState, 'composerContent' | 'composerCursorRelation'>;
}>): boolean {
  const content = params.screen.composerContent ?? '';
  return (
    content.length > 0
    && content.length <= MAX_CURSOR_PROVEN_PLAIN_PLACEHOLDER_CHARS
    && !content.includes('\n')
    && !hasComposerLineStyleEvidence(params.rawText, content)
    && params.screen.composerCursorRelation !== 'inside_or_after_content'
  );
}

function readCursorComposerRelation(params: Readonly<{
  text: string;
  match: RegExpExecArray;
  content: string;
  context?: ClaudeScreenParseContext | undefined;
}>): ClaudeScreenState['composerCursorRelation'] {
  const cursor = params.context?.cursor;
  if (cursor === undefined) return null;
  const promptOffset = params.match[0].search(/[>\u203a\u276f]/u);
  if (promptOffset === -1) return null;
  const promptIndex = params.match.index + promptOffset;
  const lineIndex = lineIndexAt(params.text, promptIndex);
  if (cursor.y !== lineIndex) return null;
  const lineStart = params.text.lastIndexOf('\n', promptIndex - 1) + 1;
  const lineEnd = params.text.indexOf('\n', promptIndex);
  const line = params.text.slice(lineStart, lineEnd === -1 ? params.text.length : lineEnd);
  const contentStartColumn = readComposerContentStartColumn(line);
  if (contentStartColumn === null) return null;
  if (params.content.length === 0) return 'at_content_start';
  return cursor.x <= contentStartColumn ? 'at_content_start' : 'inside_or_after_content';
}

function cursorProvesPlainPlaceholder(params: Readonly<{
  rawText: string;
  content: string;
  continuation: readonly string[];
  cursorRelation: ClaudeScreenState['composerCursorRelation'];
}>): boolean {
  return (
    params.cursorRelation === 'at_content_start'
    && !hasComposerLineStyleEvidence(params.rawText, params.content)
    && params.continuation.length === 0
    && params.content.length > 0
    && params.content.length <= MAX_CURSOR_PROVEN_PLAIN_PLACEHOLDER_CHARS
  );
}

function readComposerState(
  text: string,
  rawText: string,
  composer: ComposerMatch | null,
  context?: ClaudeScreenParseContext | undefined,
): Readonly<{ content: string | null; shellContent: string | null; cursorRelation: ClaudeScreenState['composerCursorRelation'] }> {
  // Executed prompts echo as `❯ <prompt>` transcript rows (live capture 2026-06-11); the REAL
  // composer is the LAST composer-shaped line on screen (the input box renders at the bottom).
  if (!composer) return { content: null, shellContent: null, cursorRelation: null };
  const { line: match, framedContinuation } = composer;
  const content = (match[2] ?? '').trim();
  const { lines: continuation } = framedContinuation ?? readComposerContinuation(text, match.index + match[0].length);
  if (match[1] === '!') {
    return {
      content: null,
      shellContent: continuation.length === 0 ? content : [content, ...continuation].join('\n'),
      cursorRelation: null,
    };
  }
  const cursorRelation = readCursorComposerRelation({ text, match, content, context });
  if (content.length === 0 && framedContinuation?.closingRuleIndex == null) {
    return { content, shellContent: null, cursorRelation };
  }
  if (continuation.length === 0 && composerContentIsDimPlaceholder(rawText, content, cursorRelation)) {
    return { content: '', shellContent: null, cursorRelation };
  }
  if (cursorProvesPlainPlaceholder({ rawText, content, continuation, cursorRelation })) {
    return { content: '', shellContent: null, cursorRelation };
  }
  return {
    content: continuation.length === 0 ? content : [content, ...continuation].join('\n'),
    shellContent: null,
    cursorRelation,
  };
}

function readScrolledComposerState(
  text: string,
  match: RegExpExecArray,
  context?: ClaudeScreenParseContext | undefined,
): ReturnType<typeof readComposerState> {
  const rows = (match.groups?.draft ?? '').split('\n');
  const content = rows.map((line) => line.trim()).join('\n').trim();
  const headerLine = lineIndexAt(text, match.index + (match[0].startsWith('\n') ? 1 : 0));
  const footerLine = headerLine + rows.length;
  const cursor = context?.cursor;
  const shellMode = /(?:^|\n)[^\S\n]*! for shell mode(?:\s|$)/.test(text.slice(match.index + match[0].length));
  return {
    content: shellMode ? null : content,
    shellContent: shellMode ? content : null,
    cursorRelation: !shellMode && cursor && cursor.y > headerLine && cursor.y < footerLine
      ? 'inside_or_after_content'
      : null,
  };
}

function resolveModeMarker(line: string, allowClipped = false): ClaudeTuiModeMarker | null {
  if (/^\u23f5\u23f5\s+accept edits on\b/i.test(line) || (allowClipped && /^\u23f5\u23f5\s+accept edits\b/i.test(line))) return 'acceptEdits';
  if (/^\u23f8\s+plan mode on\b/i.test(line) || (allowClipped && /^\u23f8\s+plan\b/i.test(line))) return 'plan';
  if (/^\u23f5\u23f5\s+bypass permissions on\b/i.test(line) || (allowClipped && /^\u23f5\u23f5\s+bypass permissions\b/i.test(line))) return 'bypassPermissions';
  if (/^\u23f5\u23f5\s+auto mode on\b/i.test(line) || (allowClipped && /^\u23f5\u23f5\s+auto\b/i.test(line))) return 'auto';
  if (/^(?:\u23f8\s+manual mode on\b|\? for shortcuts\b)/i.test(line) || (allowClipped && /^\u23f8\s+manual\b/i.test(line))) return 'default';
  return null;
}

function resolveVisibleModel(text: string, confirmation: RegExpExecArray | null): string | null {
  if (confirmation?.[1]) return confirmation[1].trim();
  const status = MODEL_STATUS_LINE.exec(text);
  return status?.[1] ? status[1].trim() : null;
}

type EffortConfirmationSignal = Readonly<{ kind: 'set' | 'kept'; level: string; index: number }>;

/**
 * The screen keeps OLDER effort confirmations in scrollback (live capture 2026-06-11), so the
 * authoritative signal is the one lowest on screen: the match with the largest index wins.
 */
function resolveLatestEffortConfirmation(
  set: RegExpExecArray | null,
  kept: RegExpExecArray | null,
): EffortConfirmationSignal | null {
  const setSignal: EffortConfirmationSignal | null = set?.[1]
    ? { kind: 'set', level: set[1].trim().toLowerCase(), index: set.index }
    : null;
  const keptSignal: EffortConfirmationSignal | null = kept?.[1]
    ? { kind: 'kept', level: kept[1].trim().toLowerCase(), index: kept.index }
    : null;
  if (setSignal && keptSignal) return keptSignal.index > setSignal.index ? keptSignal : setSignal;
  return setSignal ?? keptSignal;
}

function resolveVisibleEffort(text: string, confirmation: RegExpExecArray | null): string | null {
  if (confirmation?.[1]) return confirmation[1].trim().toLowerCase();
  const status = EFFORT_STATUS_LINE.exec(text);
  return status?.[1] ? status[1].trim().toLowerCase() : null;
}

function resolveResumeChoiceDialogOptions(
  heading: string,
  options: ClaudeUnifiedDialogSelectionPresentation['options'],
): readonly ClaudeUnifiedResumeChoiceAnswer[] {
  if (!RESUME_CHOICE_DIALOG_HEADING.test(heading)) return [];
  if (!options.some(({ label }) => RESUME_CHOICE_FROM_SUMMARY_OPTION.test(label))
    || !options.some(({ label }) => RESUME_CHOICE_FULL_SESSION_OPTION.test(label))) return [];
  return ['resume_from_summary', 'resume_full_session'];
}

function resolveSafeguardPauseDialogOptions(
  heading: string,
  options: ClaudeUnifiedDialogSelectionPresentation['options'],
): readonly ClaudeUnifiedSafeguardPauseDialogOption[] {
  if (!SAFEGUARD_PAUSE_DIALOG_HEAD.test(heading) || !SAFEGUARD_PAUSE_DIALOG_BODY.test(heading)) return [];
  const switchLabel = options.find(({ label }) => SAFEGUARD_PAUSE_SWITCH_OPTION.test(label))?.label;
  const retryLabel = options.find(({ label }) => SAFEGUARD_PAUSE_RETRY_OPTION.test(label))?.label;
  const switchModel = switchLabel ? SAFEGUARD_PAUSE_SWITCH_OPTION.exec(switchLabel)?.[1]?.trim() : null;
  const retryModel = retryLabel ? SAFEGUARD_PAUSE_RETRY_OPTION.exec(retryLabel)?.[1]?.trim() : null;
  if (!switchLabel || !retryLabel || !switchModel || !SAFEGUARD_PAUSE_RETRY_OPTION.test(retryLabel)) return [];
  return [
    { choice: 'switch_model', label: switchLabel, modelLabel: switchModel },
    ...(retryModel
      ? [{ choice: 'edit_prompt_and_retry' as const, label: retryLabel, modelLabel: retryModel }]
      : [{ choice: 'edit_prompt_and_retry' as const, label: retryLabel }]),
  ];
}

function isWorkspaceTrustSelection(options: readonly Readonly<{ label: string }>[]): boolean {
  return options.length === 2
    && options.some(({ label }) => CLAUDE_WORKSPACE_TRUST_LABELS.accept.test(label))
    && options.some(({ label }) => CLAUDE_WORKSPACE_TRUST_LABELS.reject.test(label));
}

type SelectionBlock = Readonly<{
  end: number;
  focusedIndex: number | null;
  heading: readonly string[];
  hasValidOptions: boolean;
  presentation: ClaudeUnifiedDialogSelectionPresentation;
}>;

export const CLAUDE_SWITCH_MODEL_LABELS = {
  confirm: /^yes\b.*\bswitch\b/iu,
  cancel: /^(?:no|keep|cancel)\b/iu,
} as const;

const LEGACY_MODEL_CACHE_STATUS = 'Reading cached conversation to re-evaluate context window…';

type NumberedOptionRow = {
  index: number;
  end: number;
  number: number;
  label: string;
  focused: boolean;
  labelColumn: number;
};

function readNumberedSelectionBlocks(lines: readonly string[]): SelectionBlock[] {
  const blocks: NumberedOptionRow[][] = [];
  let current: NumberedOptionRow[] = [];
  for (const [index, line] of lines.entries()) {
    const match = NUMBERED_DIALOG_OPTION_LINE.exec(line);
    if (!match?.[1] || !match[2]) {
      const previous = current.at(-1);
      const column = line.search(/\S/u);
      if (previous && column >= previous.labelColumn && !isSelectionBoundary(line) && !FOCUSED_SELECTION_LINE.test(line)) {
        previous.label += ` ${line.trim()}`;
        previous.end = index;
        continue;
      }
      if (current.length > 0) blocks.push(current);
      current = [];
      continue;
    }
    current.push({
      index,
      end: index,
      number: Number(match[1]),
      label: match[2].trim(),
      focused: FOCUSED_SELECTION_LINE.test(line),
      labelColumn: line.trimEnd().length - match[2].length,
    });
  }
  if (current.length > 0) blocks.push(current);

  const candidates: SelectionBlock[] = [];
  for (const block of blocks) {
    const focused = block.filter((option) => option.focused);
    const start = block[0]!.index;
    const end = block.at(-1)!.end;
    const heading = readMenuHeading(lines, start);
    // The recorded 2.1.170 switch used an unfocused indexed menu between the cache status
    // and a bare prompt glyph. Retain that known layout without promoting other unfocused lists.
    const followingRows = lines.slice(end + 1);
    const legacyPrompt = focused.length === 0
      && SWITCH_MODEL_DIALOG.test(heading.at(-1) ?? '')
      && followingRows.filter((line) => line.trim()).join('\n').trim() === '>'
      && heading.slice(0, -1).some((line, index) => LEGACY_MODEL_CACHE_STATUS.startsWith(line)
        && matchesClaudeRenderedLines(heading.slice(index, -1), LEGACY_MODEL_CACHE_STATUS));
    // Older Claude can show a clipped permission or trust menu without a focus glyph.
    // The title and choices establish ownership but do not expose an answer.
    const focuslessPrompt = focused.length === 0
      && (PERMISSION_PROMPT.test(heading.at(-1) ?? '') || TRUST_FOLDER_PROMPT.test(heading.join('\n')))
      && block[0]!.number === 1
      && /^yes\b/iu.test(block[0]!.label)
      && (block.length === 1 || /^no\b/iu.test(block.at(-1)!.label));
    if (focused.length === 0 && !legacyPrompt && !focuslessPrompt) continue;
    candidates.push({
      end: legacyPrompt ? end + 1 + followingRows.findIndex((line) => line.trim() === '>') : end,
      heading,
      focusedIndex: focused.length === 1 ? focused[0]!.index : null,
      hasValidOptions: !focuslessPrompt && focused.length <= 1 && block.length <= 9
        && block.every((option, index) => option.number === index + 1) && hasValidSelectionLabels(block)
        && (!legacyPrompt || (block.length === 2
          && CLAUDE_SWITCH_MODEL_LABELS.confirm.test(block[0]!.label)
          && CLAUDE_SWITCH_MODEL_LABELS.cancel.test(block[1]!.label))),
      presentation: {
        kind: 'indexed',
        options: block.map(({ label, number, focused }) => ({ label, shortcut: String(number), focused })),
      },
    });
  }
  return candidates;
}

function hasValidSelectionLabels(options: readonly Readonly<{ label: string }>[]): boolean {
  return options.every(({ label }) => label.length > 0)
    && new Set(options.map(({ label }) => label.toLocaleLowerCase())).size === options.length;
}

const UPPER_BLOCK_RULE = /^\s*\u2594+\s*$/u;

/**
 * Rows that can title the menu starting at `menuStart`. Claude draws a dialog under a rule, so rows above
 * the nearest rule or earlier menu are transcript, which can quote another dialog's title.
 */
function readMenuHeading(lines: readonly string[], menuStart: number): string[] {
  let headingStart = menuStart;
  while (headingStart > 0) {
    const line = lines[headingStart - 1]!;
    if (isSelectionBoundary(line) || FOCUSED_UNINDEXED_SELECTION_LINE.test(line)) break;
    headingStart -= 1;
  }
  return lines.slice(headingStart, menuStart).map((line) => line.trim()).filter(Boolean);
}

function isSelectionBoundary(line: string): boolean {
  return COMPOSER_BORDER_LINE.test(line) || UPPER_BLOCK_RULE.test(line)
    || NUMBERED_DIALOG_OPTION_LINE.test(line) || SELECTION_CONFIRM_HINT.test(line);
}

function readFocusedSelectionBlocks(lines: readonly string[]): SelectionBlock[] {
  const candidates: SelectionBlock[] = [];
  for (const [focusedIndex, line] of lines.entries()) {
    const label = FOCUSED_UNINDEXED_SELECTION_LINE.exec(line)?.[1];
    if (!label || NUMBERED_DIALOG_OPTION_LINE.test(line)) continue;
    const glyphColumn = line.search(new RegExp(SELECTION_FOCUS_GLYPH_SOURCE, 'u'));
    const isSiblingOption = (row: string) => row.search(/\S/u) > glyphColumn && !isSelectionBoundary(row);
    let start = focusedIndex;
    let end = focusedIndex;
    while (start > 0 && isSiblingOption(lines[start - 1]!)) start -= 1;
    while (end + 1 < lines.length && isSiblingOption(lines[end + 1]!)) end += 1;
    const block = lines.slice(start, end + 1);
    if (block.some((row, index) => start + index !== focusedIndex && FOCUSED_UNINDEXED_SELECTION_LINE.test(row))) continue;
    const options = block.map((row, index) => {
      const focused = start + index === focusedIndex;
      return { label: (focused ? label : row).trim(), focused };
    });
    const below = lines.slice(end + 1);
    // Claude 2.1.274's effort nudge has no footer. Its indented options hide the composer.
    // A clipped trust chooser can also lose its footer, with focus at any column.
    const newerPrompt = below.some((row) => FOCUSED_SELECTION_LINE.test(row) || COMPOSER_LINE.test(row));
    const heading = readMenuHeading(lines, start);
    const clippedTrust = options.length === 1
      && Object.values(CLAUDE_WORKSPACE_TRUST_LABELS).some((matcher) => matcher.test(options[0]!.label))
      && TRUST_FOLDER_PROMPT.test(heading.join('\n'));
    const footerless = !newerPrompt && (
      clippedTrust || isWorkspaceTrustSelection(options) || (glyphColumn > 0 && !block.some((row) => /[\u2502|]/u.test(row)))
    );
    if (!SELECTION_CONFIRM_HINT.test(below.find((row) => row.trim()) ?? '') && !footerless) continue;
    candidates.push({
      end, focusedIndex,
      heading,
      hasValidOptions: block.length >= 2 && block.length <= 9 && hasValidSelectionLabels(options),
      presentation: { kind: 'focused', options },
    });
  }
  return candidates;
}

function describeSelectionBlock(block: SelectionBlock): ClaudeUnifiedGenericNumberedDialog | null {
  const context = block.heading.slice(-3);
  const indexed = block.presentation.kind === 'indexed';
  if ((context.length === 0 && (!indexed || !isWorkspaceTrustSelection(block.presentation.options)))
    || context.some((line) => line.length > 160)
    || block.presentation.options.some(({ label }) => label.length > 120)) return null;
  const options = block.presentation.options.map(({ label, shortcut }, index) => ({
    choice: shortcut ?? `option_${index + 1}`,
    label,
  }));
  const signature = JSON.stringify({
    context,
    options: indexed ? options.map(({ choice, label }) => ({ number: Number(choice), label })) : options,
  });
  return signature.length <= 1_024 ? { context, options, signature } : null;
}

function resolveSecurityNotesContinuation(text: string): ClaudeUnifiedGenericNumberedDialog | null {
  // Claude Code 2.1.296 first-run capture: no chooser/composer, only this native notice.
  // Match the active page's terminal continuation so historical notes above a composer cannot
  // acquire an Enter recipe. The existing dialog owner still waits for a user's decision.
  const heading = /(?:^|\n)[^\S\n]*Security notes:[^\S\n]*\n/iu.exec(text);
  const continuation = /(?:^|\n)[^\S\n]*Press Enter to continue(?:\u2026|\.{3})?[^\S\n]*(?:\n[^\S\n]*)*$/iu.exec(text);
  if (!heading || !continuation || continuation.index <= heading.index) return null;
  const context = text.slice(heading.index, continuation.index).split('\n')
    .map(line => line.trim()).filter(Boolean);
  const options = [{ choice: 'continue', label: 'Continue' }];
  return { context, options, confirmKey: 'Enter', signature: JSON.stringify({ context, options, confirmKey: 'Enter' }) };
}

export function parseClaudeScreenState(rawText: string, context?: ClaudeScreenParseContext): ClaudeScreenState {
  const text = normalizeClaudeCapturedScreen(rawText);
  const visibleTail = tailLines(text, 30);
  const securityNotesContinuation = resolveSecurityNotesContinuation(visibleTail);
  const { latest: composer, draftRanges, focusedSlashSuggestion } = readComposerFrames(text);
  const lastComposerMatch = composer?.line ?? null;
  let scrolledMatch: RegExpExecArray | null = null;
  for (const match of text.matchAll(SCROLLED_COMPOSER)) {
    scrolledMatch = match;
    const draftRange = match.indices?.groups?.draft;
    if (draftRange) draftRanges.push(draftRange);
  }
  const activeScrolledMatch = scrolledMatch
    && (!lastComposerMatch || lastComposerMatch.index < scrolledMatch.index + scrolledMatch[0].length)
    ? scrolledMatch
    : null;
  // Keep earlier draft rows out of chooser parsing too, while preserving screen line positions.
  const selectionText = blankDraftRows(text, draftRanges);
  const selectionLines = selectionText.split('\n').slice(-30);
  const selectionTail = selectionLines.join('\n');
  const selectionTailStart = lineIndexAt(selectionText, selectionText.length) + 1 - selectionLines.length;
  const cursorLine = context?.cursor ? context.cursor.y - selectionTailStart : null;
  const rewindSelectionVisible = REWIND_SELECTION.test(visibleTail);
  const parsedComposer = activeScrolledMatch
    ? readScrolledComposerState(text, activeScrolledMatch, context)
    : readComposerState(text, rawText, composer, context);
  const composerStart = activeScrolledMatch?.index ?? lastComposerMatch?.index ?? null;
  const composerEnd = activeScrolledMatch
    ? activeScrolledMatch.index + activeScrolledMatch[0].length
    : composer?.framedContinuation?.closingRuleIndex ?? null;
  const composerStartLine = composerStart === null ? null : lineIndexAt(text, composerStart) - selectionTailStart;
  const composerEndLine = composerEnd === null ? null : lineIndexAt(text, composerEnd) - selectionTailStart;
  const composerOwnsInput = parsedComposer.cursorRelation !== null
    || (composerStartLine !== null && composerEndLine !== null
      && (cursorLine === null || (cursorLine > composerStartLine && cursorLine < composerEndLine)));
  const ambiguousComposerEndLine = cursorLine === null && isPlainComposerCaptureAmbiguous({
    rawText,
    screen: { composerContent: parsedComposer.content, composerCursorRelation: parsedComposer.cursorRelation },
  }) ? composerEndLine : null;
  // The cursor or complete frame can prove a composer. A bare prompt glyph can also be a focused
  // option, so only a verified frame excludes a block on that same row.
  const selectionStart = composerOwnsInput && ambiguousComposerEndLine === null ? (composerEndLine ?? composerStartLine) : null;
  const choices = rewindSelectionVisible ? [] : [
    ...readNumberedSelectionBlocks(selectionLines),
    ...readFocusedSelectionBlocks(selectionLines),
  ].filter((block) => (selectionStart === null || block.end >= selectionStart)
    && !(focusedSlashSuggestion && block.presentation.options.some(({ label, focused }) => (
      focused && FOCUSED_SLASH_SUGGESTION.test(label)
    ))));
  const isUsageLimit = (block: SelectionBlock) => USAGE_LIMIT_DIALOG_HEADING.test(block.heading.join('\n'))
    && (
      block.presentation.options.some((option) => USAGE_LIMIT_WAIT_OPTION.test(option.label))
      || (
        block.presentation.options.some((option) => /^stop$/i.test(option.label))
        && block.presentation.options.some((option) => USAGE_LIMIT_AUTOMATIC_OPTION.test(option.label))
      )
    );
  // Choose the owner before checking whether its options can be offered. A clipped foreground
  // chooser still owns input, and several candidates without cursor evidence are ambiguous.
  const selectionCandidate = (cursorLine === null ? undefined : choices.find((block) => block.focusedIndex === cursorLine))
    ?? (choices.length === 1 ? choices[0] : undefined);
  // An unstyled, populated frame without a cursor can also leave the foreground uncertain.
  const selection = selectionCandidate
    && (ambiguousComposerEndLine === null || selectionCandidate.end >= ambiguousComposerEndLine)
    ? selectionCandidate
    : undefined;
  const selectionHeading = selection?.heading.join('\n') ?? '';
  const selectionHasEnoughOptions = selection !== undefined && (
    selection.presentation.kind === 'focused' || selection.presentation.options.length >= 2 || isUsageLimit(selection)
    || SWITCH_MODEL_DIALOG.test(selectionHeading) || PERMISSION_PROMPT.test(selectionHeading)
  );
  const answerableSelection = selection?.hasValidOptions && selectionHasEnoughOptions ? selection : undefined;
  const visibleDialogSelection = answerableSelection?.presentation ?? null;
  const selectionDialog = answerableSelection ? describeSelectionBlock(answerableSelection) : null;
  const visibleNumberedDialog = visibleDialogSelection?.kind === 'indexed' ? selectionDialog : null;
  const clippedWorkspaceTrustExit = CLIPPED_WORKSPACE_TRUST_EXIT_CONFIRMATION.test(selectionTail);
  // A notice above the current composer belongs to transcript history, not the active footer.
  const currentFooter = activeScrolledMatch
    ? text.slice(activeScrolledMatch.index + activeScrolledMatch[0].length)
    : lastComposerMatch
    ? text.slice(lastComposerMatch.index + lastComposerMatch[0].length)
    : visibleTail;
  const usageLimitWaitVisible = USAGE_LIMIT_WAIT_FOOTER.test(currentFooter);

  const titleText = answerableSelection?.heading.join('\n') ?? '';
  const options = visibleDialogSelection?.options ?? [];
  const usageLimitDialogVisible = answerableSelection !== undefined && isUsageLimit(answerableSelection);
  const resumeChoiceDialogOptions = resolveResumeChoiceDialogOptions(titleText, options);
  const resumeChoiceDialogVisible = resumeChoiceDialogOptions.length > 0;
  const safeguardPauseDialogOptions = resolveSafeguardPauseDialogOptions(titleText, options);
  const safeguardPauseDialogVisible = safeguardPauseDialogOptions.length > 0;
  const switchModelDialogVisible = SWITCH_MODEL_DIALOG.test(titleText);
  const effortChangeDialogVisible = EFFORT_CHANGE_DIALOG.test(titleText) || EFFORT_DEFAULT_NUDGE_DIALOG.test(titleText);
  const effortChangeDialogTarget = effortChangeDialogVisible
    ? ((EFFORT_CHANGE_DIALOG_TARGET.exec(titleText)?.[1] ?? EFFORT_DEFAULT_NUDGE_DIALOG.exec(titleText)?.[1])?.toLowerCase() ?? null)
    : null;
  const trustHeading = selection?.heading ?? (
    !composerOwnsInput && choices.length === 0 && !rewindSelectionVisible
      ? readMenuHeading(selectionLines, selectionLines.length)
      : []
  );
  const trustFolderPromptVisible = !clippedWorkspaceTrustExit
    && (TRUST_FOLDER_PROMPT.test(trustHeading.join('\n')) || isWorkspaceTrustSelection(visibleDialogSelection?.options ?? []));
  const permissionPromptVisible = !trustFolderPromptVisible
    && (PERMISSION_PROMPT.test(selection?.heading.at(-1) ?? '') || parseClaudeNativePermissionScreen(text) !== null);
  const permissionEditorOpen = PERMISSION_EDITOR_HEADER.test(selectionTail);
  const queuedMessageBannerVisible = QUEUED_MESSAGE_BANNER.test(text);
  const generating = ESC_TO_INTERRUPT.test(currentFooter) || GENERATING_SPINNER_LINE.test(selectionText) || queuedMessageBannerVisible;

  const composerState = rewindSelectionVisible || selection?.presentation.kind === 'focused'
    ? { content: null, shellContent: null, cursorRelation: null }
    : parsedComposer;
  const composerContent = composerState.content;
  const hasComposer = composerContent !== null;
  const activeComposerOwnsInput = selectionStart !== null && selection === undefined;
  const modelPickerVisible = !activeComposerOwnsInput && MODEL_PICKER.test(selectionTail);
  const composerHasSlash = hasComposer && composerContent.startsWith('/');
  const slashPickerOpen = composerHasSlash
    && (SLASH_SUGGESTION_LINE.test(text) || focusedSlashSuggestion);
  const userDraftPresent = hasComposer
    && composerContent.length > 0
    && !composerHasSlash;

  const nativeQuestionPresentation = parseClaudeNativeQuestionScreen(text);
  const autoModeSafetyDialogVisible = /^\s*Auto mode can't check actions in this session\s*$/imu.test(selectionText)
    && /enter to stay in auto mode \u00b7 shift\+tab to leave for accept edits mode and stop \u00b7 esc to cancel/iu.test(selectionTail);
  // A lone unindexed row without a heading can prevent a stale answer, but cannot
  // establish a new app attention request on its own.
  const hasSelectionEvidence = choices.some((block) => (
    block.presentation.kind === 'indexed' || block.hasValidOptions || block.heading.length > 0
  ));
  const unrecognizedConfirmationDialogVisible = autoModeSafetyDialogVisible || clippedWorkspaceTrustExit || securityNotesContinuation !== null || (
    (hasSelectionEvidence || NUMBERED_SELECTION_OPTION.test(
      selectionStart === null ? selectionText : selectionLines.slice(Math.max(0, selectionStart)).join('\n'),
    ))
    && !rewindSelectionVisible
    && !switchModelDialogVisible
    && !usageLimitDialogVisible
    && !resumeChoiceDialogVisible
    && !safeguardPauseDialogVisible
    && !effortChangeDialogVisible
    && !trustFolderPromptVisible
    && !permissionPromptVisible
    && !permissionEditorOpen
    && nativeQuestionPresentation === null);
  const unrecognizedConfirmationDialog = unrecognizedConfirmationDialogVisible && !clippedWorkspaceTrustExit && !autoModeSafetyDialogVisible
    ? securityNotesContinuation ?? selectionDialog
    : null;

  const anyDialog =
    nativeQuestionPresentation !== null
    || switchModelDialogVisible
    || modelPickerVisible
    || usageLimitDialogVisible
    || resumeChoiceDialogVisible
    || safeguardPauseDialogVisible
    || effortChangeDialogVisible
    || unrecognizedConfirmationDialogVisible
    || trustFolderPromptVisible
    || permissionPromptVisible
    || permissionEditorOpen;
  const selectionListVisible = rewindSelectionVisible
    || (selection !== undefined && !anyDialog)
    || SELECTION_CURSOR_ROW.test(text)
    || (SELECTION_LIST_HINT.test(text) && !hasComposer);
  const hasNonInputComposerState = anyDialog || selectionListVisible;

  // The mode row follows the composer frame, below the person's own status line if there is one.
  const closingRuleIndex = composer?.framedContinuation?.closingRuleIndex;
  const modeFooter = activeScrolledMatch
    ? currentFooter
    : closingRuleIndex != null
      ? text.slice(closingRuleIndex).replace(/^[^\n]*/u, '')
      : composer?.framedContinuation === null ? currentFooter : '';
  const modeLine = modeFooter.split('\n').map(row => row.trim()).find(row => resolveModeMarker(row, true)) ?? '';
  const completeModeMarker = resolveModeMarker(modeLine);
  const modeMarker = completeModeMarker ?? resolveModeMarker(modeLine, true);
  const modelConfirmations = readConfirmationRows(MODEL_CONFIRMATION, text);
  const effortConfirmations = readConfirmationRows(EFFORT_CONFIRMATION, text);
  const keptEffortNotices = readConfirmationRows(EFFORT_KEPT_NOTICE, text);
  const latestEffort = resolveLatestEffortConfirmation(effortConfirmations.last, keptEffortNotices.last);

  const inputBoxInteractive =
    !generating
    && !hasNonInputComposerState
    && (hasComposer || WORK_PROMPT.test(tailLines(text, 10)) || (modeMarker !== null && modeMarker !== 'default'));

  return {
    text,
    inputBoxInteractive,
    generating,
    slashPickerOpen,
    permissionEditorOpen,
    permissionPromptVisible,
    trustFolderPromptVisible,
    switchModelDialogVisible,
    modelPickerVisible,
    usageLimitDialogVisible,
    usageLimitWaitVisible,
    resumeChoiceDialogVisible,
    resumeChoiceDialogOptions,
    safeguardPauseDialogVisible,
    safeguardPauseDialogOptions,
    effortChangeDialogVisible,
    autoModeSafetyDialogVisible,
    unrecognizedConfirmationDialogVisible,
    visibleNumberedDialog,
    visibleDialogSelection,
    nativeQuestionPresentation,
    unrecognizedConfirmationDialog,
    effortChangeDialogTarget,
    latestEffortConfirmation: latestEffort === null ? null : { kind: latestEffort.kind, level: latestEffort.level },
    keptEffortNoticeCount: keptEffortNotices.count,
    queuedMessageBannerVisible,
    userDraftPresent: userDraftPresent && !hasNonInputComposerState,
    selectionListVisible,
    composerContent,
    shellComposerContent: anyDialog ? null : composerState.shellContent,
    composerCursorRelation: composerState.cursorRelation,
    modeMarker,
    completeModeMarker,
    visibleModel: resolveVisibleModel(text, modelConfirmations.last),
    visibleEffort: resolveVisibleEffort(text, effortConfirmations.last),
    modelConfirmationCount: modelConfirmations.count,
    effortConfirmationCount: effortConfirmations.count,
  };
}

function hasCapturedClaudeComposer(state: ClaudeScreenState): boolean {
  return state.composerContent !== null;
}

function hasClaudeInteractiveComposer(state: ClaudeScreenState): boolean {
  return state.inputBoxInteractive && hasCapturedClaudeComposer(state);
}

function hasBlockingOverlay(state: ClaudeScreenState, options: Readonly<{
  allowDraft?: boolean;
  allowGenerating?: boolean;
  allowSlashDraft?: boolean;
}> = {}): boolean {
  return (
    (state.generating && !options.allowGenerating)
    || state.slashPickerOpen
    || (!options.allowSlashDraft && (state.composerContent?.startsWith('/') ?? false))
    || state.permissionEditorOpen
    || state.permissionPromptVisible
    || state.trustFolderPromptVisible
    || state.switchModelDialogVisible
    || state.modelPickerVisible
    || state.usageLimitDialogVisible
    || state.resumeChoiceDialogVisible
    || state.safeguardPauseDialogVisible
    || state.effortChangeDialogVisible
    || state.unrecognizedConfirmationDialogVisible
    || state.nativeQuestionPresentation !== null
    || state.queuedMessageBannerVisible
    || (!options.allowDraft && state.userDraftPresent)
    || state.selectionListVisible
  );
}

/**
 * Startup/idle readiness predicate: the TUI shows a captured interactive composer and is NOT
 * generating, blocked by a dialog/editor, showing a slash command picker, or holding a
 * visible user draft. A mode footer alone is not composer readiness during a redraw. This
 * replaces narrow standalone regexes that missed boxed
 * composers (`│ > │`) and produced false-negative "not ready" detections.
 */
export function isClaudeScreenReadyForInput(state: ClaudeScreenState): boolean {
  return hasClaudeInteractiveComposer(state) && !hasBlockingOverlay(state);
}

export function isClaudeBareCompactionDraft(composerContent: string | null, submittedPrompt: string): boolean {
  // Claude displays its optional argument hint after the bare command.
  return submittedPrompt === '/compact' && composerContent === '/compact  <optional custom summarization instructions>';
}

export function isClaudeScreenShowingCompaction(state: ClaudeScreenState): boolean {
  return state.generating && /(?:^|\n)\s*[\u00b7\u2722\u2733\u2736\u273b\u273d\u2217*] Compacting conversation\u2026 \(/u.test(state.text);
}

/** Claude can rewind before first output without writing an interruption record. */
export function isClaudeScreenShowingRewoundPrompt(
  state: ClaudeScreenState,
  submittedPrompt: string,
  options: { allowExactSlashDraft?: boolean } = {},
): boolean {
  const exactDraft = (state.userDraftPresent || options.allowExactSlashDraft === true)
    && state.composerContent === submittedPrompt;
  const bareCompactionDraft = isClaudeBareCompactionDraft(state.composerContent, submittedPrompt);
  return (exactDraft || bareCompactionDraft)
    && state.composerCursorRelation !== null
    && hasClaudeInteractiveComposer(state)
    && !hasBlockingOverlay(state, { allowDraft: true, allowSlashDraft: bareCompactionDraft || options.allowExactSlashDraft })
    && !state.usageLimitWaitVisible;
}

/** Safe to type `/model` / `/effort` and submit only on a clean, interactive composer. */
export function isSafeWindowForSlashControl(state: ClaudeScreenState, expectedInFlightComposer?: string): boolean {
  if (expectedInFlightComposer !== undefined) {
    return state.composerContent === expectedInFlightComposer
      && state.composerCursorRelation !== null
      && !state.usageLimitWaitVisible
      && !hasBlockingOverlay(state, { allowGenerating: true, allowSlashDraft: true });
  }
  return hasClaudeInteractiveComposer(state) && !hasBlockingOverlay(state);
}

/** Safe to send a raw ShiftTab mode-cycle press only on a clean, interactive composer. */
export function isSafeWindowForModeCycle(state: ClaudeScreenState): boolean {
  return hasClaudeInteractiveComposer(state) && !hasBlockingOverlay(state);
}

/**
 * In-flight steer safe-window: returns the veto reason, or null when the screen is safe
 * to steer a delivered pending prompt (D19b: "inject unless hard-blocked", not "only while
 * generating"). While generating, Claude's TUI natively queues typed text and submits it at
 * turn end; on an idle interactive composer, typed text submits as the next message — exactly
 * what a user typing in the attached TUI gets. The queued-message banner does NOT veto: it
 * proves Claude is already queueing typed input. Hard blockers are dialogs/editors/pickers, a
 * visible user draft, and screens with no interactive composer at all (unknown/transcript-only
 * /heavy-resume renders) — those fail closed to the deferred path.
 */
/** Escape can cancel the provider's wait; preserve it while an owned draft awaits recovery. */
export function isClaudeUsageLimitWaitBlockingComposerClear(state: ClaudeScreenState): boolean {
  return state.usageLimitWaitVisible && (state.composerContent?.length ?? 0) > 0;
}

export function resolveClaudeScreenInFlightSteerVeto(state: ClaudeScreenState): string | null {
  if (state.nativeQuestionPresentation !== null) return 'native_question';
  if (state.permissionPromptVisible) return 'permission_prompt';
  if (state.trustFolderPromptVisible) return 'trust_prompt';
  if (state.switchModelDialogVisible) return 'switch_model_dialog';
  if (state.usageLimitDialogVisible) return 'usage_limit_dialog';
  if (state.resumeChoiceDialogVisible) return 'resume_choice_dialog';
  if (state.safeguardPauseDialogVisible) return 'safeguard_pause_dialog';
  if (state.effortChangeDialogVisible) return 'effort_change_dialog';
  if (state.modelPickerVisible || state.unrecognizedConfirmationDialogVisible) return 'unrecognized_confirmation_dialog';
  if (state.permissionEditorOpen) return 'permission_editor';
  if (state.slashPickerOpen) return 'slash_picker';
  if (state.selectionListVisible) return 'selection_list';
  if (isClaudeUsageLimitWaitBlockingComposerClear(state)) return 'usage_limit_wait';
  if (state.userDraftPresent) return 'user_draft';
  if (state.composerContent?.startsWith('/')) {
    return hasClaudeInteractiveComposer(state) ? 'user_draft' : 'slash_picker';
  }
  if (state.generating) return null;
  return hasClaudeInteractiveComposer(state) ? null : 'no_interactive_composer';
}

/**
 * Mode cycling is not text injection. Live Claude TUI evidence shows raw Shift+Tab still cycles
 * permission mode while a permission prompt is visible, which is the escape hatch users need when
 * switching to yolo/bypass to resolve that prompt. Keep every other in-flight steer blocker intact.
 */
export function resolveClaudeScreenModeCycleVeto(state: ClaudeScreenState): string | null {
  if (state.permissionPromptVisible) return null;
  return resolveClaudeScreenInFlightSteerVeto(state);
}
