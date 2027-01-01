import { missingEventName } from './catalogArrivalHistory.js';
import { comparisonMeasures, estimateValue, evidenceThrough, versionCohortDayMs, type VersionCohortRow, type VersionComparisonQuery,
    type ScopedVersionComparisonQuery, type VersionMeasure } from './versionComparison.js';

type Dialect = {
    scope: string;
    arrivalScope: string;
    bind(value: string | number): string;
    day(timestamp: string): string;
    firstValue(field: string, window: string): string;
    matches(step: NonNullable<VersionMeasure['step']>, index: number): string;
    numericProperty(key: string): string;
};
type RawRow = Omit<VersionCohortRow, 'measures'> & Record<`${'n' | 'sum' | 'sq' | 'missing'}${number}`, number>
    & Record<`unversioned${number}`, number>;


export function versionContextScope(input: ScopedVersionComparisonQuery, bind: Dialect['bind'],
    field: (name: string, type: 'text' | 'int') => string): string {
    if ('flag' in input) {
        const { key, firstRevision, lastRevision } = input.flag;
        return `${field('kind', 'text')} = 'flag' AND ${field('key', 'text')} = ${bind(key)}
            AND ${field('revision', 'int')} BETWEEN ${bind(firstRevision)} AND ${bind(lastRevision)}
            AND ${field('visitorId', 'text')} != ''`;
    }
    return `${field('testId', 'text')} = ${bind(input.testId)} AND ${field('round', 'int')} = ${bind(input.round)}
        AND ${field('allocationRevision', 'int')} = ${bind(input.allocationRevision)}`;
}
const afterAssignment = 'sampleAt >= assignedAt AND contextVersion = assignedVersion';

function isCountMeasure(measure: VersionMeasure): measure is Extract<VersionMeasure, { kind: 'rate' | 'frequency' }> {
    return measure.kind === 'rate' || measure.kind === 'frequency';
}

function visitorMeasures(measures: readonly VersionMeasure[], dialect: Dialect, flag = false) {
    const columns = measures.flatMap((measure, i) => {
        const inWindow = `${afterAssignment} AND sampleAt < assignedAt + ${dialect.bind(measure.windowMs)}`;
        const matchStep = (step: NonNullable<VersionMeasure['step']>, index = i) =>
            `${inWindow} AND (${dialect.matches(step, index)})`;
        const countMatches = (match: string) => `SUM(CASE WHEN ${match} THEN 1 ELSE 0 END)`;
        if (isCountMeasure(measure)) {
            const count = countMatches(matchStep(measure.step));
            const missing = matchStep({
                event: missingEventName, propertyFilter: { key: 'event', value: measure.step.event },
            }, measures.length + i);
            return [`${count} AS value${i}`, `MAX(CASE WHEN ${missing} THEN 1 ELSE 0 END) AS absent${i}`];
        }
        const { step, valueProperty } = measure;
        if (step === null || valueProperty === null) return [`NULLIF(0.0, 0.0) AS value${i}`, `1 AS absent${i}`];
        const match = matchStep(step);
        const count = countMatches(match);
        const sample = `CASE WHEN ${match} THEN ${dialect.numericProperty(valueProperty)} ELSE NULL END`;
        const value = measure.kind === 'amount' ? `COALESCE(SUM(${sample}), 0)`
            : `${{ mean: 'AVG', minimum: 'MIN', maximum: 'MAX' }[measure.summary]}(${sample})`;
        // A qualifying event missing its value is unknown. A visitor without a latency measurement is also unknown.
        const missing = `COUNT(${sample}) < ${count}${measure.kind === 'latency' ? ` OR COUNT(${sample}) = 0` : ''}`;
        return [`CASE WHEN ${missing} THEN NULL ELSE ${value} END AS value${i}`,
            `CASE WHEN ${missing} THEN 1 ELSE 0 END AS absent${i}`];
    });
    // Resolve each version across the entire read before splitting it into days or segments.
    // A qualifying arrival (2) outranks a missing report (1), even below a rate's minimum.
    const resolved = measures.flatMap((measure, i) => {
        if (!isCountMeasure(measure)) return [];
        const counted = `${flag ? 'seen = 1 AND ' : ''}value${i} > 0`;
        return [`CASE WHEN MAX(CASE WHEN ${counted} THEN 2 WHEN absent${i} > 0 THEN 1 ELSE 0 END)
            OVER (PARTITION BY assignedVersion) = 1 THEN 1 ELSE 0 END AS unmeasured${i}`];
    });
    return {
        columns,
        resolution: resolved.length ? `, measured AS (SELECT *, ${resolved.join(', ')} FROM perVisitor)` : '',
        from: resolved.length ? 'measured' : 'perVisitor',
        absent: (i: number) => isCountMeasure(measures[i]!) ? `unmeasured${i}` : `absent${i}`,
        value: (i: number) => {
            const measure = measures[i]!;
            return measure.kind === 'rate'
                ? `CASE WHEN value${i} >= ${dialect.bind(measure.minimumEvents ?? 1)} THEN 1 ELSE 0 END`
                : `value${i}`;
        },
    };
}

function attribution(input: ScopedVersionComparisonQuery, dialect: Dialect, extra: readonly string[] = []) {
    const flag = 'flag' in input;
    const visitor = flag ? 'PARTITION BY visitorId, contextVersion' : 'PARTITION BY visitorId';
    const assignmentOrder = `${visitor} ORDER BY CASE WHEN enrollmentAt IS NOT NULL THEN 0 ELSE 1 END, sampleAt, eventId`;
    const enrolledOutcome = flag ? "outcome IN ('shown', 'couldnt_show')" : "outcome = 'assigned'";
    const assignment = `${enrolledOutcome} AND sampleAt < ${dialect.bind(input.enrollmentEndsAt)}`;
    const firstReport = `MIN(enrollmentAt) OVER (${visitor})`;
    const anchor = flag ? `COALESCE(MIN(CASE WHEN outcome = 'shown' THEN enrollmentAt END) OVER (${visitor}), ${firstReport})`
        : firstReport;
    const versions = input.versions.map(({ version }) => dialect.bind(version)).join(', ');
    return {
        sql: `WITH scoped AS (${dialect.scope}),
        enrollment_candidates AS (
            SELECT *, CASE WHEN ${assignment} THEN sampleAt ELSE NULL END AS enrollmentAt FROM scoped
        ), attributed AS (
            SELECT *, ${anchor} AS assignedAt,
                FIRST_VALUE(contextVersion) OVER (${assignmentOrder}) AS assignedVersion
                ${extra.map(field => `, ${dialect.firstValue(field, assignmentOrder)} AS assigned_${field}`).join('')}
            FROM enrollment_candidates
        )`,
        enrolled: `assignedAt IS NOT NULL AND assignedVersion IN (${versions})`,
    };
}

// Arrival evidence is Environment-wide. An event without context cannot be
// assigned to a visitor, device group, or version, even if its actor is known.
export function withComparisonArrivals(
    input: VersionComparisonQuery, dialect: Dialect, comparison: ReturnType<typeof comparisonQuery>,
) {
    const measures = comparisonMeasures(input);
    const fields = measures.map((_, i) => `unversioned${i}`);
    const steps = measures.flatMap(({ step }) => step ? [step.event] : []);
    if (input.visitorGroup || !steps.length) return { ...comparison, source: 'grouped' };
    const names = [...new Set(steps)].map(name => dialect.bind(name)).join(', ');
    const counts = measures.map(({ step }, i) => {
        if (!step) return `0 AS ${fields[i]}`;
        const matches = dialect.matches(step, i);
        const count = `COUNT(CASE WHEN (${matches}) THEN 1 END)`;
        const tagged = `COUNT(CASE WHEN (${matches}) AND hasVersion THEN 1 END)`;
        return `CASE WHEN ${tagged} = 0 THEN ${count} ELSE 0 END AS ${fields[i]}`;
    });
    return {
        grouped: `${comparison.grouped}, event_arrivals AS (
            SELECT ${counts.join(', ')} FROM (${dialect.arrivalScope}) arrivals
            WHERE name IN (${names})
        ), comparison_rows AS (
            SELECT *, ${fields.map(field => `0 AS ${field}`).join(', ')} FROM grouped
            UNION ALL
            SELECT -1 AS at, '' AS version, ${comparison.fields.slice(2).map(field => `0 AS ${field}`).join(', ')},
                ${fields.join(', ')} FROM event_arrivals WHERE ${fields.map(field => `${field} > 0`).join(' OR ')}
        )`,
        source: 'comparison_rows',
        fields: [...comparison.fields, ...fields],
        project: comparison.project,
    };
}

// The aggregate has a reserved empty version, outside the set of valid cohorts.
export function comparisonArrivals(rows: readonly RawRow[], input: VersionComparisonQuery): number[] {
    const evidence = rows.find(row => row.version === '');
    return evidence ? comparisonMeasures(input).map((_, i) => evidence[`unversioned${i}`] ?? 0) : [];
}

export function comparisonQuery(input: ScopedVersionComparisonQuery, dialect: Dialect) {
    const flag = 'flag' in input;
    const { bind } = dialect;
    const measures = comparisonMeasures(input);
    const visitors = visitorMeasures(measures, dialect, flag);
    const visitorGroup = flag ? undefined : input.visitorGroup;
    const attributionQuery = attribution(input, dialect, visitorGroup ? ['device'] : []);
    const output = measures.flatMap((_, i) => {
        const value = visitors.value(i);
        const absent = visitors.absent(i);
        const shownValue = flag ? `CASE WHEN seen = 1 THEN ${value} ELSE NULL END` : value;
        return [
            `COUNT(${shownValue}) AS n${i}`, `COALESCE(SUM((${shownValue}) * 1.0), 0) AS sum${i}`,
            `COALESCE(SUM(((${shownValue}) * 1.0) * (${shownValue})), 0) AS sq${i}`,
            `SUM(${flag ? `CASE WHEN seen = 1 THEN ${absent} ELSE 0 END` : absent}) AS missing${i}`,
        ];
    });
    const through = evidenceThrough(input);
    const groupDevice = visitorGroup && bind(visitorGroup === 'phones' ? 'mobile' : 'desktop');
    const windowMs = Math.max(0, ...measures.map(({ windowMs }) => windowMs));
    const cohortFields = ['at', 'version', 'assigned', 'displayed', 'couldntShow', 'waiting',
        ...measures.flatMap((_, i) => [`n${i}`, `sum${i}`, `sq${i}`, `missing${i}`])];
    const statements = `
        ${attributionQuery.sql},
        perVisitor AS (
            SELECT visitorId, ${dialect.day('assignedAt')} AS cohortAt, assignedVersion,
                MAX(CASE WHEN ${afterAssignment} AND outcome = 'shown' THEN 1 ELSE 0 END) AS seen,
                MAX(CASE WHEN ${flag ? '' : `${afterAssignment} AND `}outcome = 'couldnt_show' THEN 1 ELSE 0 END) AS failed,
                MAX(CASE WHEN assignedAt + ${bind(windowMs)} > ${bind(through)} AND ${bind(through)} < ${bind(input.evidenceEndsAt)}
                    THEN 1 ELSE 0 END) AS stillWaiting${visitors.columns.length ? ',\n                ' + visitors.columns.join(',\n                ') : ''}
            FROM attributed WHERE ${attributionQuery.enrolled} ${groupDevice ? `AND assigned_device = ${groupDevice}` : ''}
            GROUP BY visitorId, cohortAt, assignedVersion
        )${visitors.resolution}, grouped AS (
        SELECT cohortAt AS at, assignedVersion AS version, COUNT(*) AS assigned,
            SUM(${flag ? 'seen' : 'CASE WHEN failed = 0 THEN seen ELSE 0 END'}) AS displayed, SUM(failed) AS couldntShow,
            SUM(stillWaiting) AS waiting${output.length ? ', ' + output.join(', ') : ''}
        FROM ${visitors.from} GROUP BY cohortAt, assignedVersion
        )`;
    return {
        grouped: statements,
        fields: cohortFields,
        project(rows: readonly RawRow[]): VersionCohortRow[] {
            return rows.filter(row => row.version !== '').map(({ at, version, assigned, displayed, couldntShow, waiting, ...row }) => ({
                at, version, assigned, displayed, couldntShow, waiting,
                measures: measures.map((_, i) => ({ n: row[`n${i}`]!, sum: row[`sum${i}`],
                    squares: row[`sq${i}`], missing: row[`missing${i}`] })),
            }));
        },
    };
}

type Detail = NonNullable<VersionComparisonQuery['detail']>;
export type VersionBreakdownQuery = VersionComparisonQuery & Omit<Extract<Detail, { kind: 'breakdown' }>, 'kind'>;
export type VersionWayQuery = VersionComparisonQuery & { steps: readonly NonNullable<VersionMeasure['step']>[] };
export type VersionBreakdownDimension = Extract<Detail, { kind: 'breakdown' }>['dimension'];

export function versionEvidenceExpired(input: VersionComparisonQuery, cutoff: number | undefined, assigned?: number): boolean {
    return (cutoff !== undefined && cutoff >= input.enrollmentEndsAt)
        || (assigned === 0 && (input.savedEvidence?.assigned ?? 0) > 0);
}

type BreakdownRow = { key: string | null; total: number } & Record<`${'assigned' | 'known' | 'sum' | 'missing'}${number}`, number>;
export function versionBreakdownQuery(input: VersionBreakdownQuery, dialect: Dialect) {
    const { bind } = dialect;
    const next = input.dimension === 'next';
    const field = input.dimension === 'entry' || next ? 'path' : input.dimension;
    const source = attribution(input, dialect, next ? ['path', 'eventId'] : [field]);
    const qualifyingPage = `${afterAssignment} AND eventId != assigned_eventId AND
        (sampleAt > assignedAt OR eventId > assigned_eventId)
        AND name = '$pageview' AND path IS NOT NULL AND (assigned_path IS NULL OR path != assigned_path)`;
    const perPage = next ? `, withNext AS (
        SELECT *, ${dialect.firstValue(`CASE WHEN ${qualifyingPage} THEN path ELSE NULL END`,
            `PARTITION BY visitorId ORDER BY CASE WHEN ${qualifyingPage} THEN 0 ELSE 1 END, sampleAt, eventId`)} AS segment
        FROM attributed WHERE ${source.enrolled}
    )` : '';
    const visitors = visitorMeasures([input.goal], dialect);
    const value = visitors.value(0);
    const byVersion = input.versions.flatMap(({ version }, i) => {
        const match = `assignedVersion = ${bind(version)}`;
        return [
            [`assigned${i}`, `COUNT(CASE WHEN ${match} THEN 1 END)`],
            [`known${i}`, `COUNT(CASE WHEN ${match} THEN ${value} END)`],
            [`sum${i}`, `COALESCE(SUM(CASE WHEN ${match} THEN (${value}) * 1.0 END), 0)`],
            [`missing${i}`, `SUM(CASE WHEN ${match} THEN ${visitors.absent(0)} ELSE 0 END)`],
        ] as const;
    });
    const sql = `${source.sql}${perPage}, perVisitor AS (
        SELECT visitorId, assignedVersion, ${next ? 'segment' : `assigned_${field}`} AS segmentKey, ${visitors.columns.join(', ')}
        FROM ${next ? 'withNext' : 'attributed'} WHERE ${source.enrolled}
        GROUP BY visitorId, assignedVersion, segmentKey
    )${visitors.resolution}, grouped AS (
        SELECT segmentKey AS key, COUNT(*) AS total,
            ${byVersion.map(([name, expression]) => `${expression} AS ${name}`).join(', ')}
        FROM ${visitors.from} GROUP BY segmentKey
    ), candidates AS (
        SELECT *, SUM(total) OVER () AS assignedAll
        FROM grouped ORDER BY total DESC, key IS NULL, key LIMIT ${bind(input.limit + 1)} OFFSET ${bind(input.offset ?? 0)}
    )`;
    return {
        sql,
        order: 'total DESC, key IS NULL, key',
        fields: ['key', 'total', 'assignedAll', ...byVersion.map(([name]) => name)],
        project(rows: readonly BreakdownRow[]) {
            return rows.map(row => ({ key: row.key, versions: input.versions.map(({ version }, i) => ({
                version, assigned: row[`assigned${i}`]!, value: estimateValue({
                    n: row[`known${i}`]!, sum: row[`sum${i}`]!, missing: row[`missing${i}`]!,
                }),
            })) }));
        },
    };
}

type WayRow = { version: string; assigned: number } & Record<`step${number}`, number>;
export function versionWayQuery(input: VersionWayQuery, dialect: Dialect) {
    const source = attribution(input, dialect, ['eventId']);
    const goal = input.goal.step;
    const goalWindow = dialect.bind(input.goal.windowMs);
    const steps = input.steps.map((step, index) => {
        const previous = index ? ` AND position > reached${index - 1}` : '';
        const match = dialect.matches(step, index);
        const goalMatch = index === input.steps.length - 1 && goal
            ? ` AND sampleAt < assignedAt + ${goalWindow} AND (${dialect.matches(goal, input.steps.length)})` : '';
        return `step_${index} AS (
            SELECT *, MIN(CASE WHEN (${match})${previous}${goalMatch} THEN position END)
                OVER (PARTITION BY visitorId) AS reached${index}
            FROM ${index ? `step_${index - 1}` : 'ordered'}
        )`;
    });
    const counts = input.steps.map((_, i) => `COUNT(reached${i}) AS step${i}`);
    const sql = `${source.sql}, ordered AS (
        SELECT *, row_number() OVER (PARTITION BY visitorId ORDER BY sampleAt, eventId) AS position
        FROM attributed WHERE ${source.enrolled} AND ${afterAssignment} AND (sampleAt > assignedAt OR eventId >= assigned_eventId)
    ), ${steps.join(', ')}
    SELECT assignedVersion AS version, COUNT(*) AS assigned, ${counts.join(', ')}
    FROM step_${steps.length - 1} WHERE position = 1 GROUP BY assignedVersion`;
    return {
        sql, project(rows: readonly WayRow[]) {
            const byVersion = new Map(rows.map(row => [row.version, row]));
            return input.steps.map((step, i) => ({ step, versions: input.versions.map(({ version }) => ({
                version, reached: byVersion.get(version)?.[`step${i}`] ?? 0,
            })) }));
        },
    };
}

export { versionCohortDayMs };
