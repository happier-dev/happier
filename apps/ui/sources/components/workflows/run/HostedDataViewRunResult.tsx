import * as React from 'react';
import { SessionBoardDeclarativeContent } from '@/components/sessions/board/SessionBoardDeclarativeContent';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { DatabaseStatementResultV1Schema } from '@happier-dev/plugin-sdk/database';
import { HappierDataTable } from '@happier-dev/plugin-ui/presentation';
import { HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionIdsV1';
import { HostedDataViewReadResultV1Schema, type HostedDataViewReadResultV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { usePublishCurrentUiContext } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import { usePluginUiTheme } from '@/components/plugins/surfaces/pluginUiThemeProjection';
import { useSideChat } from '@/components/sessions/sideChat/SideChatProvider';
import { Item } from '@/components/ui/lists/Item';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { Text } from '@/components/ui/text/Text';
import { getAutomationRunDetail } from '@/sync/api/automations/apiAutomations';
import { listAutomationDefinitionRuns } from '@/sync/api/automations/apiAutomationRuns';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readInstalledBrokerClient } from '@/sync/runtime/installedBrokerClient';
import { mustCreateHostedDataViewAutomationAgain, newHostedDataViewAutomationDraft, renewHostedDataViewAutomation } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { openHostedDataViewRunResult } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

import { formatWorkflowProblemMessage, hostedWorkflowNeedsNewBrokerConsent, isHostedWorkflowLoginIneligible } from '../presentation/workflowProblemPresentation';

type ReadState = { kind: 'closed' | 'loading' | 'unavailable' | 'failed' }
    | { kind: 'open'; result: Extract<HostedDataViewReadResultV1, { ok: true; projection: unknown }> };
type RenewalState = { kind: 'ready' | 'renewing' | 'renewed' } | { kind: 'failed'; message: string };
type RenewalTarget = Readonly<{ automationId: string; artifactId: string; triggerId?: string; runCreatedAt: number; reason: string }>;

/** A presentation affordance for the worker's typed hosted View and saved-login failures. */
export function getHostedDataViewRenewalReason(code: string | null): string | null {
    if (code === 'data_view_rearm_required' || hostedWorkflowNeedsNewBrokerConsent(code)) {
        return t('workflows.bi.hostedResultNeedsRearm');
    }
    if (code === 'resource_changed' || isHostedWorkflowLoginIneligible(code)) {
        return t('workflows.triggers.hosted.cloudReadableLogin');
    }
    return code === 'data_view_revision_invalidated' ? t('workflows.bi.hostedResultNeedsConsent') : null;
}

async function findPreviousResultRun(
    failedRunId: string,
    renewal: RenewalTarget,
    accountLifetime: ServerAccountScopeLifetime,
    signal: AbortSignal,
): Promise<string | null> {
    const transport = await captureActionAccountTransport(accountLifetime.scope, signal);
    try {
        const requestContext = { ...transport, serverId: accountLifetime.scope.serverId, invocationSignal: signal };
        let cursor: string | null = failedRunId;
        while (cursor !== null) {
            const page = await listAutomationDefinitionRuns({
                credentials: transport.credentials, automationId: renewal.automationId, cursor, requestContext, signal,
            });
            for (const run of page.runs) {
                if (run.state !== 'succeeded') continue;
                const detail = await getAutomationRunDetail(transport.credentials, renewal.automationId, run.id, requestContext);
                if (detail.hostedDataViewArtifactId === renewal.artifactId) return detail.id;
            }
            cursor = page.nextCursor;
        }
        return null;
    } finally {
        transport.dispose();
    }
}

function HostedDatabaseResult({ projection }: Readonly<{ projection: unknown }>) {
    const { theme } = useUnistyles();
    const pluginTheme = usePluginUiTheme(theme);
    const table = React.useMemo(() => {
        const parsed = DatabaseStatementResultV1Schema.safeParse(projection);
        if (!parsed.success) return null;
        return {
            columns: parsed.data.columns.map((column, index) => ({
                label: column.name || t('workflows.bi.resultColumn', { number: index + 1 }),
            })),
            rows: parsed.data.rows.map(row => row.cells.map(cell => {
                if (cell.type === 'null') return 'NULL';
                if (cell.type === 'binary' || (cell.type === 'partial' && cell.valueType === 'binary')) {
                    return t('workflows.bi.resultBinary');
                }
                return String(cell.value);
            })),
            incomplete: parsed.data.completeness.complete ? undefined
                : parsed.data.completeness.reason === 'response_envelope'
                    ? t('workflows.bi.resultFirstRows', { rows: parsed.data.rows.length }) : t('workflows.bi.resultIncomplete'),
        };
    }, [projection]);
    if (!table) return <Text>{t('workflows.bi.hostedResultFailed')}</Text>;
    if (!table.rows.length) return <Text>{t('workflows.bi.resultNoRows')}</Text>;
    return <HappierDataTable testID="hosted-data-view-result-table" theme={pluginTheme}
        label={t('workflows.bi.hostedResultTitle')} columns={table.columns} rows={table.rows}
        incomplete={table.incomplete} columnsOverflow="scroll" />;
}

export function HostedDataViewRunResult({ runId, accountLifetime, focused, renewal }: Readonly<{
    runId: string;
    accountLifetime: ServerAccountScopeLifetime;
    focused: boolean;
    renewal?: RenewalTarget;
}>) {
    const [state, setState] = React.useState<ReadState>({ kind: 'closed' });
    const [renewalState, setRenewalState] = React.useState<RenewalState>({ kind: 'ready' });
    const renewalDraft = React.useRef<ReturnType<typeof newHostedDataViewAutomationDraft> | null>(null);
    const [execute] = React.useState(() => createFrontDoorActionExecute());
    const request = React.useRef<AbortController | null>(null);
    const sideChat = useSideChat();
    const recordRef = React.useMemo(() => ({ kind: 'hostedDataViewRun', id: runId }), [runId]);
    const result = focused && state.kind === 'open' && accountLifetime.isCurrent() ? state.result : null;
    const reportDocument = result?.reportSnapshot?.preview.document;
    const chartDocument = reportDocument?.root.kind === 'chart' ? reportDocument : undefined;
    const currentResult = renewal ? null : result;
    const context = React.useMemo(() => currentResult ? {
        recordRef,
        recordScope: accountLifetime.scope,
        entity: { kind: recordRef.kind, label: t('workflows.bi.hostedResultTitle'),
            reference: { runId: recordRef.id, viewId: currentResult.viewId } },
    } : null, [accountLifetime.scope, recordRef, currentResult]);
    usePublishCurrentUiContext(context);

    const [createAgain, setCreateAgain] = React.useState(false);
    const renewalAutomationId = renewal?.automationId;
    React.useEffect(() => {
        if (!renewalAutomationId || !focused) return;
        const controller = new AbortController();
        // Until this answers, or if it can't, the renewal itself still says the same.
        void mustCreateHostedDataViewAutomationAgain(renewalAutomationId, { accountLifetime, signal: controller.signal })
            .then(value => { if (!controller.signal.aborted && accountLifetime.isCurrent()) setCreateAgain(value); }, () => {});
        return () => controller.abort();
    }, [accountLifetime, focused, renewalAutomationId]);

    React.useEffect(() => {
        const retirement = accountLifetime.onRetire(() => {
            request.current?.abort();
            renewalDraft.current = null;
            setRenewalState({ kind: 'ready' });
            setState({ kind: 'closed' });
        });
        return () => {
            retirement.dispose();
            request.current?.abort();
            request.current = null;
        };
    }, [accountLifetime]);

    const read = async () => {
        if (request.current || !accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        request.current = controller;
        setState({ kind: 'loading' });
        const update = (next: ReadState) => {
            if (!controller.signal.aborted && accountLifetime.isCurrent()) setState(next);
        };
        try {
            const resultRunId = renewal ? await findPreviousResultRun(runId, renewal, accountLifetime, controller.signal) : runId;
            if (!resultRunId) {
                update({ kind: 'unavailable' });
                return;
            }
            const response = await execute(HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1, { runId: resultRunId }, {
                surface: 'ui', serverId: accountLifetime.scope.serverId,
                expectedAccountId: accountLifetime.scope.accountId, signal: controller.signal,
            });
            const parsed = response.ok ? HostedDataViewReadResultV1Schema.safeParse(response.result) : null;
            if (parsed?.success && parsed.data.ok) {
                const opened = 'sealedProjection' in parsed.data
                    ? await openHostedDataViewRunResult(parsed.data, { accountLifetime, signal: controller.signal }) : parsed.data;
                update(opened ? { kind: 'open', result: opened } : { kind: 'unavailable' });
                return;
            }
            const code = parsed?.success && !parsed.data.ok ? parsed.data.code : !response.ok ? response.errorCode : undefined;
            update({ kind: code === 'data_view_result_not_found' || code === 'data_view_result_unavailable'
                ? 'unavailable' : 'failed' });
        } catch {
            update({ kind: 'failed' });
        } finally {
            if (request.current === controller) request.current = null;
        }
    };

    const renew = async () => {
        if (!renewal || request.current || renewalState.kind === 'renewed' || !accountLifetime.isCurrent()) return;
        const controller = new AbortController();
        request.current = controller;
        setRenewalState({ kind: 'renewing' });
        const isCurrent = () => !controller.signal.aborted && accountLifetime.isCurrent();
        try {
            renewalDraft.current ??= newHostedDataViewAutomationDraft(renewal.artifactId);
            const accepted = await renewHostedDataViewAutomation(renewal, renewalDraft.current, { accountLifetime, signal: controller.signal });
            if (isCurrent()) setRenewalState({ kind: accepted ? 'renewed' : 'ready' });
        } catch (error) {
            if (isCurrent()) setRenewalState({ kind: 'failed', message: formatWorkflowProblemMessage(error) });
        } finally {
            if (request.current === controller) request.current = null;
        }
    };

    return (
        <View>
            {renewal && (renewalState.kind === 'renewed'
                ? <Item testID="hosted-data-view-result-renewed"
                    title={t('workflows.bi.hostedResultRenewed')} mode="info" showChevron={false} />
                : createAgain ? <Item testID="hosted-data-view-result-create-again"
                    title={t('workflows.bi.hostedResultCreateAgain')} titleLines={0} mode="info" showChevron={false} />
                : readInstalledBrokerClient() === null ? <Item testID="hosted-data-view-result-renew"
                    title={t('workflows.bi.hostedResultRenew')} subtitle={t('workflows.bi.hostedBrokerSignerUnavailable')}
                    mode="info" showChevron={false} />
                : <Item testID="hosted-data-view-result-renew"
                    title={t(renewalState.kind === 'renewing' ? 'workflows.bi.hostedResultRenewing' : 'workflows.bi.hostedResultRenew')}
                    subtitle={renewalState.kind === 'failed' ? renewalState.message : renewal.reason}
                    disabled={renewalState.kind === 'renewing' || state.kind === 'loading'} onPress={() => { void renew(); }} />)}
            {result ? (
                <>
                    <Item testID="hosted-data-view-result"
                        title={t(renewal ? 'workflows.bi.hostedPreviousResultTitle' : 'workflows.bi.hostedResultTitle')}
                        subtitle={result.sourceRevision === undefined ? undefined
                            : t('workflows.bi.savedQueryRevision', { revision: result.sourceRevision })}
                        mode="info" showChevron={false}
                        rightElement={currentResult && sideChat ? <SectionActionButton title={t('sideChat.new')} onPress={() => {
                            if (accountLifetime.isCurrent()) sideChat.openDraft(accountLifetime.scope, { params: {}, recordRef });
                        }} /> : undefined}
                    />
                    {chartDocument && <SessionBoardDeclarativeContent testID="hosted-data-view-result-chart"
                        document={chartDocument} actionBinding={null} snapshot />}
                    {result.sourceKind === 'database_query' ? <HostedDatabaseResult projection={result.projection} />
                        : !chartDocument && <Text selectable>{JSON.stringify(result.projection, null, 2)}</Text>}
                </>
            ) : <Item testID="hosted-data-view-result-open"
                title={t(renewal ? 'workflows.bi.hostedPreviousResult' : 'workflows.bi.hostedResult')}
                subtitle={state.kind === 'unavailable' ? t('workflows.bi.hostedResultUnavailable')
                    : state.kind === 'failed' ? t('workflows.bi.hostedResultFailed') : undefined}
                disabled={state.kind === 'loading' || renewalState.kind === 'renewing'} onPress={() => { void read(); }} />}
        </View>
    );
}
