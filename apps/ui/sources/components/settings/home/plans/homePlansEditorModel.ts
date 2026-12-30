import type {
  HomePlansEditorPreviewInputV1,
  HomePlansEditorReadV1,
} from '@happier-dev/protocol/home/governance';
import {
  PlanSubscriberCapV1Schema,
  type AccountLimitsV1,
  PlansConfigV1Schema,
  type PlansConfigV1,
} from '@happier-dev/protocol/plans/accountPlanV1';

import {
  planFacts,
  planShortName,
  type PlanFact,
  type PlanFactId,
} from '@/components/plans/planSurfaceCopy';
import { cloudComputerSizeText } from '@/components/settings/machines/managed/managedSizePresentation';
import { t } from '@/text';
import {
  formatWithCachedDateTimeFormatter,
  formatWithCachedNumberFormatter,
  getCachedNumberFormatter,
} from '@/utils/datetime/cachedIntlFormatters';

/**
 * The Home → Plans editor as data: which limits have a row, what each cell holds and says, what a staged draft would
 * send, and what the review compares. The Home decides every value; this module only reads its answer, keeps the
 * person's unsaved edits apart from it, and asks the protocol's own schema whether a typed value can be held at all.
 */

type ReadField = HomePlansEditorReadV1['fields'][number];
export type HomePlansChange = HomePlansEditorPreviewInputV1['changes'][number];
/** What preview and apply take besides the revision and the date. */
export type HomePlansChangeInput = Pick<HomePlansEditorPreviewInputV1, 'changes'>;

/** One unsaved edit of a cell: what was typed, or one of the two values that cannot be typed. */
export type HomePlansDraftEntry =
  | Readonly<{ kind: 'text'; text: string }>
  | Readonly<{ kind: 'noLimit' }>
  | Readonly<{ kind: 'default' }>;

/** The page's unsaved edits, by field path. Nothing here reaches the Home before Apply. */
export type HomePlansDraft = Readonly<{
  /** Reset all is staged: every override returns to its default, under the edits made on top of it. */
  resetAll: boolean;
  entries: Readonly<Record<string, HomePlansDraftEntry>>;
}>;
export const EMPTY_HOME_PLANS_DRAFT: HomePlansDraft = Object.freeze({
  resetAll: false,
  entries: Object.freeze({}),
});

export type HomePlansRowId = PlanFactId | 'subscriberCap' | 'teamSubscriberCap' | 'grace';
/** How a cell's number is typed: a bare count, days with their unit in the field, or bytes edited in GB. */
type FieldKind = 'count' | 'days' | 'storage';

const GIGABYTE = 1_000_000_000;
/**
 * The deployment keys the page names when the Home refuses because of them. The server's feature catalog owns the
 * names (`featureEnvSchema.ts`); no shared export carries them to the UI, and the Home's refusals carry no key.
 */
export const HOME_PLANS_OVERRIDES_ENV_KEY = 'HAPPIER_PLANS__OVERRIDES';
export const HOME_PLANS_CONFIG_ENV_KEY = 'HAPPIER_PLANS__CONFIG';
const GRACE_PATH = 'graceDays';
const SUBSCRIBER_CAP_KEY = 'maxActiveSubscribers' satisfies keyof PlansConfigV1['plans'][number];

/** The page's sections, in reading order; a limit with no plan fact has no row (Hosted Homes are not offered). */
const SECTIONS: readonly Readonly<{
  id: 'storage' | 'runs' | 'alwaysOn' | 'growth';
  rows: readonly PlanFactId[];
}>[] = [
  {
    id: 'storage',
    rows: ['history', 'subagents', 'toolOutputs', 'pins', 'files'],
  },
  { id: 'runs', rows: ['machines', 'agents', 'automationRuns', 'cloudComputers'] },
  {
    id: 'alwaysOn',
    rows: ['servers', 'monitors', 'alwaysOnEvents', 'voice', 'voiceSessions'],
  },
  { id: 'growth', rows: ['analytics', 'crawl', 'searchConsole', 'social'] },
];
/** Rows each section reserves while the Home's limits and available plan columns load. */
export const HOME_PLANS_SECTION_SHAPE: readonly Readonly<{
  id: HomePlansSectionId;
  rows: readonly HomePlansRowId[];
}>[] = [
  ...SECTIONS,
  { id: 'subscriberCaps', rows: ['subscriberCap'] },
  { id: 'teamSubscriberCap', rows: ['teamSubscriberCap'] },
  { id: 'grace', rows: ['grace'] },
];
export type HomePlansSectionId = (typeof SECTIONS)[number]['id'] | 'subscriberCaps' | 'teamSubscriberCap' | 'grace';

export function homePlansSectionHasPlanColumns(id: HomePlansSectionId): boolean {
  return id !== 'grace' && id !== 'teamSubscriberCap';
}

const DAY_ROWS: ReadonlySet<HomePlansRowId> = new Set([
  'history',
  'subagents',
  'toolOutputs',
  'grace',
]);

export function homePlansSectionTitle(id: HomePlansSectionId): string {
  switch (id) {
    case 'storage':
      return t('homeGovernance.plansEditor.sections.storage');
    case 'runs':
      return t('homeGovernance.plansEditor.sections.runs');
    case 'alwaysOn':
      return t('homeGovernance.plansEditor.sections.alwaysOn');
    case 'growth':
      return t('homeGovernance.plansEditor.sections.growth');
    case 'subscriberCaps':
      return t('homeGovernance.plansEditor.subscriberCaps');
    case 'teamSubscriberCap':
      return t('homeGovernance.plansEditor.teamSubscriberCap');
    case 'grace':
      return t('homeGovernance.plansEditor.sections.grace');
  }
}

export function homePlansSectionDescription(
  id: HomePlansSectionId,
): string | undefined {
  switch (id) {
    case 'storage':
      return t('homeGovernance.plansEditor.sections.storageDescription');
    case 'alwaysOn':
      return t('homeGovernance.plansEditor.sections.alwaysOnDescription');
    default:
      return undefined;
  }
}

/** What a row's number counts, under the limit's name. */
function rowSub(id: HomePlansRowId): string {
  switch (id) {
    case 'history':
      return t('homeGovernance.plansEditor.rows.history');
    case 'subagents':
      return t('homeGovernance.plansEditor.rows.subagents');
    case 'toolOutputs':
      return t('homeGovernance.plansEditor.rows.toolOutputs');
    case 'pins':
      return t('homeGovernance.plansEditor.rows.pins');
    case 'files':
      return t('homeGovernance.plansEditor.rows.files');
    case 'machines':
      return t('homeGovernance.plansEditor.rows.machines');
    case 'agents':
      return t('homeGovernance.plansEditor.rows.agents');
    case 'automationRuns':
      return t('homeGovernance.plansEditor.rows.automationRuns');
    case 'cloudComputers':
      return t('cloudComputers.countedAs', { size: cloudComputerSizeText('standard') });
    case 'servers':
      return t('homeGovernance.plansEditor.rows.servers');
    case 'monitors':
      return t('homeGovernance.plansEditor.rows.monitors');
    case 'alwaysOnEvents':
      return t('homeGovernance.plansEditor.rows.alwaysOnEvents');
    case 'voice':
      return t('homeGovernance.plansEditor.rows.voice');
    case 'voiceSessions':
      return t('homeGovernance.plansEditor.rows.voiceSessions');
    case 'analytics':
      return t('homeGovernance.plansEditor.rows.analytics');
    case 'crawl':
      return t('homeGovernance.plansEditor.rows.crawl');
    case 'searchConsole':
      return t('homeGovernance.plansEditor.rows.searchConsole');
    case 'social':
      return t('homeGovernance.plansEditor.rows.social');
    case 'subscriberCap':
    case 'teamSubscriberCap':
      return t('homeGovernance.plansEditor.subscriberCapDescription');
    case 'grace':
      return t('homeGovernance.plansEditor.rows.grace');
  }
}

/** The same localized label reserves space before the value loads and identifies it when it lands. */
export function homePlansRowLabel(rowId: HomePlansRowId, facts: Readonly<Record<PlanFactId, PlanFact>>) {
  let title: string;
  switch (rowId) {
    case 'subscriberCap':
    case 'teamSubscriberCap':
      title = t('homeGovernance.plansEditor.subscriberCap');
      break;
    case 'grace':
      title = t('homeGovernance.plansEditor.graceTitle');
      break;
    default:
      title = facts[rowId].title;
  }
  return { title, sub: rowSub(rowId) };
}

/** One editable field of the Home's answer, with what the page needs to draw and check it. */
export type HomePlansField = Readonly<{
  path: string;
  /** Null for fields outside the personal plan catalog. */
  planId: string | null;
  planName: string | null;
  rowId: HomePlansRowId;
  rowTitle: string;
  kind: FieldKind;
  /** The protocol holds "no limit" for this field (never for a limit the Home spends on). */
  allowsNoLimit: boolean;
  read: ReadField;
  /** The value a waiting change gives this field, when it differs from the one in force. */
  waiting: Readonly<{ value: number | null }> | null;
}>;

export type HomePlansFields = Readonly<{
  columns: readonly Readonly<{ id: string; name: string }>[];
  sections: readonly Readonly<{
    id: HomePlansSectionId;
    rows: readonly Readonly<{
      id: HomePlansRowId;
      title: string;
      sub: string;
      fields: readonly (HomePlansField | null)[];
    }>[];
  }>[];
  /** Every rendered field in the Home's own order: the order changes are sent in. */
  ordered: readonly HomePlansField[];
  overriddenCount: number;
  /** The plan Team seats take their limits from, by its short name. */
  teamPlanName: string | null;
  waiting: Readonly<{
    effectiveAtMs: number;
    fields: readonly HomePlansField[];
  }> | null;
  catalog: PlansConfigV1;
}>;

/** Whether the protocol's own plans schema holds `value` at `path`: the one source of the field rules. */
function canHold(
  catalog: PlansConfigV1,
  path: string,
  rowId: HomePlansRowId,
  value: number | null,
): boolean {
  if (rowId === 'subscriberCap' || rowId === 'teamSubscriberCap')
    return PlanSubscriberCapV1Schema.safeParse(value).success;
  if (path === GRACE_PATH)
    return PlansConfigV1Schema.safeParse({ ...catalog, graceDays: value })
      .success;
  const [, planId, , limit] = path.split('.');
  return PlansConfigV1Schema.safeParse({
    ...catalog,
    plans: catalog.plans.map((plan) =>
      plan.id === planId
        ? { ...plan, limits: { ...plan.limits, [limit!]: value } }
        : plan,
    ),
  }).success;
}

/** The Home's answer as the page's rows. Built once per read; nothing here depends on the draft. */
export function buildHomePlansFields(
  read: HomePlansEditorReadV1,
): HomePlansFields {
  const byPath = new Map(read.fields.map((field) => [field.path, field]));
  const scheduled = read.scheduled
    ? new Map(
        read.scheduled.fields.map((field) => [
          field.path,
          field.effectiveValue,
        ]),
      )
    : null;
  const facts = planFacts();
  const columns = read.catalog.plans.map((plan) => ({
    id: plan.id,
    name: planShortName(plan.name),
  }));
  const describe = (
    path: string,
    planId: string | null,
    planName: string | null,
    rowId: HomePlansRowId,
    rowTitle: string,
  ): HomePlansField | null => {
    const field = byPath.get(path);
    if (!field) return null;
    const waitingValue = scheduled?.get(path);
    return {
      path,
      planId,
      planName,
      rowId,
      rowTitle,
      kind:
        rowId === 'grace' ? 'days' : rowId === 'files' ? 'storage' : 'count',
      allowsNoLimit: canHold(read.catalog, path, rowId, null),
      read: field,
      waiting:
        waitingValue !== undefined && waitingValue !== field.effectiveValue
          ? { value: waitingValue }
          : null,
    };
  };
  const sections: HomePlansFields['sections'][number][] = [];
  for (const section of SECTIONS) {
    const rows = section.rows.flatMap((rowId) => {
      const fact = facts[rowId];
      const label = homePlansRowLabel(rowId, facts);
      const fields = columns.map((column) =>
        describe(
          `plans.${column.id}.limits.${fact.limit}`,
          column.id,
          column.name,
          rowId,
          label.title,
        ),
      );
      return fields.some((field) => field !== null)
        ? [{ id: rowId, ...label, fields }]
        : [];
    });
    if (rows.length > 0) sections.push({ id: section.id, rows });
  }
  const subscriberLabel = homePlansRowLabel('subscriberCap', facts);
  const subscriberFields = columns.map((column) =>
    describe(`plans.${column.id}.${SUBSCRIBER_CAP_KEY}`, column.id, column.name, 'subscriberCap', subscriberLabel.title),
  );
  if (subscriberFields.some((field) => field !== null)) {
    sections.push({
      id: 'subscriberCaps',
      rows: [{ id: 'subscriberCap', ...subscriberLabel, fields: subscriberFields }],
    });
  }
  const standalone = [
    { rowId: 'teamSubscriberCap', path: `teams.${SUBSCRIBER_CAP_KEY}` },
    { rowId: 'grace', path: GRACE_PATH },
  ] as const;
  for (const { rowId, path } of standalone) {
    const label = homePlansRowLabel(rowId, facts);
    const field = describe(path, null, null, rowId, label.title);
    if (field) sections.push({ id: rowId, rows: [{ id: rowId, ...label, fields: [field] }] });
  }
  const rendered = new Set(
    sections
      .flatMap((section) => section.rows.flatMap((row) => row.fields))
      .filter((field): field is HomePlansField => field !== null),
  );
  const byRenderedPath = new Map(
    [...rendered].map((field) => [field.path, field]),
  );
  const ordered = read.fields.flatMap(
    (field) => byRenderedPath.get(field.path) ?? [],
  );
  const teamPlanId = read.catalog.teams?.limitsFromPlanId ?? null;
  const waitingFields = ordered.filter((field) => field.waiting !== null);
  return {
    columns,
    sections,
    ordered,
    overriddenCount: ordered.filter((field) => field.read.isOverridden).length,
    teamPlanName:
      columns.find((column) => column.id === teamPlanId)?.name ?? null,
    waiting:
      read.scheduled && waitingFields.length > 0
        ? {
            effectiveAtMs: Date.parse(read.scheduled.effectiveAt),
            fields: waitingFields,
          }
        : null,
    catalog: read.catalog,
  };
}

const STORAGE_NUMBER_OPTIONS: Intl.NumberFormatOptions = Object.freeze({
  maximumFractionDigits: 3,
});
const localeSeparatorsCache = new Map<
  string,
  Readonly<{ group: string; decimal: string }>
>();

function getLocaleSeparators(
  locale: string | undefined,
): Readonly<{ group: string; decimal: string }> {
  const key = locale ?? '';
  const cached = localeSeparatorsCache.get(key);
  if (cached) return cached;
  let group = ',';
  let decimal = '.';
  for (const part of getCachedNumberFormatter(locale).formatToParts(12345.6)) {
    if (part.type === 'group') group = part.value;
    else if (part.type === 'decimal') decimal = part.value;
  }
  const entry = Object.freeze({ group, decimal });
  if (localeSeparatorsCache.size >= 32) {
    const oldest = localeSeparatorsCache.keys().next().value;
    if (oldest !== undefined) localeSeparatorsCache.delete(oldest);
  }
  localeSeparatorsCache.set(key, entry);
  return entry;
}

function groupSeparator(locale: string | undefined): string {
  return getLocaleSeparators(locale).group;
}

function decimalSeparator(locale: string | undefined): string {
  return getLocaleSeparators(locale).decimal;
}

/** A field's number as it stands in the field: grouped, storage in GB. Null has no number. */
function formatFieldNumber(
  value: number,
  kind: FieldKind,
  locale: string | undefined,
): string {
  return kind === 'storage'
    ? formatWithCachedNumberFormatter(
        value / GIGABYTE,
        locale,
        STORAGE_NUMBER_OPTIONS,
      )
    : formatWithCachedNumberFormatter(value, locale);
}

/** What was typed, as the Home's unit; null when it is not a number the field can mean. */
function parseFieldText(
  text: string,
  kind: FieldKind,
  locale: string | undefined,
): number | null {
  const compact = text
    .replace(/[\s  ]/g, '')
    .split(groupSeparator(locale))
    .join('');
  if (kind === 'storage') {
    const normal = compact.replace(decimalSeparator(locale), '.');
    if (!/^\d+(\.\d+)?$/.test(normal)) return null;
    const bytes = Math.round(Number(normal) * GIGABYTE);
    return Number.isSafeInteger(bytes) ? bytes : null;
  }
  if (!/^\d+$/.test(compact)) return null;
  const value = Number(compact);
  return Number.isSafeInteger(value) ? value : null;
}

/** The unit a field carries beside its number (the two values that are not bare counts). */
export function homePlansFieldUnit(
  kind: FieldKind,
  value: number | null,
): string | null {
  if (value === null) return null;
  if (kind === 'storage') return t('homeGovernance.plansEditor.gigabytesUnit');
  if (kind === 'days')
    return t('homeGovernance.plansEditor.daysUnit', { count: value });
  return null;
}

/** A value on a cell's meta line: the field's number with the unit the field itself shows ("5 GB", "90 days", "100"). */
function fieldWords(
  field: HomePlansField,
  value: number | null,
  locale: string | undefined,
): string {
  if (value === null) return t('planSurface.noLimit');
  const unit = homePlansFieldUnit(field.kind, value);
  const number = formatFieldNumber(value, field.kind, locale);
  return unit ? `${number} ${unit}` : number;
}

/** A value said away from its row (the review, the waiting notice): retention in days, storage in GB. */
function limitWords(
  field: HomePlansField,
  value: number | null,
  locale: string | undefined,
): string {
  if (value === null) return t('planSurface.noLimit');
  if (DAY_ROWS.has(field.rowId)) return t('planSurface.days', { count: value });
  return fieldWords(field, value, locale);
}

/** A day as the Home means it: `effectiveAt` starts at 00:00 UTC, so the date is read in UTC. */
export function formatHomePlansDay(
  epochMs: number,
  locale: string | undefined,
  form: 'long' | 'short' = 'long',
): string {
  return formatWithCachedDateTimeFormatter(
    epochMs,
    locale,
    form === 'long'
      ? { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }
      : { day: 'numeric', month: 'short', timeZone: 'UTC' },
  );
}

/** The instant a picked day (`YYYY-MM-DD`) starts for the Home: 00:00 UTC. Null when the text is not a real day. */
export function parseHomePlansDay(text: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const value = new Date(Date.UTC(year, month - 1, day));
  return value.getUTCFullYear() === year && value.getUTCMonth() === month - 1 && value.getUTCDate() === day
    ? value.getTime()
    : null;
}

export type HomePlansCellState =
  | 'default'
  | 'overridden'
  | 'edited'
  | 'pendingReset'
  | 'invalid';

/** One cell as drawn: what its field holds, how it differs from what is in force, and what it would send. */
export type HomePlansCell = Readonly<{
  field: HomePlansField;
  state: HomePlansCellState;
  /** The entered value; empty while the field follows its default. */
  text: string;
  /** The field holds the words "No limit" rather than a number. */
  textIsNoLimit: boolean;
  /** The default the empty field stands for. */
  placeholder: string;
  unit: string | null;
  /** One line under the field; `error` is the only one that blocks the review. */
  meta:
    | Readonly<{ kind: 'none' }>
    | Readonly<{ kind: 'error' | 'was' | 'waiting'; text: string }>
    | Readonly<{ kind: 'default'; text: string }>;
  /** What "Default" in the cell's menu returns it to. */
  defaultWords: string;
  change: HomePlansChange | null;
}>;

type Target =
  | Readonly<{ follow: true }>
  | Readonly<{ follow: false; value: number | null }>;
const FOLLOW: Target = Object.freeze({ follow: true });
const same = (a: Target, b: Target) =>
  a.follow ? b.follow : !b.follow && a.value === b.value;

export function resolveHomePlansCell(
  fields: HomePlansFields,
  field: HomePlansField,
  draft: HomePlansDraft,
  locale: string | undefined,
): HomePlansCell {
  const { read } = field;
  const fallback = read.protocolDefault;
  const live: Target = read.isOverridden
    ? { follow: false, value: read.overrideValue ?? null }
    : FOLLOW;
  const baseline = draft.resetAll ? FOLLOW : live;
  const entry = draft.entries[field.path];
  const valueTarget = (value: number | null): Target =>
    value === fallback ? FOLLOW : { follow: false, value };

  let target: Target = baseline;
  let error: string | null = null;
  if (entry?.kind === 'default') target = FOLLOW;
  else if (entry?.kind === 'noLimit') target = valueTarget(null);
  else if (entry?.kind === 'text') {
    if (entry.text.trim() === '') target = FOLLOW;
    else {
      const parsed = parseFieldText(entry.text, field.kind, locale);
      if (parsed === null)
        error = t('homeGovernance.plansEditor.errors.wholeNumber');
      // Only what the protocol positively cannot hold is refused here; anything else is the Home's to decide.
      else if (parsed === 0 && !canHold(fields.catalog, field.path, field.rowId, 0))
        error = t('homeGovernance.plansEditor.errors.atLeastOneDay');
      else target = valueTarget(parsed);
    }
  }

  const targetValue = target.follow ? fallback : target.value;
  const liveValue = live.follow ? fallback : live.value;
  const state: HomePlansCellState = error
    ? 'invalid'
    : same(target, live)
      ? read.isOverridden
        ? 'overridden'
        : 'default'
      : target.follow
        ? 'pendingReset'
        : 'edited';
  const textIsNoLimit =
    entry?.kind !== 'text' && !target.follow && target.value === null;
  const text =
    entry?.kind === 'text'
      ? entry.text
      : target.follow
        ? ''
        : target.value === null
          ? t('planSurface.noLimit')
          : formatFieldNumber(target.value, field.kind, locale);
  const change: HomePlansChange | null =
    error || same(target, baseline)
      ? null
      : target.follow
        ? { path: field.path, reset: true }
        : { path: field.path, value: target.value };
  const meta: HomePlansCell['meta'] = error
    ? { kind: 'error', text: error }
    : state === 'edited' || state === 'pendingReset'
      ? {
          kind: 'was',
          text: t('homeGovernance.plansEditor.cell.was', {
            value: fieldWords(field, liveValue, locale),
          }),
        }
      : field.waiting
        ? {
            kind: 'waiting',
            text: t('homeGovernance.plansEditor.cell.from', {
              value: fieldWords(field, field.waiting.value, locale),
              date: formatHomePlansDay(
                fields.waiting!.effectiveAtMs,
                locale,
                'short',
              ),
            }),
          }
        : state === 'overridden'
          ? {
              kind: 'default',
              text: t('homeGovernance.plansEditor.cell.default', {
                value: fieldWords(field, fallback, locale),
              }),
            }
          : { kind: 'none' };
  return {
    field,
    state,
    text,
    textIsNoLimit,
    placeholder:
      fallback === null
        ? t('planSurface.noLimit')
        : formatFieldNumber(fallback, field.kind, locale),
    unit: homePlansFieldUnit(field.kind, error ? null : targetValue),
    meta,
    defaultWords: fieldWords(field, fallback, locale),
    change,
  };
}

/** A text draft once the field is left: gone when it changes nothing, otherwise written as the page writes numbers. */
export function settleHomePlansDraftEntry(
  fields: HomePlansFields,
  field: HomePlansField,
  draft: HomePlansDraft,
  locale: string | undefined,
): HomePlansDraft {
  const entry = draft.entries[field.path];
  if (entry?.kind !== 'text') return draft;
  const cell = resolveHomePlansCell(fields, field, draft, locale);
  if (cell.state === 'invalid') return draft;
  const { [field.path]: _settled, ...rest } = draft.entries;
  if (cell.change === null) return { ...draft, entries: rest };
  const parsed = parseFieldText(entry.text, field.kind, locale);
  return parsed === null
    ? { ...draft, entries: { ...rest, [field.path]: { kind: 'default' } } }
    : {
        ...draft,
        entries: {
          ...rest,
          [field.path]: {
            kind: 'text',
            text: formatFieldNumber(parsed, field.kind, locale),
          },
        },
      };
}

/**
 * What the draft would send: one change per moved field, in the Home's own order. A staged Reset all sends a reset for
 * each override the page shows, never the Home's full reset: that one would also clear overrides no row shows.
 */
export function homePlansChangeInput(
  fields: HomePlansFields,
  draft: HomePlansDraft,
  locale: string | undefined,
): HomePlansChangeInput {
  return {
    changes: fields.ordered.flatMap((field) => {
      const cell = resolveHomePlansCell(fields, field, draft, locale);
      return cell.state === 'pendingReset'
        ? { path: field.path, reset: true as const }
        : cell.state === 'edited' && cell.change
          ? cell.change
          : [];
    }),
  };
}

export type HomePlansStaged = Readonly<{
  /** Limits that would differ from the ones in force. */
  count: number;
  /** Only Reset all is staged, with no edit on top of it. */
  resetAllOnly: boolean;
  /** Where the changes are: plan names, then the grace section when its days change. */
  places: readonly string[];
  invalid: Readonly<{ count: number; first: string }> | null;
  /** How many cells of each plan differ from their default or carry an unsaved edit. */
  notDefaultByPlan: ReadonlyMap<string, number>;
}>;

/** A field named away from its row, including its scope. */
function fieldLabel(field: HomePlansField): string {
  if (field.rowId === 'teamSubscriberCap') return homePlansSectionTitle('teamSubscriberCap');
  return field.planName === null
    ? field.rowTitle
    : t('homeGovernance.plansEditor.limitOnPlan', {
        limit: field.rowTitle,
        plan: field.planName,
      });
}

export function summarizeHomePlansDraft(
  fields: HomePlansFields,
  draft: HomePlansDraft,
  locale: string | undefined,
): HomePlansStaged {
  const cells = fields.ordered.map((field) =>
    resolveHomePlansCell(fields, field, draft, locale),
  );
  const moved = cells.filter(
    (cell) => cell.state === 'edited' || cell.state === 'pendingReset',
  );
  const invalid = cells.filter((cell) => cell.state === 'invalid');
  const planNames = fields.columns
    .filter((column) => moved.some((cell) => cell.field.planId === column.id))
    .map((column) => column.name);
  const notDefaultByPlan = new Map<string, number>();
  for (const cell of cells) {
    if (cell.field.planId === null || cell.state === 'default') continue;
    notDefaultByPlan.set(
      cell.field.planId,
      (notDefaultByPlan.get(cell.field.planId) ?? 0) + 1,
    );
  }
  return {
    count: moved.length,
    resetAllOnly:
      draft.resetAll &&
      moved.every((cell) => cell.state === 'pendingReset') &&
      invalid.length === 0,
    places: [
      ...planNames,
      ...(['teamSubscriberCap', 'grace'] as const).flatMap((rowId) =>
        moved.some((cell) => cell.field.rowId === rowId) ? [homePlansSectionTitle(rowId)] : [],
      ),
    ],
    invalid:
      invalid.length > 0
        ? { count: invalid.length, first: fieldLabel(invalid[0]!.field) }
        : null,
    notDefaultByPlan,
  };
}

export type HomePlansReviewLine = Readonly<{
  rowId: HomePlansRowId;
  label: string;
  now: string;
  next: string;
}>;
/** What the review sheet compares, from the draft alone. */
export type HomePlansReview = Readonly<{
  input: HomePlansChangeInput;
  count: number;
  plans: readonly Readonly<{
    planId: string;
    name: string;
    lines: readonly HomePlansReviewLine[];
  }>[];
  teamCap: HomePlansReviewLine | null;
  grace: HomePlansReviewLine | null;
}>;

export function buildHomePlansReview(
  fields: HomePlansFields,
  draft: HomePlansDraft,
  locale: string | undefined,
  candidate: PlansConfigV1 | null = null,
): HomePlansReview {
  const facts = planFacts();
  const lines = fields.ordered.flatMap((field) => {
    const cell = resolveHomePlansCell(fields, field, draft, locale);
    if (cell.state !== 'edited' && cell.state !== 'pendingReset') return [];
    const { read } = field;
    const now = read.isOverridden
      ? (read.overrideValue ?? null)
      : read.protocolDefault;
    const plan = candidate?.plans.find(({ id }) => id === field.planId);
    const limits: Partial<AccountLimitsV1> | undefined = plan?.limits;
    // The Home's own answer once it is there (it applies its ceiling); until then, or without one, what was typed.
    const next = candidate ? (
      field.rowId === 'grace' ? candidate.graceDays
        : field.rowId === 'teamSubscriberCap' ? candidate.teams?.maxActiveSubscribers ?? null
        : field.rowId === 'subscriberCap' ? plan?.maxActiveSubscribers ?? null
        : limits?.[facts[field.rowId].limit] ?? null
    ) : cell.change && 'value' in cell.change ? cell.change.value : read.protocolDefault;
    return [
      {
        field,
        line: {
          rowId: field.rowId,
          label: field.rowId === 'grace'
            ? t('homeGovernance.plansEditor.review.graceKey')
            : field.rowId === 'subscriberCap' || field.rowId === 'teamSubscriberCap'
              ? field.rowTitle
              : facts[field.rowId].key,
          now: limitWords(field, now, locale),
          next: limitWords(field, next, locale),
        } satisfies HomePlansReviewLine,
      },
    ];
  });
  return {
    input: homePlansChangeInput(fields, draft, locale),
    count: lines.length,
    plans: fields.columns
      .map((column) => ({
        planId: column.id,
        name: column.name,
        lines: lines
          .filter((entry) => entry.field.planId === column.id)
          .map((entry) => entry.line),
      }))
      .filter((plan) => plan.lines.length > 0),
    teamCap: lines.find((entry) => entry.field.rowId === 'teamSubscriberCap')?.line ?? null,
    grace: lines.find((entry) => entry.field.rowId === 'grace')?.line ?? null,
  };
}

/** A waiting change's limits, one line each: which limit, and from what to what. */
export function homePlansWaitingPoints(
  fields: HomePlansFields,
  locale: string | undefined,
): readonly string[] {
  return (fields.waiting?.fields ?? []).map((field) =>
    t('homeGovernance.plansEditor.waiting.point', {
      limit: fieldLabel(field),
      from: fieldWords(field, field.read.effectiveValue, locale),
      to: limitWords(field, field.waiting!.value, locale),
    }),
  );
}
