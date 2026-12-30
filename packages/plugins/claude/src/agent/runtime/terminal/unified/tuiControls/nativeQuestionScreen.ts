import stringWidth from 'string-width';
import { summarizeAgentRequestQuestions } from '@happier-dev/plugin-sdk/sessions';

import { isClaudeNativePreviewQuestion } from '../../../../permissions/askUserQuestion.js';

import { isClaudeNativeDialogScrollIndicator, readClaudeNativeDialogScreenLines } from './nativeScreenCapture.js';

export type ClaudeNativeQuestionPresentation = Readonly<{
  kind: 'question' | 'review';
  /** Null when the terminal viewport clips off the native tab row. */
  tabs: readonly Readonly<{ header: string; answered: boolean }>[] | null;
  question: string | null;
  multiSelect: boolean;
  advance: Readonly<{ kind: 'next' | 'submit'; focused: boolean }> | null;
  /** Ordinals of the visible window and the entire choice list, including any freeform row. */
  firstOptionIndex: number;
  optionCount: number;
  /** Index within the visible window, or null when the freeform row is absent or hidden. */
  freeformIndex: number | null;
  notes: 'none' | 'draft' | 'editing';
  options: readonly Readonly<{ label: string; focused: boolean; checked: boolean | null; continuationLines?: readonly string[] }>[];
  /** The review heading and earlier answers are above the viewport. */
  reviewClipped: boolean;
  reviewAnswers: readonly ClaudeNativeQuestionReviewAnswer[];
}>;

type ClaudeNativeQuestionReviewAnswer = Readonly<({ question: string } | { header: string }) & { answer: string }>;

const FOCUS = '[>›❯]';
const ROW = new RegExp(`^\\s*(${FOCUS})?\\s*(\\d+)\\.(?:\\s+(.+?))?\\s*$`, 'u');
const FOLDED_ROW = /^\s*[\u2191\u2193](?=\s+\d+\.)/u;
const HIDDEN_OPTIONS = /^\s*\+([1-9]\d*) more options?$/u;
const ADVANCE_ROW = new RegExp(`^\\s*(${FOCUS})?\\s+(Next|Submit)$`, 'u');
const REVIEW_SUBMIT_ROW = new RegExp(`^\\s*${FOCUS}?\\s*1\\. Submit answers$`, 'u');
const RULE = /^[\s\u2500\u2501]+$/u;
const HEADER = /^\s*(?:\u2190\s+)?[\u2610\u2612]\s+.+?\s*$/u;
const HINT = /^Enter to select \u00B7 (?:\u2191\/\u2193 to navigate|Tab\/Arrow keys to navigate)(?: \u00B7 n to add notes)?(?: \u00B7 Tab to switch questions)?(?: \u00B7 ctrl\+g to edit in .+)? \u00B7 Esc to cancel$/u;
const COMPACT_HEADER = /^\s*Ask(?: \u00B7 | {2,})(\S.*)$/u;
const COMPACT_HINT = /^\u2191\/\u2193 to navigate \u00B7 (?:\u2190\/\u2192 to switch \u00B7 )?(?:enter to (?:select|confirm|submit)|space to toggle)(?: \u00B7 ctrl\+g to edit in .+)? \u00B7 esc to cancel$/iu;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

function clipDialogLine(line: string, width: number): string {
  if (stringWidth(line) <= width) return line;
  let column = 0;
  for (const { segment, index } of graphemes.segment(line)) {
    column += stringWidth(segment);
    if (column > width) return line.slice(0, index);
  }
  return line;
}

function normalized(value: string): string {
  return value.trim().replace(/\s+/gu, ' ');
}

function matchesRenderedLines(lines: readonly string[], expected: string, allowDescription = false): boolean {
  let text = '';
  for (let index = 0; index < lines.length; index += 1) {
    const next = lines[index]!;
    // Reconstruct only the known provider text: a soft break can occur at a space
    // or inside an unspaced word. Descriptions begin after the complete option label.
    text += expected.startsWith(text + next) ? next : ` ${next}`;
    if (text === expected) return allowDescription || index === lines.length - 1;
    if (!expected.startsWith(text)) return false;
  }
  return false;
}

/** One display-text identity for question recognition, navigation and review. */
export function matchesClaudeNativeQuestionText(actual: string, expected: string): boolean {
  return matchesRenderedLines(actual.split('\n').map(normalized).filter(Boolean), normalized(expected));
}

function matchesOptionLabel(option: ClaudeNativeQuestionPresentation['options'][number], expected: string): boolean {
  return matchesRenderedLines([option.label, ...(option.continuationLines ?? []).map((line) => line.trim())], expected, true);
}

function matchesQuestionHeading(presentation: ClaudeNativeQuestionPresentation, expected: string): boolean {
  if (presentation.tabs !== null) return matchesClaudeNativeQuestionText(presentation.question ?? '', expected);
  const lines = (presentation.question ?? '').split('\n').map(normalized).filter(Boolean);
  const first = lines[0];
  if (!first) return false;
  const text = normalized(expected);
  // The viewport may start in the middle of the question. Match its complete visible
  // suffix, preserving the same word-wrap rules used for full headings and choices.
  for (let start = text.indexOf(first); start >= 0; start = text.indexOf(first, start + 1)) {
    if (matchesRenderedLines(lines, text.slice(start))) return true;
  }
  return false;
}

/** Native question forms characterized against real Claude Code tmux captures, including the compact Ask layout from 2.1.339. */
export function parseClaudeNativeQuestionScreen(rawText: string): ClaudeNativeQuestionPresentation | null {
  let lines = readClaudeNativeDialogScreenLines(rawText);
  let compactHintStart = lines.length - 1;
  while (compactHintStart >= 0 && !lines[compactHintStart]!.trimStart().startsWith('↑/↓ to navigate')) {
    compactHintStart -= 1;
  }
  const compactFooter = compactHintStart >= 0
    && COMPACT_HINT.test(lines.slice(compactHintStart).map((line) => line.trim()).filter(Boolean).join(' '));
  let headerIndex = -1;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (compactFooter ? COMPACT_HEADER.test(lines[index]!) : HEADER.test(lines[index]!)) { headerIndex = index; break; }
  }
  const boundary = /^([\u2500\u2501]+)(?:\s.*)?$/u.exec(lines[headerIndex - 1] ?? '')
    ?? lines.map((line) => /^([\u2500\u2501]+)(?:\s.*)?$/u.exec(line)).reverse().find((match) => match !== null);
  // Claude's split view can place unrelated content beside its dialog. Crop to
  // the native rule before deciding which dialog rows are blank or continued.
  if (boundary) {
    const width = boundary[1]!.length;
    lines = lines.map((line, index) => index >= headerIndex ? clipDialogLine(line, width).trimEnd() : line);
  }
  let bodyStart = headerIndex + 1;
  const multiple = lines[headerIndex]?.trimStart().startsWith('←') ?? false;
  if (multiple) {
    // Each native tab wraps within its own column, independently of its neighbours.
    while (bodyStart < lines.length && lines[bodyStart]!.trim()) bodyStart += 1;
  }
  const reviewHeading = lines.slice(bodyStart).find((line) => line.trim().length > 0)?.trim() === 'Review your answers';
  const contentEnd = compactFooter ? compactHintStart : lines.length;
  const tail = lines.slice(0, contentEnd).filter((line) => line.trim().length > 0).slice(-2);
  const reviewControls = REVIEW_SUBMIT_ROW.test(tail[0] ?? '') && /^\s*[>\u203A\u276F]?\s*2\. Cancel$/u.test(tail[1] ?? '');
  const reviewClipped = headerIndex < 0 && !reviewHeading && reviewControls;
  const review = reviewHeading || (compactFooter && reviewControls) || reviewClipped;
  if (!boundary && !review && !compactFooter) return null;
  const header = lines[headerIndex] ?? '';
  let tabs: ClaudeNativeQuestionPresentation['tabs'] = null;
  const compactHeader = compactFooter ? COMPACT_HEADER.exec(header)?.[1] : undefined;
  if (compactHeader !== undefined) {
    const single = header.trimStart().startsWith('Ask · ');
    const captions = single ? [compactHeader] : compactHeader.split(/ {3,}/u);
    if (!single && captions.pop() !== 'Submit') return null;
    tabs = captions.map((caption) => ({ header: caption.replace(/ \u2714$/u, ''), answered: caption.endsWith(' ✔') }));
    if (tabs.length === 0) return null;
  } else if (multiple) {
    if (!/\u2192\s*$/u.test(header)) return null;
    const markers = [...header.matchAll(/[\u2610\u2612\u2714]/gu)];
    if (markers.length < 2 || markers.at(-1)?.[0] !== '✔' || markers.slice(0, -1).some((match) => match[0] === '✔')) return null;
    // The checkbox has one leading cell of padding; wrapped text resumes there.
    const columns = [...markers.map((match) => stringWidth(header.slice(0, match.index)) - 1), stringWidth(header.slice(0, header.lastIndexOf('→')))];
    const captions = markers.map((_, index) => lines.slice(headerIndex, bodyStart).map((line, row) => {
      const start = columns[index]! + (row === 0 ? 2 : 0);
      return clipDialogLine(line, columns[index + 1]!).slice(clipDialogLine(line, start).length).trim();
    }).filter(Boolean).join('\n'));
    if (!matchesClaudeNativeQuestionText(captions.at(-1) ?? '', 'Submit')) return null;
    tabs = markers.slice(0, -1).map((match, index) => ({ header: captions[index]!, answered: match[0] === '☒' }));
  } else if (headerIndex >= 0) {
    tabs = [...header.matchAll(/([\u2610\u2612])\s+([^\u2610\u2612]+?)(?=\s+[\u2610\u2612]|$)/gu)]
      .map((match) => ({ header: match[2]!.trim(), answered: match[1] === '☒' }));
  }
  if (!compactFooter && tabs && (tabs.length === 0 || (!multiple && tabs.length !== 1))) return null;
  const body = lines.slice(bodyStart, contentEnd);
  while (compactFooter && body.at(-1)?.trim() === '') body.pop();
  const hiddenOptions = compactHeader !== undefined && !review ? HIDDEN_OPTIONS.exec(body.at(-1) ?? '') : null;
  if (hiddenOptions) body.pop();
  // Scroll indicators can occupy the same column as the focus marker.
  const readRow = (line: string) => ROW.exec(hiddenOptions ? line.replace(FOLDED_ROW, (marker) => ' '.repeat(marker.length)) : line);
  // Review answers are arbitrary text and may themselves contain numbered controls.
  const first = review
    ? body.reduce((last, line, index) => REVIEW_SUBMIT_ROW.test(line) ? index : last, -1)
    : body.findIndex((line) => readRow(line) !== null);
  if (first < 0) return null;
  // A preview is a second column inside the native dialog, not part of an option.
  // Restrict clipping to the choices: the question and footer still span the dialog.
  const box = / {2,}\u250C\u2500+\u2510\s*$/u.exec(body[first]!);
  const previewColumn = !review && box ? stringWidth(body[first]!.slice(0, box.index + box[0].indexOf('┌'))) : null;
  let notes: ClaudeNativeQuestionPresentation['notes'] = 'none';
  if (previewColumn !== null) {
    const end = body.findIndex((line, index) => index > first && RULE.test(line) && line.trim().length > 0);
    if (end < 0) return null;
    const rightColumn = body.slice(first, end).map((line) => line.slice(clipDialogLine(line, previewColumn).length).trim());
    const notesStart = rightColumn.findIndex((line) => line.startsWith('Notes: '));
    if (notesStart < 0) return null;
    // Notes can wrap or contain explicit newlines, even after placeholder-shaped text.
    if (rightColumn.slice(notesStart).filter(Boolean).join('\n') !== 'Notes: press n to add notes') notes = 'draft';
    for (let index = first; index < end; index += 1) body[index] = clipDialogLine(body[index]!, previewColumn).trimEnd();
  }

  // The compact prompt indents its decoration by two spaces. Review answers can contain a literal gutter character.
  const headingGutter = compactFooter && !review ? /^( {0,2})\u2502/u : /^( ?)\u2502/u;
  const heading = body.slice(0, first).map((line) => line.replace(headingGutter, '$1 ')).filter((line) => line.trim().length > 0);
  const options: { label: string; focused: boolean; checked: boolean | null; continuationLines: string[] }[] = [];
  let labelColumn = 0;
  let advance: ClaudeNativeQuestionPresentation['advance'] = null;
  let multiSelect = false;
  const firstOptionIndex = hiddenOptions ? Number(readRow(body[first]!)?.[2]) - 1 : 0;
  let lastNumber = firstOptionIndex;
  let optionsEnd = first;
  for (let index = first; index < body.length; index += 1) {
    const line = body[index]!;
    if (RULE.test(line) || line.trim() === '') {
      optionsEnd = index;
      if (RULE.test(line)) break;
      if (!review && options.length > 0) options[options.length - 1]!.continuationLines.push('');
      continue;
    }
    if (options.length > 0 && line.startsWith(' '.repeat(labelColumn))) {
      options[options.length - 1]!.continuationLines.push(line.slice(labelColumn));
      optionsEnd = index + 1;
      continue;
    }
    const match = readRow(line);
    const advanceRow = !review && multiSelect ? ADVANCE_ROW.exec(line) : null;
    if (match) {
      if (Number(match[2]) !== lastNumber + 1) return null;
      lastNumber += 1;
      let label = match[3] ?? '';
      labelColumn = match[3] === undefined ? line.length + 1 : line.length - label.length;
      const checkbox = /^\[([ \u2714\u2713xX])\](?:\s+(.*))?$/u.exec(label);
      let checked: boolean | null = null;
      if (checkbox) {
        multiSelect = true;
        checked = checkbox[1] !== ' ';
        label = checkbox[2] ?? '';
        labelColumn += 4;
      } else if (/ \u2714$/u.test(label)) {
        checked = true;
        label = label.slice(0, -2);
      }
      if (previewColumn !== null) labelColumn -= 1;
      options.push({ label, focused: Boolean(match[1]), checked, continuationLines: [] });
    } else if (advanceRow && (advanceRow[2] === 'Next' || compactFooter)) {
      if (advance) return null;
      advance = { kind: advanceRow[2] === 'Submit' ? 'submit' : 'next', focused: Boolean(advanceRow[1]) };
    } else if (!/^\s+\S/u.test(line) || new RegExp(`^\\s*${FOCUS}`, 'u').test(line)) {
      return null;
    }
    optionsEnd = index + 1;
  }
  const optionCount = options.length + Number(hiddenOptions?.[1] ?? 0);
  if (firstOptionIndex < 0 || lastNumber > optionCount) return null;
  const freeformIndex = !review && previewColumn === null && lastNumber === optionCount ? options.length - 1 : null;
  if (options.filter((option) => option.focused).length + Number(advance?.focused ?? false) !== 1) return null;
  const reviewAnswers: ClaudeNativeQuestionReviewAnswer[] = [];
  if (review && (options.length !== 2 || options[0]?.label !== 'Submit answers' || options[1]?.label !== 'Cancel'
      || body.slice(optionsEnd).some((line) => line.trim()))) return null;
  if (review && compactFooter) {
    if (tabs?.length === 1) return null;
    for (const line of heading) {
      const entry = /^\s*(.+?): {2,}(\S.*)$/u.exec(line);
      if (entry) {
        reviewAnswers.push({ header: entry[1]!, answer: entry[2]! });
      } else {
        const previous = reviewAnswers.at(-1);
        if (!previous || !/^\s{3,}\S/u.test(line)) return null;
        reviewAnswers[reviewAnswers.length - 1] = { ...previous, answer: `${previous.answer}\n${line.trim()}` };
      }
    }
    if (reviewAnswers.length === 0) return null;
  } else if (review) {
    if (tabs && !multiple) return null;
    const firstEntry = reviewClipped ? heading.findIndex((line) => /^\s*\u25CF\s+/u.test(line)) : 1;
    // Only the top viewport fragment may be missing. Never skip an entry in the middle.
    if (reviewClipped && (firstEntry < 0 || heading.slice(0, firstEntry).some((line) => !/^\s{3,}\S/u.test(line)))) return null;
    const entries = heading.slice(firstEntry);
    // Claude can omit this prose. Indented copies belong to an answer.
    if (entries.at(-1) === 'Ready to submit your answers?') entries.pop();
    const incomplete = entries[0]?.trim() === '⚠ You have not answered all questions';
    if (incomplete) entries.shift();
    for (let index = 0; index < entries.length;) {
      const question = /^\s*\u25CF\s+(.+)$/u.exec(entries[index] ?? '');
      if (!question) return null;
      const questionLines = [question[1]!];
      index += 1;
      while (index < entries.length && /^\s{3,}\S/u.test(entries[index]!) && !/^\s*\u2192/u.test(entries[index]!)) {
        questionLines.push(entries[index]!.trim());
        index += 1;
      }
      const answer = /^\s*\u2192(?: (.*))?$/u.exec(entries[index] ?? '');
      if (!answer) return null;
      index += 1;
      const continuation: string[] = [];
      while (index < entries.length && entries[index]!.startsWith('   ') && !/^\s*\u25CF/u.test(entries[index]!)) {
        continuation.push(entries[index]!.slice(3));
        index += 1;
      }
      reviewAnswers.push({ question: questionLines.join('\n'), answer: [answer[1] ?? '', ...continuation].join('\n') });
    }
    if (tabs) {
      if (reviewAnswers.length !== tabs.filter((tab) => tab.answered).length) return null;
      if (incomplete !== (reviewAnswers.length < tabs.length)) return null;
    } else if (incomplete) return null;
  } else {
    if ((heading.length === 0 && tabs !== null) || options.length === 0) return null;
    const footer = body.slice(optionsEnd).filter((line) => line.trim().length > 0);
    if (compactFooter) {
      if (footer.length > 0 || previewColumn !== null) return null;
    } else {
      const hintStart = isClaudeNativeDialogScrollIndicator(footer[2]) ? 3 : 2;
      const hint = footer.slice(hintStart).map((line) => line.trim()).join(' ');
      if (footer.length < 3 || !RULE.test(footer[0]!) || !(previewColumn !== null ? /^\s+Chat about this$/u : /^\s*\d+\. Chat about this$/u).test(footer[1]!) || !HINT.test(hint)) return null;
      // The editor owns navigation even when its text equals the idle notes hint.
      if (previewColumn !== null && hint.includes(' · ctrl+g to edit in ')) notes = 'editing';
    }
    if (multiSelect && options.some((option) => option.checked === null)) return null;
    if (freeformIndex !== null) {
      const freeform = options[freeformIndex]!;
      const continuation = freeform.continuationLines;
      if (continuation.length > 0) freeform.label = [freeform.label, ...continuation].join('\n');
    }
  }
  return { kind: review ? 'review' : 'question', tabs, question: review || heading.length === 0 ? null : heading.map((line) => line.trim()).join('\n'), multiSelect, advance, firstOptionIndex, optionCount, freeformIndex, notes, options, reviewClipped, reviewAnswers };
}

/** One page identity for publication and navigation, independent of selection progress. */
export function resolveClaudeNativeQuestionScreen(
  presentation: ClaudeNativeQuestionPresentation,
  questions: readonly unknown[],
  editingQuestionIndex?: number,
): Readonly<{ kind: 'question'; questionIndex: number }> | Readonly<{ kind: 'review' }> | null {
  const summary = summarizeAgentRequestQuestions(questions);
  if (summary.length !== questions.length) return null;
  const tabs = presentation.tabs;
  if (tabs && (summary.length !== tabs.length || !summary.every((question, index) => {
    const caption = tabs[index]!.header;
    const header = question.header ?? '';
    // Claude abbreviates inactive tabs at narrow widths. The visible question and
    // complete choices identify the current native page.
    return matchesClaudeNativeQuestionText(caption, header)
      || caption.endsWith('…') && normalized(header).startsWith(normalized(caption.slice(0, -1)));
  }))) return null;
  if (presentation.kind === 'review') {
    const usesHeaders = presentation.reviewAnswers.some((entry) => 'header' in entry);
    // Compact reviews list every question by header, including unanswered questions.
    const reviewed = tabs && !usesHeaders ? summary.filter((_, index) => tabs[index]!.answered) : summary;
    const offset = presentation.reviewClipped ? reviewed.length - presentation.reviewAnswers.length : 0;
    const matches = offset >= 0 && presentation.reviewAnswers.length === reviewed.length - offset
      && reviewed.slice(offset).every((question, index) => {
        const entry = presentation.reviewAnswers[index]!;
        return 'header' in entry
          ? matchesClaudeNativeQuestionText(entry.header, question.header ?? '')
          : matchesClaudeNativeQuestionText(entry.question, question.question ?? '');
      });
    return matches ? { kind: 'review' } : null;
  }
  const matches = summary.flatMap((question, questionIndex) => {
    const hasFreeformRow = !isClaudeNativePreviewQuestion(questions[questionIndex]!);
    const folded = presentation.optionCount !== presentation.options.length;
    return (question.selection === 'multiple') === presentation.multiSelect
      && (folded ? hasFreeformRow : (presentation.freeformIndex !== null) === hasFreeformRow)
      && presentation.optionCount === question.choices.length + Number(hasFreeformRow)
      && presentation.options.every((option, visibleIndex) => {
        const choice = question.choices[presentation.firstOptionIndex + visibleIndex];
        return !choice || matchesOptionLabel(option, choice.label);
      })
      // Only the answer operation that identified this page and still sees its own draft
      // can retain its identity after typing scrolls the entire heading out of view.
      && (presentation.question === null && tabs === null
        ? questionIndex === editingQuestionIndex
        : matchesQuestionHeading(presentation, question.question ?? '')) ? [questionIndex] : [];
  });
  return matches.length === 1 ? { kind: 'question', questionIndex: matches[0]! } : null;
}

export function matchesClaudeNativeQuestionScreen(
  presentation: ClaudeNativeQuestionPresentation,
  questions: readonly unknown[],
): boolean {
  return resolveClaudeNativeQuestionScreen(presentation, questions) !== null;
}
