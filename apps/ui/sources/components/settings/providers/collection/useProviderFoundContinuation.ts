import * as React from 'react';
import { createProviderErrorV1, type ProviderErrorV1 } from '@happier-dev/protocol/providers/errors';
import { PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1 } from '@happier-dev/protocol/providers/providerActionsV1';
import type { ProviderDiscoveryCandidateV1 } from '@happier-dev/protocol/providers/detection/v1';

import { randomUUID } from '@/platform/randomUUID';
import type { ProviderSettingsTargetV1 } from '@/providers/hooks/targetMachine';
import { useProviderConnectionMutation } from '@/providers/hooks/useProviderConnectionMutation';
import type { ProviderConnectionRefreshScope } from '@/providers/hooks/useProviderConnections';
import { t } from '@/text';

import { newProviderRoute, providerCandidatePendingKey, providerInstallationPendingKey } from './providerCollectionModel';

type ProviderFoundContinuation = Readonly<{
    mutation: ReturnType<typeof useProviderConnectionMutation>;
    selectionError: ProviderErrorV1 | null;
    connectDetectedCandidate: (candidate: ProviderDiscoveryCandidateV1, onConnected?: (connectionId: string) => void) => ReturnType<ReturnType<typeof useProviderConnectionMutation>['run']>;
    startLocalInstallation: (installation: Readonly<{ contributionKey: string }>) => ReturnType<ReturnType<typeof useProviderConnectionMutation>['run']>;
}>;

/** What setting up one catalog or found provider starts from. */
export type ProviderSetupDraft = Readonly<{ contributionKey: string; candidateId?: string; displayName?: string | null }>;

/** The page address of a setup draft, for hosts that set a provider up on its own page. */
export function providerSetupDraftRoute(draft: ProviderSetupDraft, machine: ProviderSettingsTargetV1['selection']['initialTarget']): string {
    return newProviderRoute(draft.contributionKey, { candidateId: draft.candidateId, displayName: draft.displayName, machine });
}

/** The collection and Add picker share the existing exact-Machine enable/start/authoring continuation. */
export function useProviderFoundContinuation(input: Readonly<{
    target: ProviderSettingsTargetV1;
    refresh: (scope?: ProviderConnectionRefreshScope) => Promise<void>;
    openDraft: (draft: ProviderSetupDraft) => void;
    openConnection: (connectionId: string) => void;
}>): ProviderFoundContinuation {
    const { machineId, resolveCurrentTarget, accountServerId: serverId, accountAddressAvailable } = input.target;
    const mutation = useProviderConnectionMutation({ resolveTarget: resolveCurrentTarget, serverId,
        initiatingLifetime: accountAddressAvailable ? undefined : null, refresh: input.refresh });
    const [selectionError, setSelectionError] = React.useState<ProviderErrorV1 | null>(null);
    const connectDetectedCandidate = async (candidate: ProviderDiscoveryCandidateV1, onConnected?: (connectionId: string) => void) => {
        if (!machineId || !resolveCurrentTarget()) return null;
        setSelectionError(null);
        const candidateId = candidate.candidateId;
        if (!candidateId) {
            setSelectionError(createProviderErrorV1('provider_authorization_changed', {
                machineId,
                ...(candidate.connection.status === 'matched' ? { connectionId: candidate.connection.connectionId } : {}),
            }));
            return null;
        }
        const openAuthoringDraft = (displayName: string | null) => input.openDraft({
            contributionKey: candidate.contributionKey, candidateId, displayName });
        if (candidate.connection.status === 'requires_named_connection') {
            openAuthoringDraft(t('settingsProviders.local.defaultConnectionName', { provider: candidate.providerName }));
            return null;
        }
        const connectionId = candidate.connection.status === 'matched' ? candidate.connection.connectionId : `pc_${randomUUID()}`;
        const result = await mutation.run({ action: 'enableDetected', machineId, connectionId, candidateId,
            displayName: null, savedSecretId: null }, providerCandidatePendingKey(candidate), {
            presentUserConfirmation: { actionId: PROVIDER_CONNECTION_ACTION_ID_BY_OPERATION_V1.enableDetected },
            onSuccess: onConnected ? result => { if ('connection' in result) onConnected(result.connection.connectionId); } : undefined,
        });
        if (result?.status === 'error' && result.error.code === 'provider_secret_missing') {
            if (candidate.connection.status === 'matched') input.openConnection(candidate.connection.connectionId);
            else openAuthoringDraft(null);
            mutation.clearError();
        }
        return result;
    };
    const startLocalInstallation = async (installation: Readonly<{ contributionKey: string }>) => {
        if (!machineId) return null;
        return await mutation.run({ action: 'startLocal', machineId, contributionKey: installation.contributionKey },
            providerInstallationPendingKey(installation.contributionKey));
    };
    return { mutation, selectionError, connectDetectedCandidate, startLocalInstallation };
}
