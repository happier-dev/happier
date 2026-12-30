import type { HomeWidgetActionOffer, HomeWidgetPendingAction } from '@/activity/actions/homeWidgetActionOffer';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveAppUrlScheme } from '@/utils/url/appScheme';

export const homeWidgetKinds = ['workflow', 'sessions', 'triage', 'reviews', 'usage', 'status', 'metric'] as const;
export type HomeWidgetKind = typeof homeWidgetKinds[number];
export const homeWidgetListRowLimit = 6;

const kinds: ReadonlySet<string> = new Set(homeWidgetKinds);
const entityId = /^[a-f0-9]{64}$/;
const placementId = /^[A-Za-z0-9_-]{1,64}$/;

export type HomeWidgetPlacement = Readonly<{
    id: string;
    kind: HomeWidgetKind;
    entityId: string;
    showSensitive: boolean;
}>;

/** The extension replaces the entire inventory using an atomic write. */
export function parseHomeWidgetConfigurations(contents: string | null): readonly HomeWidgetPlacement[] | null {
    if (contents === null) return [];
    let value: unknown;
    try {
        value = JSON.parse(contents);
    } catch {
        return null;
    }
    if (!value || typeof value !== 'object' || !('v' in value) || value.v !== 1
        || !('placements' in value) || !Array.isArray(value.placements)) return null;
    const placements = new Map<string, HomeWidgetPlacement>();
    for (const entry of value.placements as readonly unknown[]) {
        if (!entry || typeof entry !== 'object'
            || !('id' in entry) || typeof entry.id !== 'string' || !placementId.test(entry.id)
            || !('kind' in entry) || typeof entry.kind !== 'string' || !kinds.has(entry.kind)
            || !('entityId' in entry) || typeof entry.entityId !== 'string' || !entityId.test(entry.entityId)
            || !('showSensitive' in entry) || typeof entry.showSensitive !== 'boolean') return null;
        const placement = { id: entry.id, kind: entry.kind as HomeWidgetKind, entityId: entry.entityId, showSensitive: entry.showSensitive };
        const previous = placements.get(placement.id);
        if (previous && (previous.kind !== placement.kind || previous.entityId !== placement.entityId
            || previous.showSensitive !== placement.showSensitive)) return null;
        placements.set(placement.id, placement);
    }
    return [...placements.values()];
}

export type HomeWidgetUnit =
    | Readonly<{ kind: 'count' | 'duration' | 'bytes' | 'percent' }>
    | Readonly<{ kind: 'currency'; code: string }>
    | Readonly<{ kind: 'rate'; per: 's' | 'min' | 'h' }>;
export type HomeWidgetState = 'ok' | 'stale' | 'unreachable' | 'noAccess' | 'deleted' | 'empty' | 'signedOut';
export type HomeWidgetGlyph = 'arrow.triangle.branch' | 'terminal' | 'tray' | 'checkmark.seal' | 'checkmark.circle'
    | 'chart.bar' | 'waveform.path.ecg' | 'chart.xyaxis.line';
type Point = Readonly<{ t: number; v: number | null }>;
type Comparison = Readonly<{ value: number; label: string }>;
type RailStep = Readonly<{
    name?: string;
    state: 'done' | 'running' | 'waiting' | 'failed' | 'skipped' | 'pending';
    startedAt?: number;
    endedAt?: number;
}>;
type RowState = 'ok' | 'running' | 'waiting' | 'failed' | 'unknown';
type ListRow = Readonly<{ state: RowState; title: string; whisper?: string; since: number; needsYou?: boolean; share?: number }>;
type Meter = Readonly<{ used: number; limit: number; start: number; resetAt: number }>;
type Window = Readonly<{ start: number; end: number; label: string }>;

export type HomeWidgetTemplateData =
    | Readonly<{ template: 'figure'; value: number | null; compare?: Comparison; better?: 'up' | 'down' | 'none' }>
    | Readonly<{ template: 'line'; shape: 'level' | 'cumulative'; points: readonly Point[]; compare?: readonly Point[];
        limits?: readonly Readonly<{ v: number; label: string }>[]; hourlyWeek?: boolean }>
    | Readonly<{ template: 'line'; shape: 'level' | 'cumulative';
        rows: readonly Readonly<{ label: string; value: number | null; points: readonly Point[] }>[] }>
    | Readonly<{ template: 'bars'; buckets: readonly Point[]; partial?: boolean; value?: number; compare?: Comparison }>
    | Readonly<{ template: 'meter'; meter: Meter; rows?: readonly (Meter & Readonly<{ label: string }>)[] }>
    | Readonly<{ template: 'steps'; steps: readonly RailStep[]; total?: number; fraction?: number; startedAt?: number }>
    | Readonly<{ template: 'status'; status: RowState; detail: string; since: number;
        history?: readonly Readonly<{ t: number; state: 'ok' | 'failed' | 'running' | 'none' }>[] }>
    | Readonly<{ template: 'list'; count: Readonly<{ exact: number }> | Readonly<{ atLeast: number; coverage: string }>;
        reachable?: number; rows: readonly ListRow[] }>;

/** Facts from admitted app readers, with the source's preview ceiling already applied. */
export type HomeWidgetSubject = Readonly<{
    kind: HomeWidgetKind;
    id: string;
    agentId?: string;
    title: string;
    subtitle: string;
    source: string;
    glyph: HomeWidgetGlyph;
    recency: number;
    state: HomeWidgetState;
    privacy: 'status_only' | 'title_only' | 'include_preview';
    actionOffers?: readonly HomeWidgetActionOffer[];
    workflowDecision?: Readonly<{ scope: ServerAccountScope; runId: string; kind: 'hold' | 'failure'; invocationId?: string; observedAt: number }>;
    openRoute?: string;
    unit: HomeWidgetUnit;
    window: Window;
    data: HomeWidgetTemplateData;
    needsYou?: Readonly<{ question?: string; since: number }>;
    sensitive?: boolean;
    lineTotals?: Readonly<{ value: number | null; compare: number | null }>;
    /** The source's forecast where it owns the pace. Null means the owner cannot project it. */
    pace?: number | null;
    priorPeriods?: readonly number[];
}>;

const clip = (value: string, length: number): string => Array.from(value).slice(0, length).join('');
const finite = (value: number | null): number | null => value !== null && Number.isFinite(value) ? value : null;
const numberOrZero = (value: number): number => finite(value) ?? 0;

function projectPoints(points: readonly Point[], limit: number, nonnegative = false): Point[] {
    return points.slice(-limit).map(({ t, v }) => ({
        t: numberOrZero(t), v: nonnegative && v !== null && v < 0 ? null : finite(v),
    }));
}

function projectComparison(compare: Comparison | undefined, showTitles: boolean): { compare?: Comparison } {
    return compare && Number.isFinite(compare.value)
        ? { compare: { value: compare.value, label: showTitles ? clip(compare.label, 16) : '' } } : {};
}

function projectMeter({ used, limit, start, resetAt }: Meter): Meter {
    return { used: numberOrZero(used), limit: numberOrZero(limit), start: numberOrZero(start), resetAt: numberOrZero(resetAt) };
}

function projectTemplate(data: HomeWidgetTemplateData, showTitles: boolean, showPreview: boolean): HomeWidgetTemplateData {
    const { template } = data;
    switch (template) {
        case 'figure':
            return { template, value: finite(data.value), ...projectComparison(data.compare, showTitles), better: data.better };
        case 'line': {
            if ('rows' in data) return {
                template, shape: data.shape, rows: data.rows.slice(0, 6).map(({ label, value, points }) =>
                    ({ label: showTitles ? clip(label, 12) : '', value: finite(value), points: projectPoints(points, 60) })),
            };
            const limit = data.hourlyWeek ? 168 : 60;
            return {
                template, shape: data.shape, points: projectPoints(data.points, limit),
                compare: data.compare && projectPoints(data.compare, limit),
                limits: data.limits?.slice(0, 2).map(({ v, label }) => ({ v: numberOrZero(v), label: showTitles ? clip(label, 14) : '' })),
                hourlyWeek: data.hourlyWeek,
            };
        }
        case 'bars':
            return { template, buckets: projectPoints(data.buckets, 31, true), partial: data.partial,
                value: data.value !== undefined && Number.isFinite(data.value) ? data.value : undefined, ...projectComparison(data.compare, showTitles) };
        case 'meter':
            return { template, meter: projectMeter(data.meter),
                rows: data.rows?.slice(0, 3).map(row => ({ ...projectMeter(row), label: showTitles ? clip(row.label, 12) : '' })) };
        case 'steps':
            return {
                template, steps: data.steps.slice(0, 12).map(({ name, state, startedAt, endedAt }) => ({
                    name: showTitles && name !== undefined ? clip(name, 12) : undefined, state,
                    startedAt: startedAt === undefined ? undefined : numberOrZero(startedAt),
                    endedAt: endedAt === undefined ? undefined : numberOrZero(endedAt),
                })),
                total: data.total === undefined ? undefined : numberOrZero(data.total),
                fraction: data.fraction === undefined ? undefined : numberOrZero(data.fraction),
                startedAt: data.startedAt === undefined ? undefined : numberOrZero(data.startedAt),
            };
        case 'status':
            return { template, status: data.status, detail: showTitles ? clip(data.detail, 40) : '', since: numberOrZero(data.since),
                history: data.history?.slice(-90).map(({ t, state }) => ({ t: numberOrZero(t), state })) };
        case 'list':
            return {
                template, count: 'exact' in data.count ? { exact: numberOrZero(data.count.exact) }
                    : { atLeast: numberOrZero(data.count.atLeast), coverage: clip(data.count.coverage, 40) },
                ...(data.reachable === undefined ? {} : { reachable: numberOrZero(data.reachable) }),
                rows: data.rows.slice(0, homeWidgetListRowLimit).map(({ state, title, whisper, since, needsYou, share }) => ({
                    state, title: showTitles ? clip(title, 40) : '',
                    whisper: showPreview && whisper !== undefined ? clip(whisper, 40) : undefined,
                    since: numberOrZero(since), needsYou, share: share === undefined ? undefined : numberOrZero(share),
                })),
            };
    }
}

export function readHomeWidgetQuietUntil(contents: string | null, subject: string, now: number): number | undefined {
    if (!contents) return undefined;
    let value: unknown;
    try { value = JSON.parse(contents); } catch { return undefined; }
    if (value && typeof value === 'object' && 'subject' in value && value.subject === subject
        && 'quietUntil' in value && typeof value.quietUntil === 'number'
        && Number.isFinite(value.quietUntil) && value.quietUntil > now) return value.quietUntil;
    return undefined;
}

export function projectHomeWidgetEntity(subject: HomeWidgetSubject, quietUntil?: number) {
    return {
        id: subject.id, title: clip(subject.title, 24), subtitle: clip(subject.subtitle, 40),
        ...(subject.agentId !== undefined && { agentId: subject.agentId }),
        kind: subject.kind, needsYou: subject.needsYou !== undefined && quietUntil === undefined, recency: numberOrZero(subject.recency),
    };
}

function projectUsualRange(priorPeriods: readonly number[]) {
    let count = 0;
    let low = Infinity;
    let high = -Infinity;
    for (const value of priorPeriods) {
        if (!Number.isFinite(value)) continue;
        count += 1;
        low = Math.min(low, value);
        high = Math.max(high, value);
    }
    return count >= 8 ? { low, high } : undefined;
}

export function projectHomeWidgetSnapshot(subject: HomeWidgetSubject, showSensitive: boolean,
    quietUntil?: number, pendingAction?: HomeWidgetPendingAction) {
    const showTitles = subject.privacy !== 'status_only';
    const showPreview = subject.privacy === 'include_preview';
    const data = projectTemplate(subject.data, showTitles, showPreview);
    const { window, needsYou } = subject;
    const value = data.template === 'line' ? subject.lineTotals?.value
        : data.template === 'meter' ? data.meter.used
        : data.template === 'figure' || data.template === 'bars' ? data.value : undefined;
    const compare = data.template === 'line' ? subject.lineTotals?.compare
        : data.template === 'figure' || data.template === 'bars' ? data.compare?.value : undefined;
    const absolute = value != null && compare != null ? finite(value - compare) : null;
    const elapsed = subject.recency - window.start;
    const duration = window.end - window.start;
    const unit = subject.unit.kind === 'currency'
        ? { kind: subject.unit.kind, code: /^[A-Z]{3}$/.test(subject.unit.code) ? subject.unit.code : '' }
        : subject.unit.kind === 'rate' ? { kind: subject.unit.kind, per: subject.unit.per } : { kind: subject.unit.kind };
    const failure = showPreview && pendingAction ? projectHomeWidgetFailure(pendingAction) : undefined;
    const canDecide = showPreview && subject.state === 'ok';
    const canQuiet = canDecide && (needsYou !== undefined || subject.actionOffers?.length);
    const actions = canDecide ? subject.actionOffers ?? [] : [];
    return {
        v: 1 as const,
        template: data.template,
        title: showTitles ? clip(subject.title, 24) : '',
        source: clip(subject.source, 28),
        glyph: subject.glyph,
        unit,
        window: { start: numberOrZero(window.start), end: numberOrZero(window.end), label: clip(window.label, 16) },
        asOf: numberOrZero(subject.recency),
        state: subject.state,
        sensitive: !showSensitive && (subject.sensitive === true || subject.unit.kind === 'currency'),
        privacy: subject.privacy,
        ...(actions.length || canQuiet || failure ? {
            decisionsAllowed: true as const,
            actions: [...actions.map(({ kind, target }) => ({ kind, target })),
                ...(canQuiet ? [{ kind: 'laterToday' as const, target: subject.id }] : [])],
        } : {}),
        quietUntil,
        pendingAction: failure,
        openUrl: subject.openRoute ? `${resolveAppUrlScheme()}://${subject.openRoute}` : undefined,
        route: subject.id,
        needsYou: needsYou && {
            question: showPreview && needsYou.question !== undefined ? clip(needsYou.question, 60) : undefined,
            since: numberOrZero(needsYou.since),
        },
        delta: absolute !== null && compare != null ? {
            absolute, percent: compare === 0 ? null : finite(100 * absolute / Math.abs(compare)),
        } : undefined,
        pace: subject.pace !== undefined ? finite(subject.pace) ?? undefined
            : value != null && elapsed > 0 && elapsed < duration ? finite(value * (duration / elapsed)) ?? undefined : undefined,
        usual: subject.priorPeriods && projectUsualRange(subject.priorPeriods),
        data,
    };
}

function projectHomeWidgetFailure({ phase, errorCode, target, fallback }: HomeWidgetPendingAction) {
    return { phase, errorCode, target, fallback };
}

export function projectMissingHomeWidgetSnapshot(pendingAction: HomeWidgetPendingAction, showSensitive: boolean) {
    return {
        v: 1, route: pendingAction.tap.subject, showSensitive, privacy: 'include_preview', state: 'ok',
        template: 'figure', data: { template: 'figure', value: null },
        decisionsAllowed: true, pendingAction: projectHomeWidgetFailure(pendingAction),
    };
}
