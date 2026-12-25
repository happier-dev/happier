import * as React from 'react';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';

import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { hasOpenedManagedMachinePresetCreationV1, isOpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1, type OpenedManagedMachinePresetV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { managedCredentialReceiptTargets } from './managedConfigurationPresentation';
import { useMachinePresets } from './useMachinePresets';

const NO_PRESETS: readonly OpenedManagedMachinePresetV1[] = [];

/** The presets in use that create machines with this connected account: removing it stops them. */
export function useMachinePresetsUsingAccount(serverId: string | null | undefined,
    account: QualifiedConnectedAccountRef | null): readonly OpenedManagedMachinePresetV1[] {
    const homeId = account && serverId ? serverId : null;
    const serverIds = React.useMemo(() => homeId ? [homeId] : [], [homeId]);
    const { presetsByServerId } = useMachinePresets(serverIds);
    const presets = homeId ? presetsByServerId[homeId] : undefined;
    return React.useMemo(() => account && presets
        ? presets.filter(isOpenedManagedMachinePresetV1).filter(preset => preset.archivedAt === undefined
            && hasOpenedManagedMachinePresetCreationV1(preset)
            && preset.launch.credentials?.some(credential => 'account' in credential
                && sameQualifiedConnectedAccountRef(credential.account, account)))
        : NO_PRESETS, [account, presets]);
}

/**
 * The person's own presets on this Home whose connected account is gone, by preset id. Another person's account is never
 * on the reader's list, so a Team preset is not judged by it.
 */
export function useMachinePresetsMissingAccount(serverId: string | null | undefined,
    presets: readonly ManagedMachinePresetListEntryV1[] | undefined): ReadonlySet<string> {
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const targets = React.useMemo(() => (presets ?? []).flatMap(preset => preset.owner.kind === 'account'
        && isOpenedManagedMachinePresetV1(preset) && hasOpenedManagedMachinePresetCreationV1(preset)
        ? managedCredentialReceiptTargets(preset.launch).map(target => ({ ...target, key: JSON.stringify([preset.id, target.key]), presetId: preset.id }))
        : []), [presets]);
    const { presentationsByKey, resolved } = useQualifiedConnectedAccountTargetPresentations({ binding, targets });
    return React.useMemo(() => new Set(resolved
        ? targets.filter(target => presentationsByKey[target.key]?.targetMissing).map(target => target.presetId) : []), [presentationsByKey, resolved, targets]);
}
