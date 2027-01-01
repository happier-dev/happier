import { ActionPolicyOutputSchemas } from '@happier-dev/protocol/actions/actionPolicyActionFamily';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewFindingsApplyResultV1Schema } from '@happier-dev/protocol/reviews/reviewApplyV1';
import { ReviewGetResponseV1Schema, type ReviewListItemV1 } from '@happier-dev/protocol/reviews/reviewListV1';
import { ScmPullRequestOpenOrReuseResponseSchema } from '@happier-dev/protocol/scm/pullRequests';
import { reviewStateLabel } from '@/components/reviews/list/reviewStateLabel';
import type { TechnicalDetailsLine } from '@/components/ui/lists/TechnicalDetailsDisclosure';
import { t } from '@/text';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { describeRecordedReadingCode } from '@/components/experiments/experimentReadingProblem';
import { readWorkflowSessionContext } from './workflowSessionContextReading';
import { formatWorkflowFieldLabel, formatWorkflowLoopOutcome } from './workflowValuePresentation';

/** One label/value line of a result read as words (lab `run-A_completed` Final output). */
export type WorkflowResultReadingRow = Readonly<{
  key: string;
  label: string;
  text: string;
  href?: string;
}>;

type JsonObject = Readonly<Record<string, JsonValue>>;

function isObject(value: JsonValue | undefined): value is JsonObject {
  return (
    value !== undefined &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  );
}

/**
 * A for-each item's or parallel branch's entry in its container's result: `{ index | branchId, status,
 * results: { <step>: value } }`. Its keys are execution bookkeeping, never something to show.
 */
function readContainerEntry(
  value: JsonValue,
): Readonly<{ label: string; results: JsonObject }> | null {
  if (
    !isObject(value) ||
    typeof value.status !== 'string' ||
    !isObject(value.results)
  )
    return null;
  if (typeof value.index === 'number')
    return {
      label: t('workflows.run.resultItem', { n: value.index + 1 }),
      results: value.results,
    };
  if (typeof value.branchId === 'string')
    return {
      label: formatWorkflowFieldLabel(value.branchId),
      results: value.results,
    };
  return null;
}

/** The keys a paged list carries beside its items: where the next page starts, never something to show. */
const PAGE_CURSOR_KEYS: ReadonlySet<string> = new Set(['cursor', 'nextCursor']);

/**
 * A paged list (`{ items, cursor }`, as list Actions answer) reads as its items: an empty page reads as an
 * empty list, and the cursor is pagination plumbing. Anything else reads as itself.
 */
function readListPage(value: JsonValue, fieldTitles?: Readonly<Record<string, string | undefined>>): JsonValue {
  if (!isObject(value) || !Array.isArray(value.items)) return value;
  return Object.keys(value).every((key) => (key === 'items' || PAGE_CURSOR_KEYS.has(key))
    && (fieldTitles === undefined || !Object.hasOwn(fieldTitles, key)))
    ? value.items
    : value;
}

/** A list of words or numbers reads as one value; a list holding records does not. */
function isFlatValue(value: JsonValue): boolean {
  if (value === null || typeof value !== 'object') return true;
  return Array.isArray(value) && value.every((item) => item === null || typeof item !== 'object');
}

const isCode = (value: JsonValue | undefined): value is string => typeof value === 'string' && /^[a-z][\w.:-]*$/u.test(value);

/** A record with words of its own: a Session's context, or a reading that gave no number. `null` where its fields say it. */
function readRecordWords(value: JsonValue): string | null {
  if (!isObject(value)) return null;
  const context = readWorkflowSessionContext(value);
  if (context !== null) {
    return [context.goal, ...context.turns, context.note].filter((part) => part !== null).join(' · ') || t('workflows.page.inspector.none');
  }
  return value.kind === 'unavailable' && isCode(value.reason) ? describeRecordedReadingCode(value.reason) : null;
}

/** An answer nobody could give keeps its reason as a code beside its state. */
function readFieldValue(record: JsonValue, name: string, field: JsonValue): JsonValue {
  return name === 'reason' && isObject(record) && record.status === 'not_known' && isCode(field) ? describeRecordedReadingCode(field) : field;
}

/**
 * A value that cannot read as one line: a record holding another record or a list of records, or a list of
 * records. A flat record ("Fixed: 491 · Reopened: 9") still reads as its one line.
 */
export function holdsNestedRecord(input: JsonValue): boolean {
  const value = readListPage(input);
  if (Array.isArray(value)) return !isFlatValue(value);
  if (!isObject(value) || readRecordWords(value) !== null) return false;
  return Object.values(value).some((nested) => !isFlatValue(nested));
}

/**
 * A structured result's nested records (a producer's own ids, hashes, timestamps and states) as the reference
 * lines of its Technical details: one exact value per line under its path ("Writers · Web · Service id"), never
 * joined into one paragraph. Empty when every field reads as words in `readWorkflowResultRows`.
 */
export function readWorkflowResultTechnicalLines(
  input: JsonValue,
  fieldTitles?: Readonly<Record<string, string | undefined>>,
): readonly TechnicalDetailsLine[] {
  const value = readListPage(input, fieldTitles);
  if (!isObject(value) || readKnownResultRows(value, fieldTitles) !== null) return [];
  return Object.entries(value).flatMap(([name, field]) => holdsNestedRecord(field)
    ? readWorkflowNestedValueLines(field, [fieldTitles?.[name] ?? formatWorkflowFieldLabel(name)]) : []);
}

/** One exact value per line under its path, however deep the record goes. */
export function readWorkflowNestedValueLines(root: JsonValue, rootPath: readonly string[]): readonly TechnicalDetailsLine[] {
  const lines: TechnicalDetailsLine[] = [];
  const walk = (nested: JsonValue, path: readonly string[]): void => {
    const page = readListPage(nested);
    if (isFlatValue(page) || (Array.isArray(page) && page.length === 0)) {
      lines.push({ key: path.join('\u0000'), label: path.join(' · '), value: readWorkflowValueText(page) });
      return;
    }
    if (Array.isArray(page)) {
      page.forEach((item, position) => walk(item, [...path, t('workflows.run.resultItem', { n: position + 1 })]));
      return;
    }
    if (!isObject(page)) return;
    const entries = Object.entries(page);
    if (entries.length === 0 || readRecordWords(page) !== null) {
      lines.push({ key: path.join('\u0000'), label: path.join(' · '), value: readWorkflowValueText(page) });
      return;
    }
    for (const [name, field] of entries) walk(readFieldValue(page, name, field), [...path, formatWorkflowFieldLabel(name)]);
  };
  walk(root, rootPath);
  return lines;
}

/** A value as one line of words: names for keys, "Yes"/"No", items joined; never a serialization. */
export function readWorkflowValueText(input: JsonValue): string {
  const value = readListPage(input);
  // A field that came back blank says so, like an empty list, instead of a label over nothing.
  if (typeof value === 'string') return value.trim().length === 0 ? t('workflows.page.inspector.none') : value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return t(value ? 'common.yes' : 'common.no');
  if (value === null) return t('workflows.page.inspector.none');
  if (Array.isArray(value))
    return value.length === 0
      ? t('workflows.page.inspector.none')
      : value.map(readWorkflowValueText).join(', ');
  const words = formatWorkflowLoopOutcome(value) ?? readRecordWords(value);
  if (words !== null) return words;
  const entries = Object.entries(value);
  if (entries.length === 0) return t('workflows.page.inspector.none');
  return entries
    .map(
      ([name, nested]) =>
        `${formatWorkflowFieldLabel(name)}: ${readWorkflowValueText(readFieldValue(value, name, nested))}`,
    )
    .join(' · ');
}

/** One step's answer reads as itself; several read as "Step: answer". */
function readResults(results: JsonObject): string {
  const entries = Object.entries(results);
  if (entries.length === 0) return t('workflows.page.inspector.none');
  if (entries.length === 1) return readWorkflowValueText(entries[0]![1]);
  return entries
    .map(
      ([step, answer]) =>
        `${formatWorkflowFieldLabel(step)}: ${readWorkflowValueText(answer)}`,
    )
    .join('\n');
}

function readReviewResultRows(review: ReviewListItemV1): readonly WorkflowResultReadingRow[] {
  const rows = [
    { key: 'state', label: formatWorkflowFieldLabel('state'), text: reviewStateLabel(review.state) },
    { key: 'round', label: formatWorkflowFieldLabel('round'), text: String(review.currentRoundOrdinal) },
    { key: 'findings', label: formatWorkflowFieldLabel('findings'),
      text: t('reviewWalkthrough.detail.findingsCount', { count: review.counts.total }) },
  ];
  for (const key of ['startedAt', 'finishedAt'] as const) {
    const timestamp = review[key];
    if (timestamp === null) continue;
    const text = formatWithCachedDateTimeFormatter(timestamp, undefined, { dateStyle: 'medium', timeStyle: 'short' });
    rows.push({ key, label: formatWorkflowFieldLabel(key), text });
  }
  return rows;
}

/** A result whose shape is a known answer (a Review, an Action policy) reads by that answer's own rows. */
function readKnownResultRows(
  value: JsonObject,
  fieldTitles?: Readonly<Record<string, string | undefined>>,
): readonly WorkflowResultReadingRow[] | null {
  if (value.success === true && value.pullRequest !== undefined) {
    const response = ScmPullRequestOpenOrReuseResponseSchema.safeParse(value);
    if (response.success && response.data.success && response.data.pullRequest) {
      const { pullRequest, outcome } = response.data;
      const rows: WorkflowResultReadingRow[] = [{
        key: 'pullRequest',
        label: fieldTitles?.pullRequest ?? formatWorkflowFieldLabel('pullRequest'),
        text: pullRequest.title,
        href: pullRequest.url,
      }];
      if (outcome?.kind === 'effect_applied_with_warning' && outcome.message) {
        rows.push({ key: 'warning', label: t('common.warning'), text: outcome.message });
      }
      return rows;
    }
  }
  if (value.review !== undefined && value.human !== undefined) {
    const review = ReviewGetResponseV1Schema.safeParse(value);
    if (review.success) return readReviewResultRows(review.data.review);
  }
  // Fix found no accepted finding.
  if (value.status === 'unchanged' && Array.isArray(value.commentIds) && ReviewFindingsApplyResultV1Schema.safeParse(value).success) {
    return [{ key: 'status', label: formatWorkflowFieldLabel('status'), text: t('reviewWalkthrough.detail.applyUnchanged') }];
  }
  if (Array.isArray(value.profiles)) {
    const policy = ActionPolicyOutputSchemas['actions.policy.get'].safeParse(value);
    if (policy.success && 'profiles' in policy.data) {
      return [{
        key: 'profiles',
        label: fieldTitles?.profiles ?? formatWorkflowFieldLabel('profiles'),
        text: readWorkflowValueText(policy.data.profiles.map(({ profile }) => profile.name)),
      }];
    }
  }
  return null;
}

/** Whether a result is one of the answers with rows of its own, which nothing else splits up. */
export function isKnownWorkflowResult(value: JsonValue): boolean {
  return isObject(value) && readKnownResultRows(value) !== null;
}

/**
 * A structured result as label/value rows: an object by its fields, a list one row per item (a for-each
 * or parallel result by its item or branch). `null` for a scalar, which reads as itself. Field labels come
 * from the contract's titles first; the raw value stays available behind Copy.
 */
export function readWorkflowResultRows(
  input: JsonValue,
  fieldTitles?: Readonly<Record<string, string | undefined>>,
  blockKind?: WorkflowProgressEnvelopeV1['blockKind'],
): readonly WorkflowResultReadingRow[] | null {
  const value = readListPage(input, fieldTitles);
  if (Array.isArray(value)) {
    if (value.length === 0) return null;
    return value.map((item, position) => {
      const container = blockKind === 'loop' || blockKind === 'parallel' ? readContainerEntry(item) : null;
      return container !== null
        ? {
            key: String(position),
            label: container.label,
            text: readResults(container.results),
          }
        : {
            key: String(position),
            label: t('workflows.run.resultItem', { n: position + 1 }),
            text: readWorkflowValueText(item),
          };
    });
  }
  if (!isObject(value) || readRecordWords(value) !== null) return null;
  const known = readKnownResultRows(value, fieldTitles);
  if (known !== null) return known;
  // Authored fields in declaration order, then any additional published values.
  const names = [
    ...new Set([...Object.keys(fieldTitles ?? {}), ...Object.keys(value)]),
  ].filter((name) => Object.hasOwn(value, name));
  if (names.length === 0) return null;
  // A field holding records of records is read in Technical details, one line per value (`readWorkflowResultTechnicalLines`).
  return names.filter((name) => !holdsNestedRecord(value[name]!)).map((name) => ({
    key: name,
    label: fieldTitles?.[name] ?? formatWorkflowFieldLabel(name),
    text: readWorkflowValueText(readFieldValue(value, name, value[name]!)),
  }));
}
