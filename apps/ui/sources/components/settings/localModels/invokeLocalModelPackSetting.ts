import { getModelPackCatalogEntry, isPublishedModelPackCatalogEntry, resolveCanonicalModelPackId, type ModelPackCatalogEntry } from '@happier-dev/protocol/modelPacks/catalog';

import type { SettingOperationContext, SettingOperationResult } from '@/components/settings/catalog/settingDeclarations';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';
import { machineRpcWithServerScope } from '@/sync/runtime/orchestration/serverScopedRpc/serverScopedMachineRpc';
import { DaemonVoiceInferenceClient } from '@/voice/runtime/daemonInference/DaemonVoiceInferenceClient';
import { readDaemonVoiceInferenceClientErrorCode } from '@/voice/runtime/daemonInference/daemonVoiceInferenceErrors';
import { buildModelCatalogRowsForKind } from '@/voice/settings/panels/modelCatalog/buildModelCatalogRows';
import { captureDaemonVoiceModelCatalogObservation } from '@/voice/settings/panels/modelCatalog/daemonVoiceModelCatalogObservation';
import { invokeDaemonModelPackOperation } from '@/voice/settings/panels/modelCatalog/invokeDaemonModelPackOperation';
import { invokeVoiceDeviceModelPackOperation } from '@/voice/settings/voiceDeviceModelPackOperation';

export function isDeviceCatalogEntry(entry: ModelPackCatalogEntry): entry is ModelPackCatalogEntry & { kind: 'stt_sherpa' | 'tts_sherpa' } {
    return (entry.kind === 'stt_sherpa' || entry.kind === 'tts_sherpa') && isPublishedModelPackCatalogEntry(entry);
}

export async function invokeLocalModelPackSetting(
    operation: 'install' | 'remove', context: SettingOperationContext,
): Promise<SettingOperationResult> {
    const { input, signal, accountScope } = context;
    if (input?.kind !== 'model_pack') return { status: 'unavailable', reason: 'model_pack_unselected' };
    const packId = resolveCanonicalModelPackId(input.packId);
    const presentation = context.services?.voiceModelPackPresentation;
    const isCurrent = () => !signal?.aborted && context.isCurrent() && presentation?.isCurrent() !== false;
    if (!isCurrent()) return { status: 'cancelled' };
    try {
        const { machineId } = input;
        if (!machineId) {
            const entry = getModelPackCatalogEntry(packId);
            if (!entry || !isDeviceCatalogEntry(entry)) return { status: 'unavailable', reason: 'model_pack_unavailable' };
            return await invokeVoiceDeviceModelPackOperation({ operation, packId, role: entry.kind, signal, isCurrent,
                confirmation: presentation?.confirmation });
        }
        if (!accountScope) return { status: 'unavailable', reason: 'setting_not_bound' };
        const active = captureActiveServerAccountScopeLifetime();
        const account = areServerAccountScopesEqual(active?.scope, accountScope)
            ? active : readCurrentServerCredentialAccountScopeLifetime(accountScope.serverId);
        if (!account || !areServerAccountScopesEqual(account.scope, accountScope)) {
            return { status: 'unavailable', reason: 'setting_not_bound' };
        }

        const scope = { machineId };
        const client = new DaemonVoiceInferenceClient({
            resolveVoiceHomeDaemonMachineId: () => machineId,
            isRuntimeFeatureEnabled: ({ featureId }) => context.isFeatureEnabled?.(featureId) ?? Promise.resolve(false),
            machineRpcWithServerScope: request => machineRpcWithServerScope({ ...request, ...accountScope }),
        });
        const observation = captureDaemonVoiceModelCatalogObservation(machineId, account);
        const snapshot = observation.getSnapshot();
        const statuses = presentation && !snapshot.stale && !snapshot.errorCode ? snapshot.statuses
            : await observation.read({ client, packIds: [packId], isCurrent, signal });
        if (!statuses || !isCurrent()) return { status: 'cancelled' };
        const statusByPackId = new Map(statuses.map(status => [resolveCanonicalModelPackId(status.packId), status]));
        const status = statusByPackId.get(packId);
        const kind = status ? status.kind : getModelPackCatalogEntry(packId)?.kind;
        const row = kind !== undefined ? buildModelCatalogRowsForKind(kind, statusByPackId, null, false, null)
            .find(candidate => candidate.packId === packId) : null;
        return row ? await invokeDaemonModelPackOperation({ operation, row, client, observation, scope, signal, isCurrent,
            confirmation: presentation?.confirmation, installSignal: presentation?.daemonInstallSignal })
            : { status: 'unavailable', reason: 'model_pack_unavailable' };
    } catch (error) {
        presentation?.onError?.(error);
        return isCurrent() ? { status: 'unavailable', reason: readDaemonVoiceInferenceClientErrorCode(error) }
            : { status: 'cancelled' };
    }
}
