import * as React from 'react';
import { t } from '@/text';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import {
    useProjectedQualifiedConnectedAccountTargetPresentations,
    type ProjectedQualifiedConnectedAccountTarget,
} from '@/hooks/server/connectedServices/useProjectedQualifiedConnectedAccountTargetPresentations';

import type { ConnectedAccountTitle, SessionModelGatewaySlot, SessionModelProjectionGroup } from './buildSessionModelPickerSections';

type SlotTarget = SessionModelGatewaySlot['target'];

export function connectedAccountModelTargetKey(target: SlotTarget): string {
    return target.kind === 'group'
        ? `group:${buildQualifiedPluginContributionKey(target.service)}:${target.groupId}`
        : `account:${buildQualifiedPluginContributionKey(target.account.service)}:${target.account.accountId}`;
}

/**
 * "ChatGPT · Codex pool": the service, then the pool or Account it is served through. A name that
 * already says its service ("ChatGPT account") stands alone.
 */
function slotHeading(serviceTitle: string, primaryLabel: string): string {
    return primaryLabel === serviceTitle || primaryLabel.startsWith(serviceTitle)
        ? primaryLabel
        : `${serviceTitle} · ${primaryLabel}`;
}

/**
 * Names a Gateway model's vendor slots for the browsing picker, from the Account's own display facts.
 * Returns null while those facts are still loading, so rows do not regroup under placeholder names.
 */
function useModelSlotPresentations(
    groups: readonly Pick<SessionModelProjectionGroup, 'rows'>[],
    serverId: string | null,
    additionalTargets?: readonly SlotTarget[],
) {
    const targets = React.useMemo(() => {
        const byKey = new Map<string, ProjectedQualifiedConnectedAccountTarget>();
        for (const target of additionalTargets ?? []) {
            const key = connectedAccountModelTargetKey(target);
            byKey.set(key, { key, target });
        }
        for (const group of groups) {
            for (const row of group.rows) {
                for (const slot of row.gatewaySlots ?? []) {
                    const key = connectedAccountModelTargetKey(slot.target);
                    if (!byKey.has(key)) byKey.set(key, { key, target: slot.target });
                }
            }
        }
        return [...byKey.values()];
    }, [additionalTargets, groups]);
    const { presentationsByKey, serviceTitleByKey, loading, resolved } = useProjectedQualifiedConnectedAccountTargetPresentations(serverId, targets);
    const slotTitle = React.useMemo(() => {
        if (targets.length === 0 || loading) return undefined;
        return (slot: Pick<SessionModelGatewaySlot, 'target'>) => {
            const key = connectedAccountModelTargetKey(slot.target);
            const presentation = presentationsByKey[key];
            return presentation ? slotHeading(serviceTitleByKey[key] ?? '', presentation.primaryLabel) : null;
        };
    }, [loading, presentationsByKey, serviceTitleByKey, targets.length]);
    const unavailableReason = React.useCallback((target: SlotTarget) => {
        const presentation = presentationsByKey[connectedAccountModelTargetKey(target)];
        return presentation?.unavailableReason ?? (resolved && presentation?.targetMissing
            ? t('connectedServices.purposeTargets.targetMissing') : t('session.startFailure.modelUnavailable'));
    }, [presentationsByKey, resolved]);
    return { slotTitle, unavailableReason };
}

export function useGatewaySlotTitle(groups: readonly Pick<SessionModelProjectionGroup, 'rows'>[], serverId: string | null) {
    return useModelSlotPresentations(groups, serverId).slotTitle;
}

export function useConnectedAccountModelSourceTitle(
    groups: readonly SessionModelProjectionGroup[],
    serverId: string | null,
    additionalTargets?: readonly SlotTarget[],
) {
    const connectedGroups = React.useMemo(() => groups.filter(group => group.connectedAccountTarget !== undefined), [groups]);
    const { slotTitle, unavailableReason } = useModelSlotPresentations(connectedGroups, serverId, additionalTargets);
    const groupTitle = React.useCallback<ConnectedAccountTitle>(group => group.connectedAccountTarget
        ? slotTitle?.({ target: group.connectedAccountTarget }) ?? null : null, [slotTitle]);
    return { groupTitle, slotTitle, unavailableReason };
}
