import { comparisonMeasures, evidenceThrough, versionCohortDayMs, type VersionCohortRow, type VersionComparisonQuery,
    type VersionMeasure } from './versionComparison.js';

type Dialect = {
    scope: string;
    bind(value: string | number): string;
    day(timestamp: string): string;
    matches(step: NonNullable<VersionMeasure['step']>, index: number): string;
    numericProperty(key: string): string;
};
type RawRow = Omit<VersionCohortRow, 'measures'> & Record<`${'n' | 'sum' | 'sq' | 'missing'}${number}`, number>;

export function comparisonQuery(input: VersionComparisonQuery, dialect: Dialect) {
    const { bind } = dialect;
    const measures = comparisonMeasures(input);
    const afterAssignment = 'sampleAt >= assignedAt AND contextVersion = assignedVersion';
    const visitColumns = measures.flatMap((measure, i) => {
        if (measure.kind === 'latency' && (measure.step === null || measure.valueProperty === null)) {
            return [`NULLIF(0.0, 0.0) AS value${i}`, `1 AS absent${i}`];
        }
        const match = `${afterAssignment} AND sampleAt < assignedAt + ${bind(measure.windowMs)} AND (${dialect.matches(measure.step, i)})`;
        const count = `SUM(CASE WHEN ${match} THEN 1 ELSE 0 END)`;
        if (measure.kind === 'rate' || measure.kind === 'frequency') {
            const value = measure.kind === 'frequency' ? count : `CASE WHEN ${count} >= ${bind(measure.minimumEvents ?? 1)} THEN 1 ELSE 0 END`;
            return [`${value} AS value${i}`, `0 AS absent${i}`];
        }
        const sample = `CASE WHEN ${match} THEN ${dialect.numericProperty(measure.valueProperty)} ELSE NULL END`;
        const value = measure.kind === 'amount' ? `COALESCE(SUM(${sample}), 0)`
            : `${{ mean: 'AVG', minimum: 'MIN', maximum: 'MAX' }[measure.summary]}(${sample})`;
        // A qualifying event missing its value is unknown. A visitor without a latency measurement is also unknown.
        const missing = `COUNT(${sample}) < ${count}${measure.kind === 'latency' ? ` OR COUNT(${sample}) = 0` : ''}`;
        return [`CASE WHEN ${missing} THEN NULL ELSE ${value} END AS value${i}`,
            `CASE WHEN ${missing} THEN 1 ELSE 0 END AS absent${i}`];
    });
    const output = measures.flatMap((_, i) => [
        `COUNT(value${i}) AS n${i}`, `COALESCE(SUM(value${i} * 1.0), 0) AS sum${i}`,
        `COALESCE(SUM((value${i} * 1.0) * value${i}), 0) AS sq${i}`, `SUM(absent${i}) AS missing${i}`,
    ]);
    const through = evidenceThrough(input);
    const assignment = `outcome = 'assigned' AND sampleAt < ${bind(input.enrollmentEndsAt)}`;
    const windowMs = Math.max(...measures.map(({ windowMs }) => windowMs));
    const cohortFields = ['at', 'version', 'assigned', 'displayed', 'couldntShow', 'waiting',
        ...measures.flatMap((_, i) => [`n${i}`, `sum${i}`, `sq${i}`, `missing${i}`])];
    const statements = `
        WITH scoped AS (${dialect.scope}),
        enrollment_candidates AS (
            SELECT *, CASE WHEN ${assignment} THEN sampleAt ELSE NULL END AS enrollmentAt
            FROM scoped
        ), attributed AS (
            SELECT *, MIN(enrollmentAt) OVER (PARTITION BY visitorId) AS assignedAt,
                FIRST_VALUE(contextVersion) OVER (PARTITION BY visitorId
                    ORDER BY CASE WHEN enrollmentAt IS NOT NULL THEN 0 ELSE 1 END, sampleAt, eventId) AS assignedVersion
            FROM enrollment_candidates
        ),
        perVisitor AS (
            SELECT visitorId, ${dialect.day('assignedAt')} AS cohortAt, assignedVersion,
                MAX(CASE WHEN ${afterAssignment} AND outcome = 'shown' THEN 1 ELSE 0 END) AS seen,
                MAX(CASE WHEN ${afterAssignment} AND outcome = 'couldnt_show' THEN 1 ELSE 0 END) AS failed,
                MAX(CASE WHEN assignedAt + ${bind(windowMs)} > ${bind(through)} AND ${bind(through)} < ${bind(input.evidenceEndsAt)}
                    THEN 1 ELSE 0 END) AS stillWaiting,
                ${visitColumns.join(',\n                ')}
            FROM attributed WHERE assignedAt IS NOT NULL AND assignedVersion IN (${input.versions.map(({ version }) => bind(version)).join(', ')})
            GROUP BY visitorId, cohortAt, assignedVersion
        ), grouped AS (
        SELECT cohortAt AS at, assignedVersion AS version, COUNT(*) AS assigned,
            SUM(CASE WHEN failed = 0 THEN seen ELSE 0 END) AS displayed, SUM(failed) AS couldntShow,
            SUM(stillWaiting) AS waiting, ${output.join(', ')}
        FROM perVisitor GROUP BY cohortAt, assignedVersion
        )`;
    return {
        grouped: statements,
        fields: cohortFields,
        sql: `${statements} SELECT * FROM grouped ORDER BY at, version`,
        project(rows: readonly RawRow[]): VersionCohortRow[] {
            return rows.map(({ at, version, assigned, displayed, couldntShow, waiting, ...row }) => ({
                at, version, assigned, displayed, couldntShow, waiting,
                measures: measures.map((_, i) => ({ n: row[`n${i}`]!, sum: row[`sum${i}`],
                    squares: row[`sq${i}`], missing: row[`missing${i}`] })),
            }));
        },
    };
}

export { versionCohortDayMs };
