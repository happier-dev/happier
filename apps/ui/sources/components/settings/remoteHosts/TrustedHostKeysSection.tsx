import * as React from 'react';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Modal } from '@/modal';
import { t } from '@/text';
import { getDefaultSystemTaskRunner } from '@/components/systemTasks';
import { SettingRow, SettingSection } from '@/components/settings/shell/SettingRow';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { resolveActionExecutionErrorMessage, resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { ActionApprovalPendingNotice } from '@/components/approvals/ActionApprovalPendingNotice';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/remoteHosts/remoteHostActionsV1';

import { REMOTE_HOSTS_ACCESS_SETTINGS } from './remoteHostsSettings';

type TrustedHostKey = { host: string; port: number; algorithm: string; fingerprintSha256: string };
const listAction = 'remote_hosts.trusted_keys.list';

export const TrustedHostKeysSection = React.memo(function TrustedHostKeysSection() {
    const router = useRouter();
    const scope = useActiveServerAccountScope();
    const execution = useMountedActionExecution(scope);
    const { executeForPresentation, isCurrent, ready } = execution;
    const [records, setRecords] = React.useState<readonly TrustedHostKey[] | null>(null);
    const [readError, setReadError] = React.useState<string | null>(null);
    const refresh = React.useCallback(async () => {
        setReadError(null);
        try {
            const result = await executeForPresentation(listAction, {});
            if (!result) return;
            if (!result.ok) {
                setReadError(resolveActionExecutionFailureMessage(result, t('common.requestFailed')) ?? t('common.requestFailed'));
                return;
            }
            const receipt = REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1[listAction].parse(result.result);
            if (receipt.status === 'listed') setRecords(receipt.keys);
            else setReadError(resolveActionExecutionErrorMessage({
                code: receipt.status === 'unavailable' ? receipt.reason : receipt.status,
            }, t('common.requestFailed')));
        } catch (error) {
            if (isCurrent()) setReadError(resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
        }
    }, [executeForPresentation, isCurrent]);
    React.useEffect(() => {
        if (ready) void refresh();
    }, [ready, refresh]);

    const remove = async (input: { key: TrustedHostKey } | { keys: readonly TrustedHostKey[] }) => {
        try {
            const id = 'key' in input ? 'remote_hosts.trusted_keys.remove' : 'remote_hosts.trusted_keys.clear';
            const result = await execution.executeForPresentation(id, input);
            if (!result) return;
            if (!result.ok) {
                Modal.alert(t('common.error'), resolveActionExecutionFailureMessage(result, t('common.requestFailed')) ?? t('common.requestFailed'));
                return;
            }
            const receipt = REMOTE_HOST_ACTION_OUTPUT_SCHEMAS_V1[id].parse(result.result);
            if (receipt.status === 'removed') {
                await refresh();
            } else if (receipt.status === 'conflict' || (receipt.status === 'unavailable'
                && (receipt.reason === 'trusted_host_key_changed' || receipt.reason === 'trusted_host_keys_changed'))) {
                await refresh();
                Modal.alert(t('common.error'), t('approvals.conflictFailure'));
            } else {
                const code = receipt.status === 'unavailable' ? receipt.reason : receipt.status;
                Modal.alert(t('common.error'), resolveActionExecutionErrorMessage({ code }, t('common.requestFailed')));
            }
        } catch (error) {
            if (execution.isCurrent()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('common.requestFailed')));
        }
    };
    return (
        <SettingSection section={REMOTE_HOSTS_ACCESS_SETTINGS.sectionRefs.trustedHostKeys}>
            <ItemGroup
                title={t('settings.remoteHostsTrustedHostKeysTitle')}
                description={getDefaultSystemTaskRunner().mode === 'tauri'
                    ? t('settingsRemoteHostsPage.trustedHostKeysDesktopDescription', { setupAction: t('settings.remoteHostsSetupAsMachineTitle') })
                    : t('settingsRemoteHostsPage.trustedHostKeysDescription')}
            >
                {execution.approval.approvalPending && execution.approval.approvalId && scope ? <ActionApprovalPendingNotice
                    message={t('approvals.title')} onOpenApproval={() => router.pushRetainingCurrent(`/inbox/approvals/${encodeURIComponent(execution.approval.approvalId!)}?serverId=${encodeURIComponent(scope.serverId)}`)} /> : null}
                {readError ? <Item
                    title={readError}
                    subtitle={t('common.retry')}
                    showChevron={false}
                    onPress={() => { void refresh(); }}
                /> : null}
                {records === null && !readError ? <Item title={t('common.loading')} mode="info" showChevron={false} /> : null}
                {records?.length === 0 && !readError ? <Item
                    testID="settings.remoteHosts.trustedHostKeys.empty"
                    title={t('settingsRemoteHostsPage.trustedHostKeysEmpty')}
                    titleLines={0}
                    mode="info"
                    showChevron={false}
                /> : null}
                {records?.map((record) => (
                    <Item
                        key={`${record.host}:${record.port}:${record.algorithm}:${record.fingerprintSha256}`}
                        title={`${record.host}:${record.port}`}
                        subtitle={`${record.algorithm}\n${record.fingerprintSha256}`}
                        subtitleLines={0}
                        showChevron={false}
                        onPress={() => {
                            void remove({ key: record });
                        }}
                    />
                ))}
                {records && records.length > 0 ? <SettingRow
                    testID="settings.remoteHosts.trustedHostKeys.clear"
                    setting={REMOTE_HOSTS_ACCESS_SETTINGS.settings.clearTrustedHostKeys}
                    destructive
                    showChevron={false}
                    onPress={() => {
                        void remove({ keys: records });
                    }}
                /> : null}
            </ItemGroup>
        </SettingSection>
    );
});
