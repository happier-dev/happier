import * as React from 'react';
import type { DatabaseDescriptorV1, DatabaseStatsObservationV1, DatabaseTargetV1, DatabaseTaskEvidenceV1 } from '@happier-dev/plugin-sdk/database';
import { DATABASE_STATS_ENABLE_ACTION_ID_V1, databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { isPluginActionConfirmationDeclined, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/actionSettlement';
import {
  Action,
  Button,
  Divider,
  ErrorState,
  Icon,
  Row,
  Stack,
  SurfaceState,
  Text,
  usePluginHostApi,
  usePluginTranslation,
  type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { databaseActionSettlement, databaseBriefComposeError } from '../../actionSettlement.js';
import { useDatabaseAccess, useWorkbenchInstance } from '../../hooks.js';
import { WorkbenchOperationError } from '../../operationError.js';
import { workbenchTargetKey } from '../../workbench.js';
import { buildDatabaseFindingBriefV1 } from '../../../insights/brief.js';
import { createDatabaseBriefHandoffControl, parseDatabaseWorktreeDraftPlacement, type DatabaseDraftPlacement } from '../../../insights/migration.js';
import type { WorkbenchLaunchInput } from '../mount.js';
import { CopyText } from './CopyText.js';
import { STATEMENTS_BY_TOTAL_TIME } from './statements.js';

type Unavailable = Extract<
  DatabaseStatsObservationV1,
  { status: 'unavailable' }
>;

/** Reasons that mean statement statistics are not turned on yet; every other reason is a plain unavailable line. */
const SETUP_REASONS: ReadonlySet<Unavailable['reason']> = new Set([
  'extension_missing',
  'preload_restart_required',
  'instrumentation_disabled',
  'unsupported_extension_version',
]);

export function isStatsSetupReason(reason: Unavailable['reason']): boolean {
  return SETUP_REASONS.has(reason);
}

export function describeStatsUnavailable(
  translate: PluginTranslate,
  { reason, engineId, group }: Pick<Unavailable, 'reason' | 'engineId' | 'group'>,
  targetKind: DatabaseTargetV1['kind'] | undefined,
  presentation: 'caption' | 'description' = 'description',
): string {
  if (presentation === 'caption') {
    if (!isStatsSetupReason(reason)) return translate(
      'plugins.database.overview.statementsUnavailable',
      'Not shared by this database',
    );
    if (engineId === 'mysql' && reason === 'instrumentation_disabled') return translate(
      'plugins.database.activity.performanceSchemaDisabled',
      'MySQL Performance Schema is turned off.',
    );
    if (engineId === 'postgresql') return translate(
      'plugins.database.overview.statementsSetup',
      'Needs pg_stat_statements',
    );
  }
  const mysqlStatements = engineId === 'mysql' && group === 'statements';
  switch (reason) {
    case 'extension_missing':
    case 'unsupported_extension_version':
      return translate(
        'plugins.database.insights.setup.extension',
        'This needs PostgreSQL’s pg_stat_statements extension. Add it to this database and this list fills in.',
      );
    case 'preload_restart_required':
      if (targetKind === 'deployment_service') return composePreloadGuidance(translate);
      if (targetKind === 'managed_deployment') return translate(
        'plugins.database.insights.setup.providerPreload',
        'This needs pg_stat_statements loaded when PostgreSQL starts. Enable it in your database provider’s settings or ask its administrator.',
      );
      return translate(
        'plugins.database.insights.setup.preload',
        'This needs pg_stat_statements loaded when postgres starts. Add the setting below and restart postgres, and this list fills in.',
      );
    case 'instrumentation_disabled':
      if (mysqlStatements) return translate(
        'plugins.database.insights.setup.mysqlInstrumentation',
        'MySQL statement statistics are turned off. Ask your database administrator to enable Performance Schema and the statements_digest consumer, then retry. The server may need a restart.',
      );
      return translate(
        'plugins.database.insights.setup.instrumentation',
        'Statement statistics are turned off on this server. Turn them on in its settings and this list fills in.',
      );
    case 'visibility_restricted':
      if (mysqlStatements) return translate(
        'plugins.database.insights.unavailable.mysqlVisibility',
        'This connection can’t read MySQL statement statistics. Choose a saved Connection with a login that can read them.',
      );
      return translate(
        'plugins.database.insights.unavailable.visibility',
        'This connection isn’t allowed to read statement statistics. A role with pg_read_all_stats can.',
      );
    case 'unsupported_engine':
    case 'unsupported_transport':
    case 'unsupported_group':
      return translate(
        'plugins.database.insights.unavailable.engine',
        'This database doesn’t keep statement statistics.',
      );
    default:
      return translate(
        'plugins.database.insights.unavailable.other',
        'Statement statistics aren’t available right now.',
      );
  }
}

function composePreloadGuidance(translate: PluginTranslate): string {
  return translate('plugins.database.insights.setup.composePreload',
    'Add pg_stat_statements to shared_preload_libraries in the PostgreSQL command in Compose, then redeploy this Environment.');
}

function EnableStatistics({ target, preloadRequired, proposePreload }: Readonly<{
  target: DatabaseTargetV1;
  preloadRequired: boolean;
  proposePreload?: () => Promise<void>;
}>) {
  const t = usePluginTranslation();
  const { client } = useWorkbenchInstance();
  const title = t('plugins.database.insights.setup.enable', 'Enable statistics');
  const [notice, setNotice] = React.useState<Readonly<{ text: string; pending?: boolean; execution?: never }>
    | Readonly<{ execution: PluginActionExecution; pending?: never }>
    | null>(null);
  const openReview = proposePreload && (async () => {
    setNotice(null);
    try {
      await proposePreload();
    } catch (error) {
      setNotice({ execution: projectPluginActionRejectionV1(error, t) });
    }
  });
  return <>
    {preloadRequired && openReview ? <Button title={title} variant="primary"
      testID="database-insights.review-statistics-preload" onPress={openReview} /> : <Action.Control
      action={databaseActionLocalIdV1(DATABASE_STATS_ENABLE_ACTION_ID_V1)}
      title={title}
      // The one action that resolves this state leads it (lab dbInsights/enable "Turn on").
      variant="primary"
      disabled={notice?.pending === true}
      controller={{
        prepare: async () => {
          const subscriptionId = client.writeDemandSubscriptionId?.(target);
          return { input: projectNativeJsonValueForTransport({
            target, operation: 'stats.enable', ...(subscriptionId === undefined ? {} : { subscriptionId }),
          }) };
        },
        onSettled(execution) {
          const settled = databaseActionSettlement(execution, 'stats.enable');
          if (isPluginActionConfirmationDeclined(settled)) return;
          if (settled.status === 'pending') {
            setNotice({ text: t('plugins.database.insights.setup.pending', 'Waiting for approval.'), pending: true });
          } else if (settled.status === 'success' && settled.result.ok && settled.result.operation === 'stats.enable') {
            if (settled.result.status === 'enabled') {
              setNotice(null);
            } else if (openReview) {
              void openReview();
            } else {
              setNotice({ text: describeStatsUnavailable(t, {
                reason: 'preload_restart_required', engineId: 'postgresql', group: 'statements',
              }, target.kind) });
            }
          } else if ((!execution.ok && (execution.errorCode === 'database_statistics_manage_required'
            || execution.failureCause?.errorCode === 'machine_manage_required'))
            || (settled.status === 'success' && !settled.result.ok && settled.result.code === 'database_statistics_manage_required')) {
            setNotice({ text: t('plugins.database.insights.setup.manageRequired',
              'Ask a manager of this Environment’s database Machine to enable statistics.') });
          } else if (settled.status === 'success' && !settled.result.ok) {
            const failure = new WorkbenchOperationError(settled.result);
            const error = settled.result.status === 'outcome_unknown'
              ? Object.assign(failure, { effectAttempted: true })
              : failure;
            setNotice({ execution: projectPluginActionRejectionV1(error, t) });
          } else if ('code' in settled) {
            setNotice({ execution: settled });
          } else {
            setNotice({ text: t('plugins.database.insights.setup.enableFailed', 'Statistics could not be enabled.') });
          }
        },
      }}
    />}
    {notice?.execution ? <Action.Failure execution={notice.execution} />
      : notice ? <Text tone="secondary" value={notice.text} /> : null}
  </>;
}

function SetupTaskControl({ task, placement, title, accessibilityLabel, presentation }: Readonly<{
  task: DatabaseTaskEvidenceV1; placement: DatabaseDraftPlacement; title: string; accessibilityLabel?: string;
  /** Host presentation beyond the title: the agent glyph, or the handoff row's purpose line and disclosure. */
  presentation?: Readonly<{ icon?: 'generate' | 'pulse'; description?: string; disclosure?: boolean }>;
}>) {
  const t = usePluginTranslation();
  const [error, setError] = React.useState<{ title: string; details?: string } | PluginActionExecution | null>(null);
  const control = createDatabaseBriefHandoffControl(() => buildDatabaseFindingBriefV1(task), {
    handoff: { v: 1, sessionChoice: { kind: 'new' }, delivery: 'compose',
      newSession: { kind: 'new', seed: { placement } },
    },
    idempotencyKey: () => globalThis.crypto.randomUUID(),
    onSettled(execution) {
      const error = databaseBriefComposeError(execution, t);
      if (error !== undefined) setError(error);
    },
  });
  return <><Action.Control {...control} title={title} variant="secondary" {...presentation}
      {...(accessibilityLabel === undefined ? {} : { accessibilityLabel })} />
    {error && ('status' in error ? <Action.Failure execution={error} /> : <ErrorState layout="line" {...error} />)}
  </>;
}

type WorktreeScope = Extract<WorkbenchLaunchInput['scope'], { kind: 'worktree' }>;

export function AddTelemetrySetup({ scope }: Readonly<{ scope: WorktreeScope }>) {
  const placement = parseDatabaseWorktreeDraftPlacement(scope.workspace);
  return placement ? <TelemetrySetupControl scope={scope} placement={placement} presentation="button" /> : null;
}

function TelemetrySetupControl({ scope, placement, presentation }: Readonly<{
  scope: WorktreeScope;
  placement: DatabaseDraftPlacement;
  /** Beside the statistics setup it is the handoff row (glyph, purpose, disclosure); alone (an empty rail) the one action. */
  presentation: 'button' | 'row';
}>) {
  const t = usePluginTranslation();
  const { serverId, machineId } = placement;
  return <SetupTaskControl
    task={{ kind: 'add_telemetry', sourceScope: { serverId, machineId }, scope }}
    placement={placement}
    {...(presentation === 'row' ? { presentation: { icon: 'pulse', disclosure: true,
      description: t('plugins.database.insights.setup.telemetryWhy',
        'Prepares a session that sets up OpenTelemetry, so each request’s queries show here.') } } : {})}
    title={t('plugins.database.insights.setup.addTelemetry', 'Add telemetry to this app')} />;
}

type InsightsSetupProps = Readonly<{
    observation: Unavailable;
    size?: 'pane' | 'details' | 'page' | 'phone';
    descriptor?: DatabaseDescriptorV1;
    onRetry?: () => void;
}>;

/** One diagnosed setup state for the page and rail (D24 C). */
export function InsightsSetup(props: InsightsSetupProps) {
  return props.descriptor
    ? <TargetInsightsSetup {...props} descriptor={props.descriptor} />
    : <InsightsSetupContent {...props} canWrite={false} />;
}

function TargetInsightsSetup(props: InsightsSetupProps & { descriptor: DatabaseDescriptorV1 }) {
  const { canWrite } = useDatabaseAccess(workbenchTargetKey(props.descriptor.target), false);
  return <InsightsSetupContent {...props} canWrite={canWrite} />;
}

function InsightsSetupContent(props: InsightsSetupProps & { canWrite: boolean }) {
  const translate = usePluginTranslation();
  const hostApi = usePluginHostApi();
  const setup = isStatsSetupReason(props.observation.reason);
  const descriptor = props.descriptor;
  const target = descriptor?.target;
  const ownServer = target?.kind === 'deployment_service';
  const canUseOwnLogin = (target?.kind === 'managed_deployment' || target?.kind === 'connection') && props.canWrite;
  const preloadRequired = props.observation.reason === 'preload_restart_required';
  const canSetUp = (ownServer || canUseOwnLogin)
    && descriptor?.capabilities.some(capability => capability.operation === 'stats.enable' && capability.available);
  const proposePreload = ownServer && canSetUp && hostApi.version().methods.includes('openDeployment')
    ? () => hostApi.openDeployment({
        environmentId: target.environment.environmentId,
        serverId: target.environment.serverId,
        proposedServiceEdit: {
          edit: { service: target.serviceId, change: { kind: 'postgresSharedPreloadLibraries', add: ['pg_stat_statements'] } },
          redeploy: true,
        },
      })
    : undefined;
  const canEnable = canSetUp && (props.observation.reason === 'extension_missing' || (preloadRequired && proposePreload !== undefined));
  const worktree = target?.kind === 'worktree' ? target : undefined;
  const worktreePlacement = worktree ? parseDatabaseWorktreeDraftPlacement(worktree.workspace) : undefined;
  const askForStatistics = target && setup && !canEnable && props.observation.engineId === 'postgresql';
  const sourceScope = descriptor && { serverId: descriptor.placement.serverId, machineId: descriptor.placement.machineId };
  const remediation = props.observation.remediation;
  // An engine that keeps no statement statistics answers the same on every read, so it offers no Try again.
  const onRetry = props.observation.reason === 'unsupported_group' ? undefined : props.onRetry;
  return (
    <SurfaceState
      testID="database-insights-unavailable"
      kind={setup ? 'empty' : 'unavailable'}
      // Under the Insights tabs (or the rail's picker) the state stands where the list would start (lab dbInsights).
      placement="start"
      icon="chart"
      {...(props.size ? { size: props.size } : {})}
      title={
        setup
          ? translate(
              'plugins.database.insights.setup.title',
              'See which statements cost the most',
            )
          : translate(
              'plugins.database.insights.unavailable.title',
              'No statement statistics',
            )
      }
      description={describeStatsUnavailable(translate, props.observation, target?.kind)}
      {...(remediation || canEnable || askForStatistics || onRetry
        ? {
            body: (
                /* One row: the way to turn it on, then the setting itself, then a recheck (lab dbInsights/notEnabled). */
                <Row gap="small" wrap justify="center">
                  {canEnable && target ? <EnableStatistics target={target} preloadRequired={preloadRequired}
                    proposePreload={proposePreload} /> : null}
                  {askForStatistics && sourceScope ? <SetupTaskControl
                    task={{ kind: 'enable_pg_stat_statements', engineId: 'postgresql', target, sourceScope,
                      stats: { request: STATEMENTS_BY_TOTAL_TIME, reason: props.observation.reason } }}
                    placement={{ kind: 'exactTarget', ...sourceScope,
                      ...(worktreePlacement ? { directory: worktreePlacement.directory } : {}) }}
                    presentation={{ icon: 'generate' }}
                    accessibilityLabel={translate('plugins.database.insights.setup.askAgentLabel', 'Ask an agent to enable pg_stat_statements')}
                    title={translate('plugins.database.insights.setup.askAgent', 'Ask an agent…')} /> : null}
                  {/* The setting travels by Copy; the setup state names it in its description rather than printing it (lab dbInsights). */}
                  {remediation ? <CopyText text={remediation} glyph title={translate('plugins.database.insights.setup.copy', 'Copy the setting')} /> : null}
                  {onRetry ? <Button variant="plain" size="small" icon={<Icon name="refresh" size="small" />} onPress={onRetry}
                    title={translate('plugins.database.retry', 'Try again')} /> : null}
                </Row>
            ),
          }
        : {})}
      // A second way to see what each request costs, apart from the statistics setup, after its note (lab dbInsights).
      {...(worktree ? { alternative: <Stack gap="none">
        <Divider />
        {worktreePlacement ? <TelemetrySetupControl placement={worktreePlacement} presentation="row"
          scope={{ kind: 'worktree', accountId: worktree.accountId, installationId: worktree.installationId,
            projectKey: worktree.projectKey, workspace: worktree.workspace }} /> : null}
      </Stack> } : {})}
      note={translate(
        'plugins.database.insights.setup.alt',
        'Tables, indexes and live activity work without it.',
      )}
    />
  );
}
