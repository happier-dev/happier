import { SELECTION_BAR_LIST_TYPES } from '@/components/ui/selection/selectionBarListTypes';
import * as React from 'react';
import { useListSelectionBarPresence } from '@happier-dev/plugin-ui/advanced';
import { useListMultiSelectionController, useListMultiSelectionStoreSnapshot, type ListMultiSelectionStore } from '@happier-dev/plugin-ui/components';

import { SelectionActionBar } from '@/components/ui/selection/SelectionActionBar';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { Modal } from '@/modal';
import { Icon } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { ApiTokenSettingsController, ApiTokenSettingsDestructiveTarget, ApiTokenSettingsErrorCode, ApiTokenSettingsToken } from './apiTokenSettingsController';
import { apiTokenDisplayName, resolveApiTokenOperationErrorMessageKey } from './apiTokenSettingsPresentation';
import { confirmForCapturedAccount } from './confirmForCapturedAccount';
import { useApiTokenSettingsControllerState } from './useApiTokenSettingsControllerState';

/** The page and its alternate rail own separate presented lists, backed by the shared selection owner. */
export function useApiTokenListSelection(tokens: readonly ApiTokenSettingsToken[]): ListMultiSelectionStore {
    const scope = useActiveServerAccountScope();
    const keys = React.useMemo(() => tokens.map(token => token.tokenId), [tokens]);
    return useListMultiSelectionController({ scopeKey: JSON.stringify([scope?.serverId, scope?.accountId]),
        visibleOrderedKeys: keys, eligibleKeys: keys });
}

/** Selected revocation keeps the ordinary controller's Action admission and per-token failures. */
export function ApiTokenListSelection(props: Readonly<{
    controller: ApiTokenSettingsController;
    store: ListMultiSelectionStore;
    tokens: readonly ApiTokenSettingsToken[];
    testID: string;
}>) {
    useListSelectionBarPresence(props.store);
    const selection = useListMultiSelectionStoreSnapshot(props.store);
    const state = useApiTokenSettingsControllerState(props.controller);
    const [running, setRunning] = React.useState(false);
    const [failures, setFailures] = React.useState<Readonly<{
        target: ApiTokenSettingsDestructiveTarget;
        rows: readonly Readonly<{ tokenId: string; label: string; code: ApiTokenSettingsErrorCode | null }>[];
    }> | null>(null);
    const revoke = async () => {
        if (running) return;
        const targets = props.tokens.filter(token => selection.selectedKeys.has(token.tokenId));
        if (!targets.length) return;
        setRunning(true);
        try {
            const target = await confirmForCapturedAccount(props.controller, () => Modal.confirm(
                `${t('settingsApiTokens.revoke.confirm')} · ${t('sessionsList.selectionSelectedCount', { count: targets.length })}`,
                t('settingsApiTokens.revoke.body'),
                { confirmText: t('settingsApiTokens.revoke.confirm'), destructive: true },
            ));
            if (!target) return;
            setFailures(null);
            const failed: { tokenId: string; label: string; code: ApiTokenSettingsErrorCode | null }[] = [];
            // The controller has one active mutation slot. Read its cause before the next token replaces it.
            for (const token of targets) {
                const revoked = await props.controller.revokeToken(token.tokenId, target, { confirmed: true });
                if (!target.isCurrent()) return;
                if (!revoked) {
                    failed.push({ tokenId: token.tokenId, label: apiTokenDisplayName(token), code: props.controller.getState().operationError });
                    // The selected list owns these failures and presents each with its token label.
                    props.controller.clearOperationFeedback();
                }
            }
            setFailures({ target, rows: failed });
        } finally { setRunning(false); }
    };
    // Failures flow under the list; the bar floats over the page's frame, the parent of both.
    return <>
        {(failures?.target.isCurrent() ? failures.rows : []).map(failure => <SurfaceStateCard key={failure.tokenId} testID={`${props.testID}-failure:${failure.tokenId}`}
            kind="error" size="line" title={failure.label} reason={t(resolveApiTokenOperationErrorMessageKey(failure.code))}
            diagnosticCode={failure.code ?? undefined} accessibilitySemantics="alert" />)}
        <SelectionActionBar listType={SELECTION_BAR_LIST_TYPES.apiTokens} testID={props.testID} visible={selection.count > 0}
            label={t('sessionsList.selectionSelectedCount', { count: selection.count })} count={selection.count}
            actions={[{ id: 'revoke', label: t('settingsApiTokens.revoke.confirm'), testID: `${props.testID}-revoke`,
                renderIcon: (color: string, size: number) => <Icon name="key" size={size} color={color} />,
                emphasis: 'destructive', busy: running, disabled: running || state.operation !== null || state.createPending || state.phase === 'loading', onPress: revoke }]}
            dismiss={{ label: t('common.cancel'), disabled: running, onPress: () => { props.store.exit(); setFailures(null); } }} />
    </>;
}
