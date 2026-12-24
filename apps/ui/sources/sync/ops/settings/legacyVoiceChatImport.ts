import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { SettingsMutationServices } from '@/components/settings/catalog/settingDeclarations';
import type { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

/** Finish selecting an Agent for a Voice connection created by Account Settings upgrade. */
export function createLegacyVoiceChatSelectionPreparer(
  account: Awaited<ReturnType<typeof captureLazyActionAccountContext>> | null,
  readCatalog: NonNullable<SettingsMutationServices['readAgentCatalog']>,
): NonNullable<SettingsMutationServices['prepareLegacyAgentSelection']> {
  return async (settings, selectedValue, invocation) => {
    if (!account || !invocation?.actionContext?.executeOrdinaryChildAction) return null;
    account.assertCurrent();
    const [{ readLocalConversationVoiceSettings }, { resolveVoiceAgentCatalogSelectionV1 },
      { resolveVoiceExecutionMachineIdFromState }, { storage }, { applyVoiceAgentSelection },
      { PROVIDER_ACTION_OUTPUT_SCHEMAS_V1 }] = await Promise.all([
      import('@/sync/domains/settings/voiceSettings'), import('@happier-dev/protocol/voice/settings/voiceAgentSelection'),
      import('@/voice/settings/executionMachine'), import('@/sync/domains/state/storage'),
      import('@/voice/settings/voiceAgentSelection'), import('@happier-dev/protocol/providers/providerActionsV1'),
    ]);
    const pending = readLocalConversationVoiceSettings(settings.voice).agent.providerChat;
    if (pending?.status !== 'needs_selection') return null;
    const catalog = await readCatalog(settings, selectedValue);
    const entry = catalog && resolveVoiceAgentCatalogSelectionV1(catalog.entries, selectedValue);
    if (!catalog || !entry || entry.enabled === false) return null;
    const machineId = resolveVoiceExecutionMachineIdFromState({ ...storage.getState(), settings });
    const agentTargetKey = readBackendTargetKeyV2(entry.backendTargetKey ?? { kind: 'backend', backendId: entry.agentId });
    if (!machineId || !agentTargetKey) return null;
    const result = await invocation.actionContext.executeOrdinaryChildAction('providers.models.projection', {
      machineId, agentTargetKey, mode: 'picker',
    });
    if (!result.ok) return null;
    const projection = PROVIDER_ACTION_OUTPUT_SCHEMAS_V1['providers.models.projection'].safeParse(result.result);
    if (!projection.success || projection.data.status !== 'success' || 'connectionId' in projection.data) return null;
    const modelProjection = projection.data;
    return current => {
      if (!invocation.isCurrent() || !catalog.isCurrent(current)
        || !sameStrictJsonValue(readLocalConversationVoiceSettings(current.voice).agent.providerChat, pending)) return null;
      const voice = applyVoiceAgentSelection(current.voice, { kind: 'legacy_provider_chat', entry, modelProjection });
      return voice === current.voice ? null : { voice };
    };
  };
}
