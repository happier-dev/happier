import * as React from 'react';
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
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';

type ReadState = { kind: 'closed' | 'loading' | 'unavailable' | 'failed' }
    | { kind: 'open'; result: Extract<HostedDataViewReadResultV1, { ok: true }> };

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
            incomplete: !parsed.data.completeness.complete,
        };
    }, [projection]);
    if (!table) return <Text>{t('workflows.bi.hostedResultFailed')}</Text>;
    if (!table.rows.length) return <Text>{t('workflows.bi.resultNoRows')}</Text>;
    return <HappierDataTable testID="hosted-data-view-result-table" theme={pluginTheme}
        label={t('workflows.bi.hostedResultTitle')} columns={table.columns} rows={table.rows}
        incomplete={table.incomplete ? t('workflows.bi.resultIncomplete') : undefined} />;
}

export function HostedDataViewRunResult({ runId, accountLifetime, focused }: Readonly<{
    runId: string;
    accountLifetime: ServerAccountScopeLifetime;
    focused: boolean;
}>) {
    const [state, setState] = React.useState<ReadState>({ kind: 'closed' });
    const [execute] = React.useState(() => createFrontDoorActionExecute());
    const request = React.useRef<AbortController | null>(null);
    const sideChat = useSideChat();
    const recordRef = React.useMemo(() => ({ kind: 'hostedDataViewRun', id: runId }), [runId]);
    const result = focused && state.kind === 'open' && accountLifetime.isCurrent() ? state.result : null;
    const context = React.useMemo(() => result ? {
        recordRef,
        entity: { kind: recordRef.kind, label: t('workflows.bi.hostedResultTitle'),
            reference: { runId: recordRef.id, viewId: result.viewId } },
    } : null, [recordRef, result]);
    usePublishCurrentUiContext(context);

    React.useEffect(() => {
        const retirement = accountLifetime.onRetire(() => {
            request.current?.abort();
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
            const response = await execute(HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1, { runId }, {
                surface: 'ui', serverId: accountLifetime.scope.serverId,
                expectedAccountId: accountLifetime.scope.accountId, signal: controller.signal,
            });
            const parsed = response.ok ? HostedDataViewReadResultV1Schema.safeParse(response.result) : null;
            if (parsed?.success && parsed.data.ok) {
                update({ kind: 'open', result: parsed.data });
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

    if (result) {
        return (
            <View>
                <Item testID="hosted-data-view-result"
                    title={t('workflows.bi.hostedResultTitle')}
                    mode="info" showChevron={false}
                    rightElement={sideChat ? <SectionActionButton title={t('sideChat.new')} onPress={() => {
                        if (accountLifetime.isCurrent()) sideChat.openDraft(accountLifetime.scope, { params: {}, recordRef });
                    }} /> : undefined}
                />
                {result.sourceKind === 'database_query' ? <HostedDatabaseResult projection={result.projection} />
                    : <Text selectable>{JSON.stringify(result.projection, null, 2)}</Text>}
            </View>
        );
    }

    return (
        <View>
            <Item testID="hosted-data-view-result-open" title={t('workflows.bi.hostedResult')}
                subtitle={state.kind === 'unavailable' ? t('workflows.bi.hostedResultUnavailable')
                    : state.kind === 'failed' ? t('workflows.bi.hostedResultFailed') : undefined}
                disabled={state.kind === 'loading'} onPress={() => { void read(); }} />
        </View>
    );
}
