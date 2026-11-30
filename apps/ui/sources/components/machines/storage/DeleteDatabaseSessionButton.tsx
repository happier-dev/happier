import * as React from 'react';
import { EXTERNAL_SESSION_CANDIDATE_DELETE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { LocalHistorySessionRowV1 } from '@happier-dev/protocol/storage/localHistoryV1';
import { ExternalSessionCandidateDeleteResponseSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';

import { resolveExternalSessionBrowseRpcErrorMessage, resolveExternalSessionBrowseThrownErrorMessage } from '@/components/sessions/external/browse/externalSessionBrowseErrorPresentation';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Modal } from '@/modal';
import { useMachineStorageTarget } from '@/sync/domains/machines/storage/useMachineStorage';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

const execute = createFrontDoorActionExecute();

export function DeleteDatabaseSessionButton(props: Readonly<{
    serverId: string;
    machineId: string;
    row: LocalHistorySessionRowV1;
    sourceLabel: string;
    disabled: boolean;
    onDeleted: () => void;
}>) {
    const [busy, setBusy] = React.useState(false);
    const { key, enabled } = useMachineStorageTarget(props);
    const current = React.useRef<typeof key | null>(null);
    React.useEffect(() => {
        current.current = key;
        return () => { current.current = null; };
    }, [key]);
    const { row, machineId, serverId } = props;
    const source = row.externalSource;
    if (!source) return null;

    async function remove() {
        if (!source || !enabled) return;
        setBusy(true);
        try {
            const confirmed = await Modal.confirm(t('machineStorage.localHistory.databaseDeleteTitle'), t('machineStorage.localHistory.databaseDeleteMessage', {
                title: row.title || row.remoteSessionId, label: props.sourceLabel,
            }), { destructive: true, confirmText: t('common.delete') });
            if (!confirmed || current.current !== key) return;
            const outcome = await execute.confirmed(EXTERNAL_SESSION_CANDIDATE_DELETE_ACTION_ID_V1,
                { machineId, agentId: row.source.agentId, source, remoteSessionId: row.remoteSessionId },
                { surface: 'ui', serverId, ...(key.expectedAccountId ? { expectedAccountId: key.expectedAccountId } : {}) });
            if (current.current !== key) return;
            if (!outcome.ok) {
                Modal.alert(t('machineStorage.localHistory.changeFailed'), resolveExternalSessionBrowseThrownErrorMessage(outcome, 'delete'));
                return;
            }
            const parsed = ExternalSessionCandidateDeleteResponseSchema.safeParse(outcome.result);
            if (parsed.success && parsed.data.ok) {
                props.onDeleted();
                return;
            }
            Modal.alert(t('machineStorage.localHistory.changeFailed'), resolveExternalSessionBrowseRpcErrorMessage(
                parsed.success ? parsed.data.errorCode : 'internal_error', 'delete',
                parsed.success ? { agentError: parsed.data.error } : undefined,
            ));
        } finally {
            if (current.current !== null) setBusy(false);
        }
    }

    return <TextLinkButton size="meta" label={t('machineStorage.localHistory.databaseDelete')} disabled={props.disabled || busy || !enabled}
        onPress={() => fireAndForget(remove(), { tag: 'StorageAgentSessions.delete' })} />;
}
