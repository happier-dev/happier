import * as React from 'react';
import { isPluginError } from '@happier-dev/plugin-sdk';
import type { PluginTargetedContributionSelectionV1 } from '@happier-dev/plugin-sdk/contributions';
import {
  DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
  databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import {
  DatabaseFindingBriefBuildResultV1Schema,
  DatabaseFindingReadResultV1Schema,
  DatabaseInsightBriefBuildInputV1ProtocolSchema,
  type DatabaseCaptureFindingDetailV1,
  type DatabaseFindingBriefBuildInputV1,
  type DatabaseFindingV1,
  type DatabaseInsightBriefBuildInputV1,
  type DatabaseStatsReadV1,
  type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport, ProtocolWorkspaceAddressV1Schema } from '@happier-dev/plugin-sdk/protocol';
import type { SessionInputHandoffInputV1 } from '@happier-dev/plugin-sdk/sessions';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import { TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1, TriageSessionHandoffResultV1Schema } from '@happier-dev/triage-protocol/v1';
import { prepareTriageSessionHandoffV1, TRIAGE_SESSION_HANDOFF_ACTION_REF_V1 } from '@happier-dev/triage-sources/runtime';
import { Action, ErrorState, Menu, Row, Stack, usePluginTranslation, type MenuItem } from '@happier-dev/plugin-ui';
import { isPluginActionConfirmationDeclined, projectPluginActionControlExecutionV1, useExecutePluginAction, usePluginHostApi, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import { buildDatabaseFindingBriefV1, databaseFindingBaseline } from '../../../insights/brief.js';
import { buildDatabaseFindingWorkflowSeed } from '../../../insights/findingEventSource.js';
import { createDatabaseBriefHandoffControl } from '../../../insights/migration.js';
import { databaseBriefComposeError } from '../../actionSettlement.js';
import { useWorkbenchInstance } from '../../hooks.js';
import { statementByKey } from './statements.js';

const buildAction = databaseActionLocalIdV1(DATABASE_INSIGHTS_BRIEF_BUILD_ACTION_ID_V1);
const readAction = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);

export type FindingBriefMenuEntry = Readonly<{
  item: MenuItem;
  onSelect: () => unknown;
}>;

type BriefError = { title: string; details?: string } | PluginActionExecution | null;

/** Use the same Session recipient selection and editable Composer for retained and prepared findings. */
function useExistingSessionBriefCompose(prepare: Parameters<typeof createDatabaseBriefHandoffControl>[0],
  setError: (error: BriefError) => void) {
  const t = usePluginTranslation();
  const host = usePluginHostApi();
  const selectRecipient = async (signal: AbortSignal): Promise<Omit<SessionInputHandoffInputV1, 'input' | 'idempotencyKey'> | null> => {
    setError(null);
    const recipient = await host.selectActionInput({
      hostAction: { action: 'session.transcript.get', projection: 'sessionAddress' },
      sessionCandidateQuery: { workspace: 'any' },
    }, { signal });
    if (recipient.kind !== 'sessionAddress') return null;
    return { v: 1, sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [recipient.session] } }, delivery: 'compose' };
  };
  return createDatabaseBriefHandoffControl(prepare, {
    handoff: selectRecipient, idempotencyKey: () => globalThis.crypto.randomUUID(),
    onSettled(execution) {
      const error = databaseBriefComposeError(execution, t);
      if (error !== undefined) setError(error);
    },
  });
}

function BriefFailure({ error }: Readonly<{ error: BriefError }>) {
  if (!error) return null;
  return 'status' in error ? <Action.Failure execution={error} /> : <ErrorState layout="line" {...error} />;
}

export function CaptureFindingBrief({ finding }: Readonly<{ finding: DatabaseCaptureFindingDetailV1 }>) {
  const t = usePluginTranslation();
  const [error, setError] = React.useState<BriefError>(null);
  const control = useExistingSessionBriefCompose(() => buildDatabaseFindingBriefV1(finding), setError);
  return <Stack gap="small">
    <Row gap="small" align="center" wrap>
      <Action.Control {...control} title={t('plugins.database.insights.sendBrief', 'Send brief')} variant="secondary" />
    </Row>
    <BriefFailure error={error} />
  </Stack>;
}

/**
 * The Session Composer reviews the prepared brief. The finding keeps the
 * destination choices beside its Console and Workflow actions.
 */
export function FindingBrief({ target, recordKey, sourceSelection, sourceBaseline, request, finding, baseline, lead, more, selectedAdvice }: Readonly<{
  target: DatabaseTargetV1; recordKey: string; sourceSelection?: PluginTargetedContributionSelectionV1; request?: DatabaseStatsReadV1;
  sourceBaseline?: Extract<DatabaseInsightBriefBuildInputV1, { sourceSelection: unknown }>['baseline'];
  finding?: DatabaseFindingV1; baseline?: DatabaseFindingBriefBuildInputV1['baseline']; lead?: React.ReactNode;
  /** The subject's quieter actions, alongside the brief's own actions. */
  more?: readonly FindingBriefMenuEntry[];
  selectedAdvice?: Omit<Extract<DatabaseInsightBriefBuildInputV1, { indexAdvice: unknown }>, 'target'>;
}>) {
  const t = usePluginTranslation();
  const host = usePluginHostApi();
  const { client } = useWorkbenchInstance();
  const build = useExecutePluginAction(buildAction);
  const read = useExecutePluginAction(readAction);
  const [error, setError] = React.useState<BriefError>(null);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const closeMore = React.useCallback(() => setMoreOpen(false), []);
  const missing = t('plugins.database.insights.briefUnavailable', 'The finding brief could not be prepared.');
  const prepareInput = async (baseline?: DatabaseFindingBriefBuildInputV1['baseline'], useMountedConnection = true) => {
    if (selectedAdvice) return projectNativeJsonValueForTransport({ target, ...selectedAdvice });
    if (sourceSelection) return projectNativeJsonValueForTransport({ target, recordKey, sourceSelection,
      ...(sourceBaseline === undefined ? {} : { baseline: sourceBaseline }) });
    const subscriptionId = useMountedConnection ? await client.readDemandSubscriptionId?.(target) : undefined;
    return projectNativeJsonValueForTransport({ target, recordKey, request: request ?? statementByKey(recordKey),
      ...(subscriptionId === undefined ? {} : { subscriptionId }), ...(baseline === undefined ? {} : { baseline }) });
  };
  const shownBaseline = baseline ?? (finding && databaseFindingBaseline(finding));
  const prepare = async (signal: AbortSignal) => {
    setError(null);
    let result: Awaited<ReturnType<typeof build.execute>>;
    try {
      const input = await prepareInput(shownBaseline);
      if (signal.aborted) return null;
      result = await build.execute(input, { signal });
    } catch (cause) {
      if (!signal.aborted) setError({ title: missing, details: isPluginError(cause) ? `${cause.code} (${cause.message})`
        : cause instanceof Error ? cause.message : undefined });
      return null;
    }
    if (signal.aborted || result.status === 'pending') return null;
    if (result.status !== 'success') {
      setError('code' in result ? result : { title: missing });
      return null;
    }
    const prepared = DatabaseFindingBriefBuildResultV1Schema.safeParse(result.result);
    if (!prepared.success) { setError({ title: missing }); return null; }
    if (!prepared.data.ok) {
      const failure = prepared.data;
      const details = 'reason' in failure && failure.reason ? `${failure.code} (${failure.reason})` : failure.code;
      setError({ title: missing, details });
      return null;
    }
    return prepared.data.brief;
  };
  const createWorkflow = async () => {
    setError(null);
    const title = t('plugins.database.insights.workflowUnavailable', 'The Workflow editor could not be opened.');
    try {
      let selected = finding;
      if (!selected) {
        const result = await read.execute(await prepareInput());
        if (result.status === 'pending') return;
        if (result.status !== 'success') {
          setError('code' in result ? result : { title });
          return;
        }
        const parsed = DatabaseFindingReadResultV1Schema.safeParse(result.result);
        if (!parsed.success || !parsed.data.ok) {
          setError({ title, details: parsed.success && !parsed.data.ok ? parsed.data.code : undefined });
          return;
        }
        selected = parsed.data.finding;
      }
      const seed = buildDatabaseFindingWorkflowSeed(selected);
      await host.openAutomationEvent(seed);
    } catch (cause) {
      setError({ title, details: isPluginError(cause) ? `${cause.code} (${cause.message})`
        : cause instanceof Error ? cause.message : undefined });
    }
  };
  const settleInvestigation = (execution: PluginUiActionControlExecution) => {
    const result = projectPluginActionControlExecutionV1(execution, t);
    if (isPluginActionConfirmationDeclined(result)) return;
    if ('code' in result) {
      setError(result);
      return;
    }
    const message = t('plugins.database.insights.composerUnavailable', 'The brief could not be opened in the Composer.');
    const value = result.status === 'success' ? result.result : null;
    const configured = value && typeof value === 'object' && 'handoff' in value ? value : null;
    if (configured !== null) {
      const handoff = TriageSessionHandoffResultV1Schema.safeParse(configured.handoff);
      if (handoff.success && (handoff.data.kind === 'composed' || handoff.data.kind === 'cancelled')) {
        setError(null);
        return;
      }
      const failure = 'failure' in configured ? configured.failure : undefined;
      const failureCode = failure && typeof failure === 'object' && 'codes' in failure && Array.isArray(failure.codes)
        ? failure.codes[0] : undefined;
      const unavailable = handoff.success && handoff.data.kind === 'unavailable' ? handoff.data : undefined;
      const code = typeof failureCode === 'string' ? failureCode : unavailable?.detail?.cause
        ?? unavailable?.detail?.reason ?? unavailable?.reason;
      setError(code === 'database_finding_expired'
        ? { title: t('plugins.database.insights.findingExpired', 'This finding has expired. Select a current finding in Insights.') }
        : { title: missing, ...(typeof code === 'string' ? { details: code } : {}) });
      return;
    }
    setError({ title: message });
  };
  const directCompose = useExistingSessionBriefCompose(prepare, setError);
  const { controller: composeController } = directCompose;
  const sendBrief = t('plugins.database.insights.sendBrief', 'Send brief');
  const moreLabel = t('plugins.database.savedQuery.more', 'More');
  const automates = !sourceSelection && !selectedAdvice;
  const prepareInvestigation = async ({ signal }: Readonly<{ signal: AbortSignal }>) => {
    setError(null);
    // The configured Action can outlive this pane and its Resource demand.
    const input = await prepareInput(shownBaseline, false);
    if (signal.aborted) return null;
    const source = DatabaseInsightBriefBuildInputV1ProtocolSchema.parse(input);
    const workspace = target.kind === 'worktree' ? ProtocolWorkspaceAddressV1Schema.safeParse(target.workspace) : null;
    return prepareTriageSessionHandoffV1({ task: 'investigate', configuredActionId: TRIAGE_DEFAULT_INVESTIGATE_ACTION_ID_V1,
      context: { kind: 'databaseFinding', ...(workspace?.success ? { workspace: workspace.data } : {}) },
      evidence: [{ kind: 'databaseFinding', source }],
      sessionChoice: { kind: 'new' }, agentChoice: { kind: 'configured' }, delivery: 'compose' });
  };
  return <Stack gap="small">
    <Row gap="small" align="center" wrap>
      {lead}
      <Action.Control action={TRIAGE_SESSION_HANDOFF_ACTION_REF_V1}
        controller={{ prepare: prepareInvestigation, onSettled: settleInvestigation }}
        title={t('plugins.database.insights.askInvestigation', 'Ask for investigation')} variant="secondary" />
      {automates || (more?.length ?? 0) > 0 ? (
        <Menu open={moreOpen} onOpenChange={setMoreOpen} trigger={moreLabel} triggerAccessibilityLabel={moreLabel}
          testID="database-finding-more" triggerIcon="more" sheet={{ title: moreLabel }}
          items={[
            { id: 'send-brief', label: sendBrief, keepMenuOpen: true,
              action: {
                action: directCompose.action,
                prepare: (_id, options) => composeController.prepare(options),
                onSettled: execution => { closeMore(); composeController.onSettled(execution); },
              } },
            ...(automates ? [{ id: 'workflow', label: finding
              ? t('plugins.database.insights.createWorkflow', 'Create workflow from finding')
              : t('plugins.database.insights.automateStatement', 'Automate…') }] : []),
            ...(more?.map(entry => entry.item) ?? []),
          ]}
          onSelect={id => {
            if (id === 'workflow') {
              void createWorkflow();
              return;
            }
            void more?.find(candidate => candidate.item.id === id)?.onSelect();
          }} />
      ) : <Action.Control {...directCompose} title={sendBrief} variant="secondary" />}
    </Row>
    <BriefFailure error={error} />
  </Stack>;
}
