import { normalizeCapturedScreen, stripTerminalControlSequences } from '@/integrations/terminalHost/controlCapture';

import { hasComposerLineStyleEvidence, SGR_SEQUENCE_PREFIX } from './composerStyleEvidence';
import { parseClaudeNativeQuestionScreen, type ClaudeNativeQuestionPresentation } from './nativeQuestionScreen';
import { parseClaudeNativePermissionScreen } from './nativePermissionScreen';
import type { ClaudeTuiModeMarker } from './types';

export type ClaudeUnifiedSafeguardPauseChoice = 'switch_model' | 'edit_prompt_and_retry';

export type ClaudeUnifiedSafeguardPauseDialogOption = Readonly<{
  choice: ClaudeUnifiedSafeguardPauseChoice;
  label: string;
  modelLabel?: string | undefined;
}>;

export type ClaudeUnifiedGenericNumberedDialog = Readonly<{
  context: readonly string[];
  options: readonly Readonly<{ choice: string; label: string }>[];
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

/**
 * Parsed Claude Unified TUI screen state used to gate runtime controls.
 *
 * Parsing operates on a normalized capture (ANSI/control sequences already stripped by the shared
 * `controlCapture` owner). This is for control verification and readiness ONLY — never for
 * screen-derived permission approval. Markers and fixtures are keyed to Claude Code 2.1.170 probe
 * captures; new versions add fixtures rather than mutating these in place.
 */
export type ClaudeScreenState = Readonly<{
  text: string;
  inputBoxInteractive: boolean;
  generating: boolean;
  slashPickerOpen: boolean;
  permissionEditorOpen: boolean;
  permissionPromptVisible: boolean;
  trustFolderPromptVisible: boolean;
  switchModelDialogVisible: boolean;
  /** Claude usage/session-limit prompt opened by `/rate-limit-options`; provider is unavailable. */
  usageLimitDialogVisible: boolean;
  /** Provider-owned automatic continuation wait; an empty composer still accepts new prompts. */
  usageLimitWaitVisible: boolean;
  /** Safe bounded capture of the currently visible selection block, including recognized dialogs. */
  visibleNumberedDialog: ClaudeUnifiedGenericNumberedDialog | null;
  /** Current provider-rendered selection mechanics, used to derive answers at send time. */
  visibleDialogSelection: ClaudeUnifiedDialogSelectionPresentation | null;
  /** Hook-owned AskUserQuestion presentation; tab and checkbox progress are not completion. */
  nativeQuestionPresentation: ClaudeNativeQuestionPresentation | null;
  /** Heavy-session startup interstitial: "Resume from summary" / "Resume full session". */
  resumeChoiceDialogVisible: boolean;
  /** Proven option order for the heavy-session resume interstitial. */
  resumeChoiceDialogOptions: readonly ('resume_from_summary' | 'resume_full_session')[];
  /** Fable-safeguard pause chooser: "Session paused" with switch/retry options. */
  safeguardPauseDialogVisible: boolean;
  /** Proven option order and labels for the safeguard pause chooser. */
  safeguardPauseDialogOptions: readonly ClaudeUnifiedSafeguardPauseDialogOption[];
  /** `Change effort level?` confirmation dialog (live probe 2.1.173, incident cmq8y3nlx L6). */
  effortChangeDialogVisible: boolean;
  /**
   * A `❯`-numbered selection dialog whose heading matches NO recognized matcher (P-B fail-closed):
   * e.g. a confirmation added by a newer Claude build. Typing answers it and Escape declines it, so
   * controls/steering must fail closed (`requires_interactive_control`) instead of touching it.
   */
  unrecognizedConfirmationDialogVisible: boolean;
  /** Safe generic presentation, or null when the numbered prompt is incomplete or ambiguous. */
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
   * Agents/selection panel that actually OWNS keyboard input: a `❯ ◯ …` focused cursor row (live
   * 2026-06-12 11:36 incident), or the `↑/↓ to select` header with NO interactive composer on
   * screen. The hint header alone is NOT enough: while background agents run, Claude renders a
   * PASSIVE tasks footer (`⏺ main … ↑/↓ to select · Enter to view` + unfocused `◯` rows) below a
   * fully interactive composer (live 2026-06-12 14:00 incident cmq9x64qc — steering starved
   * `selection_list` for the whole background-agent wait). Typing on that screen drives the
   * composer, so it must stay steerable.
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
  /**
   * Content of the bash-mode prompt line (`!  echo hi`, footer `! for shell mode`), null outside
   * bash mode. Kept apart from `composerContent` on purpose: a bash-mode prompt is not a message
   * composer, so it must not satisfy any readiness, steering or clearing check. Only delivery of a
   * message that itself starts with `!` reads it, to see that message staged before pressing Enter.
   */
  shellComposerContent: string | null;
  composerCursorRelation: 'at_content_start' | 'inside_or_after_content' | null;
  modeMarker: ClaudeTuiModeMarker | null;
  visibleModel: string | null;
  visibleEffort: string | null;
}>;

export type ClaudeScreenParseContext = Readonly<{
  /** Zero-based terminal cursor coordinates, when supplied by the terminal host. */
  cursor?: Readonly<{ x: number; y: number }> | undefined;
}>;

const MAX_CURSOR_PROVEN_PLAIN_PLACEHOLDER_CHARS = 120;

const ESC_TO_INTERRUPT = /esc to interrupt/i;
// Real spinner lines do not always carry "esc to interrupt" (live capture 2026-06-11:
// `✽ Billowing… (10m 24s · ↓ 20.4k tokens)`). Detect the spinner-line shape: an animation glyph,
// a single status word, an ellipsis, then a parenthesized status group. Completion lines
// (`✻ Crunched for 6s`) have no parenthesized group and must NOT match.
const GENERATING_SPINNER_LINE = /(?:^|\n)[^\S\n]*[✶✻✽✳·∗*][^\S\n]+\S+…[^\S\n]*\(/u;
const QUEUED_MESSAGE_BANNER = /press up to edit queued messages/i;
// Dialog titles own their screen row. Transcript prose can quote the same words, so detection also
// requires the visible choices (see `switchModelDialogVisible` / `effortChangeDialogVisible`).
const SWITCH_MODEL_DIALOG = /^[^\S\n]*switch model\?[^\S\n]*$/im;
// Claude renders the focused-row cursor according to terminal capabilities. Real captures include
// Unicode `❯`, narrow Unicode `›`, and ASCII `>`; treat them as one terminal presentation detail
// everywhere that parses a selection row. This is deliberately narrower than normalizing arbitrary
// glyphs: a numbered choice must still satisfy the owning dialog's full semantic shape.
const SELECTION_FOCUS_GLYPH_SOURCE = '[>›❯]';
const OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE = `(?:${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]*)?`;
const RESUME_CHOICE_DIALOG_HEAD = /\bthis session is\b[\s\S]{0,500}\b(?:tokens?|old)\b/i;
const RESUME_CHOICE_FROM_SUMMARY_OPTION = new RegExp(
  `(?:^|\\n)[^\\S\\n]*${OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE}1\\.[^\\n]*\\bresume from summary\\b`,
  'iu',
);
const RESUME_CHOICE_FULL_SESSION_OPTION = new RegExp(
  `(?:^|\\n)[^\\S\\n]*${OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE}2\\.[^\\n]*\\bresume full session\\b`,
  'iu',
);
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
const EFFORT_DEFAULT_NUDGE_DIALOG = /^[^\S\n]*use\s+\S.*?\s+at\s+([a-z]+)\s+effort by default\?[^\S\n]*$/im;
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
// External CLAUDE.md import consent labels the same chooser action "Esc to disable".
const SELECTION_CONFIRM_HINT = /enter to confirm[^\n]*esc to (?:cancel|disable)\b/i;
// Claude Code 2.1.280 live capture: the automatic wait is a footer, not a numbered chooser.
const USAGE_LIMIT_WAIT_FOOTER = /(?:^|\n)[^\S\n]*continuing automatically[^\n]*\besc to cancel\b/i;
// Rewind is a sparse message selector: `(current)` can be the only visible focused row.
const REWIND_SELECTION = /(?:^|\n)[^\S\n]*rewind[^\S\n]*\n[\s\S]*\brestore the code and\/or conversation to the point before[\s\S]*(?:^|\n)[^\S\n]*[>›❯][^\S\n]+[^\n]+[\s\S]*\benter to continue[^\n]*\besc to cancel[^\n]*\s*$/iu;
const EFFORT_CHANGE_DIALOG_TARGET = /switching to\s+([a-z]+)\s+means the full history/i;
const PERMISSION_PROMPT = /do you want to proceed\?/i;
// Legacy wording plus the real 2.1.170 `/permissions` editor tab row
// ("Permissions  Recently denied  Allow  Ask  Deny  Workspace"). The "Recently denied" + "Deny" tab
// pair is unique to the editor and never appears together in normal output.
const PERMISSION_EDITOR = /\bpermission rules\b/i;
const PERMISSION_EDITOR_HEADER = /\brecently denied\b[^\n]*\bdeny\b/i;
const TRUST_FOLDER_PROMPT = /(?:do you trust the files in this folder\?|quick safety check:\s*is this a project you created or one you trust\?)/i;
const SECURITY_NOTES_HEADING = /^[^\S\n]*Security notes:[^\S\n]*$/imu;
const SECURITY_NOTES_CONTINUATION = /(?:^|\n)[^\S\n]*Press Enter to continue(?:…|\.{3})?\s*$/iu;
export const CLAUDE_WORKSPACE_TRUST_LABELS = {
  accept: /^yes, (?:i trust this folder|proceed)$/iu,
  reject: /^no, exit$/iu,
};
const WORK_PROMPT = /what would you like to work on\?/i;

const ACCEPT_EDITS_MARKER = /\baccept edits on\b/i;
const PLAN_MODE_MARKER = /\bplan mode on\b/i;
const AUTO_MODE_MARKER = /\bauto(?: mode)? on\b/i;
const BYPASS_MARKER = /\bbypass permissions on\b/i;

const MODEL_CONFIRMATION = /set model to\s+(.+?)(?:\s+and saved\b|\s*$)/im;
const MODEL_STATUS_LINE = /\bmodel:\s*([^\n]+?)\s*$/im;
// Real 2.1.170 text is "Set effort level to <x>"; older builds said "Set reasoning effort to <x>".
const EFFORT_CONFIRMATION = /set (?:reasoning )?effort (?:level )?to\s+([a-z]+)\b/gim;
const EFFORT_KEPT_NOTICE = /kept effort level as\s+([a-z]+)\b/gim;
const EFFORT_STATUS_LINE = /\beffort:\s*([a-z]+)\b/im;

// Match input candidates in screen order. Radio options are never drafts. Numbered
// candidates need the surrounding composer rules because they share the chooser glyph.
const COMPOSER_LINE = /^[^\S\n]*(?:[│|][^\S\n]*)?((?:>|›|❯)(?![^\S\n]*[◯◉○●◐◑])|!(?=[\s\S]*\n[^\S\n]*! for shell mode(?:\s|$)))[^\S\n]*(.*?)[^\S\n]*(?:[│|][^\S\n]*)?(?:\n|$)/m;
const NUMBERED_COMPOSER_CONTENT = /^\d+\./u;
// Native horizontal rules can carry labels between runs of rule glyphs. Closing rules
// are at column zero so an indented separator in the draft remains draft text.
const HORIZONTAL_COMPOSER_RULE = /[─━]+(?:[^\S\n]+\S[^\n]*?[^\S\n]+[─━]+)?/u;
// The complete upward-overflow label distinguishes a scrolled composer from other
// labelled rules. Leave the next row's delimiter available for composer ordering.
const SCROLLED_COMPOSER = new RegExp(
  String.raw`(?:^|\n)(?=[^\n]*[─━][^\S\n]+↑[^\S\n]+[1-9]\d*[^\S\n]+more[^\S\n]+[─━])${HORIZONTAL_COMPOSER_RULE.source}\n(?<draft>(?:(?:[^\S\n][^\n]*)?\n)+)${HORIZONTAL_COMPOSER_RULE.source}(?=\n|$)`,
  'dgu',
);
const SLASH_SUGGESTION_LINE = /(?:^|\n)[^\S\n]*\/[a-z][a-z0-9-]*\b/i;
// Agents/selection panel (live capture 2026-06-12 11:50, runner pid 58731): the selector header
// renders `↑/↓ to select` and the focus cursor renders as `❯ ◯ <agent-type> <title>` rows. The
// cursor row must never read as a composer draft (false `user_draft` steer veto with a misleading
// "clear the draft" notice), and typing/Enter on this screen drives the SELECTOR, so it is a
// blocking overlay for controls and steering.
const SELECTION_LIST_HINT = /\u2191\/\u2193 to select/;
const SELECTION_CURSOR_ROW = new RegExp(
  `(?:^|\\n)[^\\S\\n]*${SELECTION_FOCUS_GLYPH_SOURCE}[^\\S\\n]*[◯◉○●◐◑]`,
  'u',
);


function tailLines(text: string, count: number): string {
  return text.split('\n').slice(-count).join('\n');
}

function lineIndexAt(text: string, index: number): number {
  let line = 0;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) line += 1;
  }
  return line;
}

// Blank or vertical-only rows can be intentional paragraphs.
const COMPOSER_BORDER_LINE = new RegExp(
  String.raw`^(?:${HORIZONTAL_COMPOSER_RULE.source}|[\s─━—╰╯╭╮│|]*[─━—╰╯╭╮][\s─━—╰╯╭╮│|]*)$`,
  'u',
);
// Status glyphs that can follow the composer when no border is rendered (fail-closed stop set).
const COMPOSER_CONTINUATION_STOP = /^[\s]*(?:[⏵←⏺✻✶·]|⚠)/;

/**
 * Continuation lines of a soft-wrapped composer draft (C11, live capture 2026-06-12, runner pid
 * 20327): a draft longer than the pane width wraps onto indented lines inside the composer box.
 * Capturing only the `❯` line truncated the draft, so an own-injected leftover could never
 * exact-match the own-text registry. Continuation = indented, non-border, non-status lines
 * between the composer line and the box bottom border.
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
    const line = rawLine.replace(/^[^\S\n]*[│|]/, '').replace(/[│|][^\S\n]*$/, '');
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

function readComposerFrames(text: string): { latest: ComposerMatch | null; draftRanges: ComposerDraftRange[] } {
  let latest: ComposerMatch | null = null;
  const draftRanges: ComposerDraftRange[] = [];
  for (const line of text.matchAll(new RegExp(COMPOSER_LINE.source, 'gm'))) {
    // A verified composer frame owns its indented rows, even if a draft quotes a prompt or option.
    if ((latest?.framedContinuation?.closingRuleIndex ?? 0) > line.index) continue;

    const isMessageComposer = line[1] !== '!';
    const framedContinuation = isMessageComposer && hasComposerLeadingBorder(text, line)
      ? readComposerContinuation(text, line.index + line[0].length)
      : null;
    const closingRuleIndex = framedContinuation?.closingRuleIndex;
    const isNumberedDraft = isMessageComposer && NUMBERED_COMPOSER_CONTENT.test(line[2] ?? '');
    if (closingRuleIndex != null && (isNumberedDraft || framedContinuation?.lines.length)) {
      draftRanges.push([line.index, closingRuleIndex]);
    }
    if (isNumberedDraft && (closingRuleIndex == null || NUMBERED_SELECTION_OPTION.test(text.slice(closingRuleIndex)))) {
      continue;
    }
    latest = { line, framedContinuation };
  }
  return { latest, draftRanges };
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

function readComposerContentStartColumn(line: string): number | null {
  const promptIndex = line.search(/[>›❯]/u);
  if (promptIndex === -1) return null;
  let index = promptIndex + 1;
  while (index < line.length && /[^\S\n]/u.test(line[index] ?? '')) {
    index += 1;
  }
  return index;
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
          // Extended foreground/background/underline colors encode their mode as the next
          // parameter (`38;2;r;g;b` / `38;5;n`). That `2` is RGB mode, not SGR faint.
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
 * Claude Code renders empty-composer placeholder/suggestion text DIM (SGR 2) — live capture
 * 2026-06-12, 2.1.174 zellij `dump-screen --ansi`: `❯ \x1b[2m\x1b[23mcheck the output`. The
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
  const rawLines = rawText.replace(/\r\n?/g, '\n').split('\n');
  for (let lineIndex = rawLines.length - 1; lineIndex >= 0; lineIndex -= 1) {
    const rawLine = rawLines[lineIndex];
    const stripped = stripTerminalControlSequences(rawLine);
    if (!stripped.includes(content)) continue;
    // Only composer-shaped lines qualify; transcript echoes are handled identically (bottom-most
    // matching line wins, mirroring lastMatch over the normalized text).
    if (!/[>›❯]/.test(stripped)) continue;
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
      // tmux renders the character under the real cursor as inverse video, temporarily replacing
      // its DIM placeholder style. Accept only that first cell when the host cursor independently
      // proves the composer buffer begins there; a typed draft remains normal intensity.
      if (i === start && cursorRelation === 'at_content_start' && runs[i]?.inverse === true) continue;
      return false;
    }
    return checkedVisibleContent && sawDimContent;
  }
  return false;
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
  const promptOffset = params.match[0].search(/[>›❯]/u);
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

function resolveModeMarker(footer: string): ClaudeTuiModeMarker | null {
  // Only the current footer proves the active mode. Transcript echoes and clipped
  // footers must not turn an unknown mode into default (2.1.289, short tmux panes).
  if (ACCEPT_EDITS_MARKER.test(footer) || /(?:^|\n)\s*⏵⏵\s+accept edits\b/i.test(footer)) return 'acceptEdits';
  if (PLAN_MODE_MARKER.test(footer) || /(?:^|\n)\s*⏸\s+plan\b/i.test(footer)) return 'plan';
  if (BYPASS_MARKER.test(footer) || /(?:^|\n)\s*⏵⏵\s+bypass permissions\b/i.test(footer)) return 'bypassPermissions';
  if (AUTO_MODE_MARKER.test(footer) || /(?:^|\n)\s*⏵⏵\s+auto\b/i.test(footer)) return 'auto';
  if (/(?:^|\n)\s*⏸\s+manual\b/i.test(footer) || /\? for shortcuts\b/i.test(footer)) return 'default';
  return null;
}

function resolveVisibleModel(text: string): string | null {
  const confirmation = MODEL_CONFIRMATION.exec(text);
  if (confirmation?.[1]) return confirmation[1].trim();
  const status = MODEL_STATUS_LINE.exec(text);
  return status?.[1] ? status[1].trim() : null;
}

function resolveResumeChoiceDialogOptions(
  text: string,
  presentation: ClaudeUnifiedDialogSelectionPresentation | null,
): readonly ('resume_from_summary' | 'resume_full_session')[] {
  // Restrict to the visible tail so old transcript scrollback cannot accidentally classify a clean
  // composer as a startup dialog.
  const tail = tailLines(text, 20);
  if (!RESUME_CHOICE_DIALOG_HEAD.test(tail)) return [];
  const labels = presentation?.options.map((option) => option.label) ?? [];
  const hasSummary = RESUME_CHOICE_FROM_SUMMARY_OPTION.test(tail)
    || labels.some((label) => /^resume from summary\b/iu.test(label));
  const hasFull = RESUME_CHOICE_FULL_SESSION_OPTION.test(tail)
    || labels.some((label) => /^resume full session\b/iu.test(label));
  if (!hasSummary || !hasFull) return [];
  return ['resume_from_summary', 'resume_full_session'];
}

function readNumberedSelectionLabel(text: string, number: 1 | 2): string | null {
  const linePattern = new RegExp(
    `(?:^|\\n)[^\\S\\n]*${OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE}${number}\\.[^\\n]*`,
    'u',
  );
  const line = linePattern.exec(text)?.[0] ?? null;
  if (!line) return null;
  const label = line
    .replace(/^\n/, '')
    .replace(new RegExp(
      `^[^\\S\\n]*${OPTIONAL_SELECTION_FOCUS_PREFIX_SOURCE}\\d+\\.[^\\S\\n]*`,
      'u',
    ), '')
    .trim();
  return label.length > 0 ? label : null;
}

function resolveSafeguardPauseDialogOptions(
  text: string,
  presentation: ClaudeUnifiedDialogSelectionPresentation | null,
): readonly ClaudeUnifiedSafeguardPauseDialogOption[] {
  // The chooser can appear below arbitrary assistant scrollback; constrain detection to the visible
  // tail and require both the heading/body and the two known numbered choices.
  const tail = tailLines(text, 30);
  if (!SAFEGUARD_PAUSE_DIALOG_HEAD.test(tail) || !SAFEGUARD_PAUSE_DIALOG_BODY.test(tail)) return [];
  const labels = presentation?.options.map((option) => option.label) ?? [];
  const switchLabel = labels.find((label) => SAFEGUARD_PAUSE_SWITCH_OPTION.test(label))
    ?? readNumberedSelectionLabel(tail, 1);
  const retryLabel = labels.find((label) => SAFEGUARD_PAUSE_RETRY_OPTION.test(label))
    ?? readNumberedSelectionLabel(tail, 2);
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

type EffortConfirmationSignal = Readonly<{ kind: 'set' | 'kept'; level: string; index: number }>;

function lastMatch(pattern: RegExp, text: string): RegExpExecArray | null {
  let last: RegExpExecArray | null = null;
  for (const match of text.matchAll(pattern)) last = match as RegExpExecArray;
  return last;
}

/**
 * The screen keeps OLDER effort confirmations in scrollback (live capture 2026-06-11), so the
 * authoritative signal is the one lowest on screen: the match with the largest index wins.
 */
function resolveLatestEffortConfirmation(text: string): EffortConfirmationSignal | null {
  const set = lastMatch(EFFORT_CONFIRMATION, text);
  const kept = lastMatch(EFFORT_KEPT_NOTICE, text);
  const setSignal: EffortConfirmationSignal | null = set?.[1]
    ? { kind: 'set', level: set[1].trim().toLowerCase(), index: set.index }
    : null;
  const keptSignal: EffortConfirmationSignal | null = kept?.[1]
    ? { kind: 'kept', level: kept[1].trim().toLowerCase(), index: kept.index }
    : null;
  if (setSignal && keptSignal) return keptSignal.index > setSignal.index ? keptSignal : setSignal;
  return setSignal ?? keptSignal;
}

function resolveVisibleEffort(text: string): string | null {
  const confirmation = lastMatch(EFFORT_CONFIRMATION, text);
  if (confirmation?.[1]) return confirmation[1].trim().toLowerCase();
  const status = EFFORT_STATUS_LINE.exec(text);
  return status?.[1] ? status[1].trim().toLowerCase() : null;
}

function isWorkspaceTrustSelection(options: readonly Readonly<{ label: string }>[]): boolean {
  return options.length === 2
    && options.some(({ label }) => CLAUDE_WORKSPACE_TRUST_LABELS.accept.test(label))
    && options.some(({ label }) => CLAUDE_WORKSPACE_TRUST_LABELS.reject.test(label));
}

function isClippedWorkspaceTrustSelection(text: string): boolean {
  if (!SELECTION_CONFIRM_HINT.test(text)) return false;
  const rows = text.split('\n').map((line) => line.trim()).filter(Boolean);
  if (rows.length !== 2 || !SELECTION_CONFIRM_HINT.test(rows[1]!)) return false;
  const label = FOCUSED_UNINDEXED_SELECTION_LINE.exec(rows[0]!)?.[1];
  return label !== undefined && Object.values(CLAUDE_WORKSPACE_TRUST_LABELS).some((matcher) => matcher.test(label));
}

function resolveGenericNumberedDialog(
  text: string,
  minimumOptionCount: number,
  cursorLine: number | null,
): Readonly<{
  start: number;
  dialog: ClaudeUnifiedGenericNumberedDialog;
  presentation: ClaudeUnifiedDialogSelectionPresentation;
}> | null {
  const lines = text.split('\n');
  const blocks: Array<Array<{ index: number; number: number; label: string; focused: boolean }>> = [];
  let current: Array<{ index: number; number: number; label: string; focused: boolean }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const match = NUMBERED_DIALOG_OPTION_LINE.exec(line);
    if (!match?.[1] || !match[2]) {
      if (current.length > 0) blocks.push(current);
      current = [];
      continue;
    }
    current.push({
      index,
      number: Number(match[1]),
      label: match[2].trim(),
      focused: FOCUSED_SELECTION_LINE.test(line),
    });
  }
  if (current.length > 0) blocks.push(current);
  // Ignore ordinary transcript lists. Competing focused menus stay ambiguous unless the cursor is on one.
  // The selected block owns both the options and the cursor.
  const focusedBlocks = blocks.filter((candidate) => candidate.some((option) => option.focused));
  const block = focusedBlocks.length === 1
    ? focusedBlocks[0]
    : focusedBlocks.find((candidate) => candidate.some((option) => option.focused && option.index === cursorLine));
  if (!block || block.length < minimumOptionCount || block.length > 9) return null;
  if (block.filter((candidate) => candidate.focused).length !== 1) return null;
  if (block.some((candidate, index) => candidate.number !== index + 1)) return null;
  if (block.some((candidate) => candidate.label.length < 1 || candidate.label.length > 120)) return null;
  const normalizedLabels = block.map((candidate) => candidate.label.toLocaleLowerCase());
  if (new Set(normalizedLabels).size !== normalizedLabels.length) return null;
  const firstIndex = block[0]?.index ?? -1;
  const context = lines
    .slice(Math.max(0, firstIndex - 4), firstIndex)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3);
  if ((context.length === 0 && !isWorkspaceTrustSelection(block)) || context.some((line) => line.length > 160)) return null;
  const signature = JSON.stringify({
    context,
    options: block.map((candidate) => ({ number: candidate.number, label: candidate.label })),
  });
  if (signature.length > 1_024) return null;
  return {
    start: firstIndex,
    dialog: {
      context,
      options: block.map((candidate) => ({ choice: String(candidate.number), label: candidate.label })),
      signature,
    },
    presentation: {
      kind: 'indexed',
      options: block.map((candidate) => ({
        label: candidate.label, shortcut: String(candidate.number), focused: candidate.focused,
      })),
    },
  };
}

type FocusedSelectionBlock = Readonly<{
  start: number;
  options: ClaudeUnifiedDialogSelectionPresentation['options'];
}>;

// A chooser Claude renders without the "Enter to confirm · Esc to cancel" footer (2.1.274 effort
// nudge) is still distinguishable from the composer by shape: the composer is rule-boxed
// (`────` directly above and below its `❯`) and is the last prompt glyph on screen, while a chooser
// indents its focused row, lists its sibling options deeper than the glyph on the rows directly around
// it and hides the composer.
function isFooterlessChooserBlock(lines: readonly string[], start: number, end: number, focusedIndex: number): boolean {
  const glyphColumn = (lines[focusedIndex] ?? '').search(new RegExp(SELECTION_FOCUS_GLYPH_SOURCE, 'u'));
  if (glyphColumn < 1) return false;
  for (let index = start; index <= end; index += 1) {
    const line = lines[index] ?? '';
    if (COMPOSER_BORDER_LINE.test(line) || /[│|]/u.test(line)) return false;
    if (index !== focusedIndex && line.search(/\S/u) <= glyphColumn) return false;
  }
  return !lines.slice(end + 1).some((line) => FOCUSED_SELECTION_LINE.test(line) || COMPOSER_LINE.test(line));
}

const UPPER_BLOCK_RULE = /^\s*▔+\s*$/u;

/**
 * Rows that can title the menu starting at `menuStart`. Claude draws a dialog under a rule, so rows above
 * the nearest rule or earlier menu are transcript, which can quote another dialog's title.
 */
function readMenuHeading(text: string, menuStart: number): string {
  const lines = text.split('\n').slice(0, menuStart);
  let headingStart = lines.length;
  while (headingStart > 0) {
    const line = lines[headingStart - 1] ?? '';
    if (COMPOSER_BORDER_LINE.test(line) || UPPER_BLOCK_RULE.test(line) || NUMBERED_DIALOG_OPTION_LINE.test(line)) break;
    headingStart -= 1;
  }
  return lines.slice(headingStart).join('\n');
}

/** `composerInputLine` is the composer's row when the cursor is in it; a menu above it is a quote. */
function resolveFocusedSelectionBlock(text: string, composerInputLine: number | null): FocusedSelectionBlock | null {
  const lines = text.split('\n');
  const focusedIndexes = lines.flatMap((line, index) => (
    FOCUSED_UNINDEXED_SELECTION_LINE.test(line) ? [index] : []
  ));
  if (focusedIndexes.length !== 1) return null;
  const focusedIndex = focusedIndexes[0]!;
  let start = focusedIndex;
  let end = focusedIndex;
  while (start > 0 && (lines[start - 1] ?? '').trim().length > 0) start -= 1;
  while (end + 1 < lines.length && (lines[end + 1] ?? '').trim().length > 0) end += 1;
  if (composerInputLine !== null && composerInputLine > end) return null;
  const block = lines.slice(start, end + 1);
  if (block.length < 2 || block.length > 9) return null;
  const options = block.map((line, index) => {
    const focused = start + index === focusedIndex;
    return {
      label: focused
        ? (FOCUSED_UNINDEXED_SELECTION_LINE.exec(line)?.[1] ?? '').trim()
        : line.trim(),
      focused,
    };
  });
  if (options.some((option) => option.label.length < 1 || option.label.length > 120)) return null;
  const normalizedLabels = options.map((option) => option.label.toLocaleLowerCase());
  if (new Set(normalizedLabels).size !== normalizedLabels.length) return null;
  // A cropped trust chooser can lose its heading and footer. Only its exact pair of choices
  // can identify that chooser when focus is on either row and no newer prompt is visible.
  const croppedTrust = isWorkspaceTrustSelection(options)
    && !lines.slice(end + 1).some((line) => FOCUSED_SELECTION_LINE.test(line) || COMPOSER_LINE.test(line));
  if (!SELECTION_CONFIRM_HINT.test(text) && !croppedTrust && !isFooterlessChooserBlock(lines, start, end, focusedIndex)) return null;
  return { start, options };
}

function resolveGenericSelectionDialog(
  text: string,
  numbered: ClaudeUnifiedGenericNumberedDialog | null,
  focused: FocusedSelectionBlock | null,
): ClaudeUnifiedGenericNumberedDialog | null {
  if (numbered) return numbered;
  if (!focused) return null;
  const lines = text.split('\n');
  const context = lines
    .slice(Math.max(0, focused.start - 4), focused.start)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-3);
  if (context.length === 0 || context.some((line) => line.length > 160)) return null;
  const options = focused.options.map((candidate, index) => ({
    choice: `option_${index + 1}`,
    label: candidate.label,
  }));
  const signature = JSON.stringify({ context, options });
  if (signature.length > 1_024) return null;
  return { context, options, signature };
}

export function parseClaudeScreenState(rawText: string, context?: ClaudeScreenParseContext): ClaudeScreenState {
  const text = normalizeCapturedScreen(rawText);
  const visibleTail = tailLines(text, 30);
  const { latest: composer, draftRanges } = readComposerFrames(text);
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
  const selectionTail = selectionText === text ? visibleTail : tailLines(selectionText, 30);
  const selectionTailStart = selectionText.split('\n').length - selectionTail.split('\n').length;
  const cursorLine = context?.cursor ? context.cursor.y - selectionTailStart : null;
  const numberedDialogCandidate = resolveGenericNumberedDialog(selectionTail, 1, cursorLine);
  const composerStart = activeScrolledMatch?.index ?? lastComposerMatch?.index ?? null;
  const composerLine = composerStart === null ? null : lineIndexAt(text, composerStart) - selectionTailStart;
  const composerInputLine = composerLine !== null && cursorLine !== null && cursorLine >= composerLine ? composerLine : null;
  const focusedBlock = resolveFocusedSelectionBlock(selectionTail, composerInputLine);
  const focusedPresentation: ClaudeUnifiedDialogSelectionPresentation | null = focusedBlock
    ? { kind: 'focused', options: focusedBlock.options }
    : null;
  const selectionCandidate = numberedDialogCandidate?.presentation ?? focusedPresentation;
  const usageLimitSemanticMatch = USAGE_LIMIT_DIALOG_HEADING.test(visibleTail)
    && selectionCandidate !== null
    && (
      selectionCandidate.options.some((option) => USAGE_LIMIT_WAIT_OPTION.test(option.label))
      || (
        selectionCandidate.options.some((option) => /^stop$/i.test(option.label))
        && selectionCandidate.options.some((option) => USAGE_LIMIT_AUTOMATIC_OPTION.test(option.label))
      )
    );
  const numberedDialog = numberedDialogCandidate
    && (usageLimitSemanticMatch || numberedDialogCandidate.dialog.options.length >= 2)
    ? numberedDialogCandidate
    : null;
  const visibleNumberedDialog = numberedDialog?.dialog ?? null;
  const visibleDialogSelection = numberedDialogCandidate && !numberedDialog
    ? focusedPresentation
    : selectionCandidate;
  const rewindSelectionVisible = REWIND_SELECTION.test(visibleTail);
  // A notice above the current composer belongs to transcript history, not the active footer.
  const currentFooter = activeScrolledMatch
    ? text.slice(activeScrolledMatch.index + activeScrolledMatch[0].length)
    : lastComposerMatch
    ? text.slice(lastComposerMatch.index + lastComposerMatch[0].length)
    : visibleTail;
  const usageLimitWaitVisible = USAGE_LIMIT_WAIT_FOOTER.test(currentFooter);

  const usageLimitDialogVisible = usageLimitSemanticMatch && visibleDialogSelection !== null;
  const resumeChoiceDialogOptions = resolveResumeChoiceDialogOptions(text, visibleDialogSelection);
  const resumeChoiceDialogVisible = resumeChoiceDialogOptions.length > 0;
  const safeguardPauseDialogOptions = resolveSafeguardPauseDialogOptions(text, visibleDialogSelection);
  const safeguardPauseDialogVisible = safeguardPauseDialogOptions.length > 0;
  const trustFolderPromptVisible = TRUST_FOLDER_PROMPT.test(selectionTail)
    || isWorkspaceTrustSelection(visibleDialogSelection?.options ?? [])
    || (visibleDialogSelection === null && isClippedWorkspaceTrustSelection(selectionTail));
  const permissionPromptVisible = !trustFolderPromptVisible
    && (PERMISSION_PROMPT.test(text) || parseClaudeNativePermissionScreen(text) !== null);
  const permissionEditorOpen = PERMISSION_EDITOR.test(text) || PERMISSION_EDITOR_HEADER.test(text);
  const queuedMessageBannerVisible = QUEUED_MESSAGE_BANNER.test(text);
  const generating = ESC_TO_INTERRUPT.test(text) || GENERATING_SPINNER_LINE.test(text) || queuedMessageBannerVisible;

  // Claude uses the same focus glyph for an unindexed chooser row and for the composer. A
  // confirmed focused-selection block owns the cursor, so it must win before composer parsing;
  // otherwise the selected row masquerades as a draft and suppresses the generic dialog path.
  const composerState = rewindSelectionVisible || visibleDialogSelection?.kind === 'focused'
    ? { content: null, shellContent: null, cursorRelation: null }
    : activeScrolledMatch
      ? readScrolledComposerState(text, activeScrolledMatch, context)
      : readComposerState(text, rawText, composer, context);
  const composerContent = composerState.content;
  const hasComposer = composerContent !== null;
  // A host cursor on the parsed composer is direct evidence that the composer, not an older
  // selection-shaped transcript row elsewhere in the pane, owns keyboard input. Preserve
  // fail-closed handling when cursor ownership is unavailable or remains on a real chooser.
  const activeComposerOwnsInput = hasComposer && composerState.cursorRelation !== null;
  const menuStart = numberedDialog?.start ?? focusedBlock?.start;
  const titleText = menuStart === undefined || activeComposerOwnsInput ? '' : readMenuHeading(selectionTail, menuStart);
  const switchModelDialogVisible = SWITCH_MODEL_DIALOG.test(titleText);
  const effortChangeDialogVisible = EFFORT_CHANGE_DIALOG.test(titleText) || EFFORT_DEFAULT_NUDGE_DIALOG.test(titleText);
  const effortChangeDialogTarget = effortChangeDialogVisible
    ? ((EFFORT_CHANGE_DIALOG_TARGET.exec(titleText)?.[1] ?? EFFORT_DEFAULT_NUDGE_DIALOG.exec(titleText)?.[1])?.toLowerCase() ?? null)
    : null;
  const composerHasSlash = hasComposer && composerContent.startsWith('/');
  const slashPickerOpen = composerHasSlash && SLASH_SUGGESTION_LINE.test(text);
  const userDraftPresent = hasComposer
    && composerContent.length > 0
    && !composerHasSlash
    && visibleDialogSelection?.kind !== 'focused';

  const nativeQuestionPresentation = parseClaudeNativeQuestionScreen(text);
  // Claude's first-run security page has a continuation footer rather than selectable rows.
  const securityNotesVisible = SECURITY_NOTES_HEADING.test(selectionTail)
    && SECURITY_NOTES_CONTINUATION.test(selectionTail);
  const unrecognizedConfirmationDialogVisible =
    (securityNotesVisible || NUMBERED_SELECTION_OPTION.test(selectionText) || visibleDialogSelection?.kind === 'focused')
    && !activeComposerOwnsInput
    && !switchModelDialogVisible
    && !usageLimitDialogVisible
    && !resumeChoiceDialogVisible
    && !safeguardPauseDialogVisible
    && !effortChangeDialogVisible
    && !trustFolderPromptVisible
    && !permissionPromptVisible
    && !permissionEditorOpen
    && nativeQuestionPresentation === null;
  const genericNumberedDialog = unrecognizedConfirmationDialogVisible && !securityNotesVisible
    ? resolveGenericSelectionDialog(selectionTail, visibleNumberedDialog, focusedBlock)
    : null;

  const anyDialog =
    nativeQuestionPresentation !== null
    || switchModelDialogVisible
    || usageLimitDialogVisible
    || resumeChoiceDialogVisible
    || safeguardPauseDialogVisible
    || effortChangeDialogVisible
    || unrecognizedConfirmationDialogVisible
    || trustFolderPromptVisible
    || permissionPromptVisible
    || permissionEditorOpen;

  const modeMarker = resolveModeMarker(currentFooter);
  const latestEffort = resolveLatestEffortConfirmation(text);

  const inputBoxInteractive =
    !generating
    && !anyDialog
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
    usageLimitDialogVisible,
    usageLimitWaitVisible,
    visibleNumberedDialog,
    visibleDialogSelection,
    nativeQuestionPresentation,
    resumeChoiceDialogVisible,
    resumeChoiceDialogOptions,
    safeguardPauseDialogVisible,
    safeguardPauseDialogOptions,
    effortChangeDialogVisible,
    unrecognizedConfirmationDialogVisible,
    unrecognizedConfirmationDialog: genericNumberedDialog,
    effortChangeDialogTarget,
    latestEffortConfirmation: latestEffort === null ? null : { kind: latestEffort.kind, level: latestEffort.level },
    keptEffortNoticeCount: Array.from(text.matchAll(EFFORT_KEPT_NOTICE)).length,
    queuedMessageBannerVisible,
    userDraftPresent,
    selectionListVisible: rewindSelectionVisible || SELECTION_CURSOR_ROW.test(text) || (SELECTION_LIST_HINT.test(text) && !hasComposer),
    composerContent,
    shellComposerContent: anyDialog ? null : composerState.shellContent,
    composerCursorRelation: composerState.cursorRelation,
    modeMarker,
    visibleModel: resolveVisibleModel(text),
    visibleEffort: resolveVisibleEffort(text),
  };
}

function hasCapturedClaudeComposer(state: ClaudeScreenState): boolean {
  return state.composerContent !== null;
}

function hasClaudeInteractiveComposer(state: ClaudeScreenState): boolean {
  return state.inputBoxInteractive && hasCapturedClaudeComposer(state);
}

function hasBlockingOverlay(state: ClaudeScreenState, allowDraft = false): boolean {
  return (
    state.generating
    || state.slashPickerOpen
    || (state.composerContent?.startsWith('/') ?? false)
    || state.permissionEditorOpen
    || state.permissionPromptVisible
    || state.trustFolderPromptVisible
    || state.switchModelDialogVisible
    || state.usageLimitDialogVisible
    || state.resumeChoiceDialogVisible
    || state.safeguardPauseDialogVisible
    || state.effortChangeDialogVisible
    || state.unrecognizedConfirmationDialogVisible
    || state.nativeQuestionPresentation !== null
    || state.queuedMessageBannerVisible
    || (!allowDraft && state.userDraftPresent)
    || state.selectionListVisible
  );
}

/**
 * Startup-readiness predicate (D15): the TUI shows a captured interactive composer and is NOT
 * generating, blocked by a dialog/editor, showing a slash command picker, or holding a visible
 * user draft. A mode footer alone is not composer readiness while the TUI redraws its transcript.
 *
 * This is the single shared screen-state owner for both startup readiness and runtime-control safe
 * windows (Section A intent), replacing the readiness bridge's narrow standalone regex which missed
 * boxed composers (`│ > │`) and produced false-negative "not ready" detections that killed live hosts.
 */
export function isClaudeScreenReadyForInput(state: ClaudeScreenState): boolean {
  return hasClaudeInteractiveComposer(state) && !hasBlockingOverlay(state);
}

/** Claude can rewind before first output without writing an interruption record. */
export function isClaudeScreenShowingRewoundPrompt(state: ClaudeScreenState, submittedPrompt: string): boolean {
  return state.userDraftPresent
    && state.composerCursorRelation !== null
    && state.composerContent === submittedPrompt
    && hasClaudeInteractiveComposer(state)
    && !hasBlockingOverlay(state, true)
    && !state.usageLimitWaitVisible;
}

/** Safe to type `/model` / `/effort` and submit only on a clean, interactive composer. */
export function isSafeWindowForSlashControl(state: ClaudeScreenState): boolean {
  return hasClaudeInteractiveComposer(state) && !hasBlockingOverlay(state);
}

/** Escape can cancel the provider's wait; preserve it while an owned draft awaits recovery. */
export function isClaudeUsageLimitWaitBlockingComposerClear(state: ClaudeScreenState): boolean {
  return state.usageLimitWaitVisible && (state.composerContent?.length ?? 0) > 0;
}

/** Safe to send a raw ShiftTab mode-cycle press only on a clean, interactive composer. */
export function isSafeWindowForModeCycle(state: ClaudeScreenState): boolean {
  return hasClaudeInteractiveComposer(state) && !hasBlockingOverlay(state);
}

/**
 * In-flight steer safe-window (D19/D19b): returns the veto reason, or null when the screen is safe
 * to steer a delivered pending prompt. Steering is "inject unless hard-blocked", not "only while
 * generating": while generating, Claude's TUI natively queues typed text and submits it at turn end
 * (probe P-D); on an idle interactive composer, typed text submits as the next message — exactly
 * what a user typing in the attached TUI gets. The queued-message banner does NOT veto: it proves
 * Claude is already queueing typed input. Hard blockers are dialogs/editors/pickers, a visible user
 * draft (text would merge), and screens with no interactive composer at all (unknown/transcript-only
 * /heavy-resume renders) — those fail closed to the deferred path.
 */
export function resolveClaudeScreenInFlightSteerVeto(state: ClaudeScreenState): string | null {
  if (state.nativeQuestionPresentation !== null) return 'native_question';
  if (state.permissionPromptVisible) return 'permission_prompt';
  if (state.trustFolderPromptVisible) return 'trust_prompt';
  if (state.switchModelDialogVisible) return 'switch_model_dialog';
  if (state.usageLimitDialogVisible) return 'usage_limit_dialog';
  if (state.resumeChoiceDialogVisible) return 'resume_choice_dialog';
  if (state.safeguardPauseDialogVisible) return 'safeguard_pause_dialog';
  if (state.effortChangeDialogVisible) return 'effort_change_dialog';
  if (state.unrecognizedConfirmationDialogVisible) return 'unrecognized_confirmation_dialog';
  if (state.permissionEditorOpen) return 'permission_editor';
  if (state.slashPickerOpen || (state.composerContent?.startsWith('/') ?? false)) return 'slash_picker';
  if (state.selectionListVisible) return 'selection_list';
  if (isClaudeUsageLimitWaitBlockingComposerClear(state)) return 'usage_limit_wait';
  if (state.userDraftPresent) return 'user_draft';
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
