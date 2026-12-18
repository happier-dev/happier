import { databaseStatementSummary } from './presentation.js';
import { browserExceptionSetupReferenceV1 } from './browserSetup.js';
import { formatCount, formatDuration, formatMoment } from '../ui/surface/insights/format.js';
import type {
    DatabaseCaptureFindingDetailV1,
    DatabaseFindingBaselineV1,
    DatabaseFindingBriefBuildInputV1,
    DatabaseStatsObservationV1,
    DatabaseStatsStatementV1,
    DatabaseFindingV1,
    DatabaseInsightBriefBuildInputV1,
    DatabaseInsightSourceOperationSchemasV1,
    DatabaseTaskEvidenceV1,
} from '@happier-dev/plugin-sdk/database';
import { DATABASE_CAPTURE_STATUS_ACTION_ID_V1, DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1,
    DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1, DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
    DATABASE_STATS_READ_ACTION_ID_V1, type DatabaseCaptureTraceGetResultV1 } from '@happier-dev/database-protocol';
import type { SessionInputDeliveryPlanV1, SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';

type SourceFinding = Extract<ReturnType<typeof DatabaseInsightSourceOperationSchemasV1.detailResult.parse>, { ok: true }>['finding'];
type CaptureFinding = NonNullable<Extract<DatabaseCaptureTraceGetResultV1, { ok: true }>['findings']>[number];

function hasCaptureVerification(finding: SourceFinding | CaptureFinding): finding is DatabaseCaptureFindingDetailV1 {
    return 'verification' in finding;
}

type SourceBriefInput = Extract<DatabaseInsightBriefBuildInputV1, { sourceSelection: unknown }>;
type SelectedFinding = Readonly<{
    sourceInput: Omit<SourceBriefInput, 'baseline'>;
    finding: SourceFinding;
    baseline: SourceBriefInput['baseline'];
}>;
type Brief = Readonly<{ text: string; evidence: SessionInputForgeEvidenceV1 }>;
type TelemetryDestination = Pick<Extract<
    PluginActionResultById['deployments.environments.telemetry.set'],
    { state: 'wrangler_required' }
>['destinations'][number], 'type' | 'name'>;

/** The composer chip names the task or finding in words, never its raw kind (lab p7Setup-addTelemetry). */
const TASK_LABEL: Readonly<Record<DatabaseTaskEvidenceV1['kind'], string>> = {
    add_telemetry: 'Add telemetry',
    migration: 'Add a migration',
    enable_pg_stat_statements: 'Turn on statement statistics',
    collector_role_recovery: 'Turn on the Telemetry role',
    setup: 'Database setup',
    connection: 'Database connection',
};
const FINDING_LABEL: Readonly<Record<DatabaseFindingBaselineV1['kind'], string>> = {
    statements: 'Slow statements',
    tables: 'Table finding',
    indexes: 'Index finding',
    activity: 'Database activity',
    size: 'Database size',
    indexAdvice: 'Index advice',
    suspected_n_plus_one: 'Repeated queries (N+1)',
    duplicate_work: 'Duplicate work',
    repeated_query: 'Repeated query',
};

function describeObservation({ summary, observedWindow, coverage }: Pick<DatabaseFindingBaselineV1, 'summary' | 'observedWindow' | 'coverage'>): string {
    const duration = formatDuration(summary.totalTimeMs);
    const facts = [
        `${formatCount(summary.records, { full: true })} ${summary.records === 1 ? 'record' : 'records'}`,
        summary.calls === undefined ? null : `${formatCount(summary.calls, { full: true })} calls`,
        summary.rows === undefined ? null : `${formatCount(summary.rows, { full: true })} rows`,
        summary.blocking === undefined ? null : `${formatCount(summary.blocking.blockers, { full: true })} blockers`,
        duration === null ? null : `${duration} total`,
    ].filter(fact => fact !== null);
    const { fromMs, toMs } = observedWindow;
    const window = fromMs === toMs ? `at ${formatMoment(toMs)}` : `from ${formatMoment(fromMs)} to ${formatMoment(toMs)}`;
    return `Before: ${facts.join(', ')} ${window}. Coverage: ${coverage.status}.`;
}

function findingBrief(instructions: readonly string[], label: string, evidence: object): Brief {
    return { text: instructions.join('\n\n'), evidence: { v: 1, items: [{
        source: { kind: 'databaseFinding', label }, author: { kind: 'process' }, text: JSON.stringify(evidence),
    }] } };
}

export function databaseFindingBaseline(finding: DatabaseFindingV1): DatabaseFindingBaselineV1 {
    return {
        v: finding.v, evidenceIdentity: finding.evidenceIdentity, sourceRef: finding.sourceRef,
        sourceScope: finding.sourceScope, kind: finding.kind, observedWindow: finding.observedWindow,
        coverage: finding.coverage, summary: finding.summary, basis: finding.verification.basis,
    };
}

/** The statement pane has a stats observation before it has a finding identity. */
export function databaseStatementBaseline(
    observation: Extract<DatabaseStatsObservationV1, { status: 'available'; group: 'statements' }>,
    row: DatabaseStatsStatementV1,
): NonNullable<DatabaseFindingBriefBuildInputV1['baseline']> {
    return {
        observedWindow: { fromMs: observation.observedAtMs, toMs: observation.observedAtMs },
        coverage: observation.coverage,
        summary: databaseStatementSummary(row),
        basis: observation.intervalBasis,
    };
}

/** The shared Session delivery host consumes the same plan as Triage. */
export function planDatabaseFindingSessionInputV1(finding: DatabaseFindingV1 | DatabaseTaskEvidenceV1, baseline?: DatabaseFindingBaselineV1): SessionInputDeliveryPlanV1 {
    const brief = buildDatabaseFindingBriefV1(finding, baseline);
    return { kind: 'input', text: brief.text, attachments: [], forgeEvidence: brief.evidence };
}

/** One immutable brief survives leaving the pane. Evidence remains descriptive;
 * the Session host owns framing, admission and delivery. */
export function buildDatabaseFindingBriefV1(
    finding: DatabaseFindingV1 | DatabaseTaskEvidenceV1 | SelectedFinding | CaptureFinding
        | Extract<DatabaseInsightBriefBuildInputV1, { indexAdvice: unknown }>,
    baseline?: DatabaseFindingBriefBuildInputV1['baseline'],
    wranglerDestinations?: readonly TelemetryDestination[],
): Brief {
    if ('indexAdvice' in finding) {
        const { target, request, indexAdvice } = finding;
        return findingBrief([
            'Review these PostgreSQL index suggestions for the selected statement and propose the smallest justified improvement.',
            describeObservation({ summary: { records: indexAdvice.data.length }, coverage: indexAdvice.coverage,
                observedWindow: { fromMs: indexAdvice.observedAtMs, toMs: indexAdvice.observedAtMs } }),
            'Use the table, column and before/after planner costs in the evidence. These are hypothetical estimates. Prepare any proposed migration for review before changing the database.',
            `Use ${DATABASE_STATS_READ_ACTION_ID_V1} with the exact input in the evidence to revisit the same statement. Compare measured latency under the same workload and report incomplete coverage. A planner estimate or a missing candidate does not prove a latency improvement.`,
        ], FINDING_LABEL.indexAdvice, { currentDetail: indexAdvice,
            verification: { action: DATABASE_STATS_READ_ACTION_ID_V1, input: { operation: 'stats.read', target, request } },
        });
    }
    const selectedSource = 'sourceInput' in finding;
    if (selectedSource || 'title' in finding) {
        const detail = selectedSource ? finding.finding : finding;
        const verification = hasCaptureVerification(detail) ? detail.verification : undefined;
        const before = selectedSource ? finding.baseline : undefined;
        return findingBrief([
            `Investigate the ${verification ? 'capture' : 'database'} finding “${detail.title}” and propose the smallest justified improvement.`,
            describeObservation(before ?? detail),
            ...(verification ? [`Inspect the retained baseline using ${verification.readBefore.action} and its exact input in the evidence.`] : []),
            ...(detail.exercise ? ['Repeat the source’s verification exercise. ' + detail.exercise] : []),
            verification
                ? `After the agreed change, use ${verification.findAfter.action} with its verification input in the evidence and inspect the resulting evidence. Compare observations for the same scope and report incomplete coverage or expired evidence.`
                : `After the agreed change, repeat ${DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1} with the exact verification input in the evidence. Compare observations for the same scope and report incomplete coverage or source evidence that expired.`,
        ], detail.title, {
            ...(before ? { baseline: before } : {}),
            currentDetail: detail,
            verification: verification ?? (selectedSource
                ? { action: DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1, input: finding.sourceInput } : undefined),
        });
    }
    if (!('evidenceIdentity' in finding)) {
        if (finding.kind === 'add_telemetry' && wranglerDestinations) {
            const destinations = wranglerDestinations.map(({ type, name }) => ({ type, name }));
            return findingBrief([
                'Add these destination names to the Worker’s Wrangler observability configuration, then review and redeploy.',
                destinations.map(({ type, name }) => `${type} · ${name}`).join('\n'),
            ], TASK_LABEL[finding.kind], { task: finding, destinations });
        }
        const genericRequest = {
            setup: 'Review the required database statistics setup and its restart impact before making a change.',
            connection: 'Diagnose this database connection using its existing target and credential owner.',
        };
        const instructions = finding.kind === 'add_telemetry' ? [
            'Add OpenTelemetry to this project.',
            'environment' in finding
                ? 'Use the exact Environment and collector Machine in the evidence. Inspect the deployed app and the project’s current declarations through the existing Deployment and Project owners before selecting instrumentation.'
                : 'Use the worktree and observed application stack in the evidence. Inspect the current project declarations before selecting packages; where stack observation is absent or incomplete, establish it through the Project inspection owner first.',
            'Use the stack’s OpenTelemetry SDK and supported automatic instrumentation. Initialize instrumentation before application modules load, preserve the existing launch commands, and include database spans where that instrumentation supports them. Explain any stack-specific manual instrumentation that is still needed.',
            'Use Happier’s configured collector settings through the existing capture and service-launch owners: select the actual OTLP protocol, endpoint and authentication header references. Keep an existing project collector when configured. Do not guess an endpoint, embed a credential in source, or copy ingest tokens into the Session.',
            `Verify with ${DATABASE_CAPTURE_STATUS_ACTION_ID_V1}, generate an application request with a database operation, and inspect the resulting trace and endpoint through ${DATABASE_CAPTURE_TRACES_LIST_ACTION_ID_V1} and ${DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1} using the same ${'environment' in finding ? 'Environment and collector' : 'worktree scope'}. Report missing capture capability or coverage explicitly.`,
            'Preserve the person’s Environment choices for Metrics, App LLM cost and Exceptions. Adding tracing does not enable these choices. For exception capture, use backend OpenTelemetry recordException span events or structured exception logs and retain the emitted service.version and deployment.environment for investigation.',
            'When browser exception capture is requested, install global error and unhandledrejection listeners plus the framework hooks in the app, preserving existing error handling. Forward OTLP exception logs through the app’s own same-origin server or edge route, including errors outside sampled spans and trace correlation when available. The route uses the existing server-side collector authentication; no collector token goes into browser code and the browser does not call the privileged collector directly.',
            'Investigate browser evidence as source data, with Ask as the default. Use the repository and build matching the emitted service.version to symbolicate a selected minified stack with local source maps. If that build or map is unavailable, report the stack as unsymbolicated and request the correct build; do not fetch arbitrary stack URLs or introduce a map-upload service. Exercise a controlled throw and unhandled rejection after setup, inspect the resulting native Triage issue and selected occurrence through the existing source Actions, and report the exercised version, traffic and coverage. Absence of traffic does not prove a fix.',
            'Adapt the browserSetup app-code reference in the evidence to the existing framework. Install it once at the browser entry; use the app’s existing request/body/abuse boundaries for its public route. Bind collector settings only in server code; use the browser build’s release identity. Static-only apps require a server/edge route or an existing integration. If trace context is available from current instrumentation, attach the validated trace/span ids to the emitted log. Do not copy visitor-controlled fields into resource identity, destination, authentication or a grouping override.',
            'Prepare the change for review, describe the restart needed to load instrumentation, and verify after the agreed change. This brief does not configure a collector or restart a service.',
        ] : finding.kind === 'enable_pg_stat_statements' ? [
            'Review and enable pg_stat_statements for the selected PostgreSQL database.',
            'Use the exact structural target and typed statistics diagnosis in the evidence. Determine whether the installed extension, shared_preload_libraries, or an engine restart is required; distinguish database-local extension setup from server configuration and explain its impact before proposing SQL or configuration.',
            'Resolve the existing target and administrative credential references through their canonical owners. Prepare an editable plan and obtain the required review before applying setup. Use the existing setup executor when supported; otherwise provide explicit local or vendor instructions. Do not acquire elevated credentials or restart the server as a fallback.',
            `Verify by repeating ${DATABASE_STATS_READ_ACTION_ID_V1} with the evidence target and statistics request. Report the resulting typed capability and coverage; never reset statistics as part of setup or verification.`,
        ] : finding.kind === 'collector_role_recovery' ? [
            'Ask the collector Machine’s owner to enable its Telemetry role through Machine Roles.',
            'Use the exact Environment, collector Machine, and role in the evidence. Confirm the intended collector before reviewing any access change.',
            'After the owner reviews and enables the role, return to the Environment’s Telemetry setup and retry the collector configuration.',
        ] : finding.kind === 'migration' ? [
            'Prepare a reviewable repository migration for the selected database.',
            'Inspect the project’s existing schema and migration files, ORM or migration tool, and documented commands. Reuse that owner and its conventions; do not introduce a second schema-diff or migration executor.',
            'Use the structural target in the evidence to establish the intended database. Resolve credentials through its existing owner and keep credential values out of the brief, source and transcript.',
            'Describe the proposed schema change, data impact, and the existing tool’s supported recovery before applying anything. Keep the migration reproducible in version control and request the required review for writes.',
            'After the agreed change, run the project’s existing migration validation and ordinary database read Actions to verify the resulting schema and data. Report any validation or target access that was unavailable.',
        ] : [genericRequest[finding.kind],
            'Use the structural target and typed diagnosis in the evidence. Resolve credentials through the existing target owner.',
            'Prepare an editable plan with the proposed configuration or SQL and ask for the required review. Use the existing setup executor when supported; otherwise give the person explicit local or vendor instructions.',
            'Do not restart a server, acquire administrative credentials, or reset statistics as a fallback. Verify through the ordinary database read Actions and report any remaining unavailable capability.',
        ];
        return {
            text: instructions.join('\n\n'),
            evidence: { v: 1, items: [{ source: { kind: 'databaseFinding', label: TASK_LABEL[finding.kind] },
                author: { kind: 'process' }, text: JSON.stringify({ task: finding, ...(finding.kind === 'add_telemetry' ? { browserSetup: browserExceptionSetupReferenceV1 } : {}) }) }] },
        };
    }
    const before = baseline ?? databaseFindingBaseline(finding);
    const detail = {
        evidenceIdentity: finding.evidenceIdentity,
        sourceRef: finding.sourceRef,
        sourceScope: finding.sourceScope,
        target: finding.target,
        kind: finding.kind,
        observedWindow: finding.observedWindow,
        coverage: finding.coverage,
        summary: finding.summary,
        ...(finding.object === undefined ? {} : { object: finding.object }),
        ...(finding.activity === undefined ? {} : { activity: finding.activity }),
        ...(finding.normalizedShape === undefined ? {} : { normalizedShape: finding.normalizedShape }),
        ...(finding.omittedTextReason === undefined ? {} : { omittedTextReason: finding.omittedTextReason }),
        verification: finding.verification,
    };
    return findingBrief([
        `Investigate this database ${finding.kind} finding and propose the smallest justified improvement.`,
        describeObservation(before),
        'The evidence preserves these before numbers separately from the selected finding detail. A later detail read describes current evidence and does not reconstruct the earlier observation.',
        ...(finding.omittedTextReason === undefined ? [] : ['Statement text is unavailable; its omission reason is included in the evidence.']),
        'Verify against the same database and interval basis using the exact verification Action operands included in the evidence.',
        'Done means explaining the cause, applying the agreed change, repeating this verification read, and comparing the before and after numbers while reporting any coverage or counter-reset limits.',
    ], FINDING_LABEL[finding.kind], { baseline: before, currentDetail: detail });
}
