import { CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1, PluginUiNewSessionSeedV1Schema } from '@happier-dev/protocol/plugins/ui';
import { pluginJsonValuesEqual } from '@happier-dev/protocol/plugins/contributions/jsonSchemaValues';
import { readNewSessionDraftProjectionFromRepository } from '@/components/sessions/composer/newSessionDraftRepositoryAdapter';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { isNewSessionDraftListed, listNewSessionDraftProjections } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

import type { NewSessionHostParams } from './navigation/newSessionHost';

/**
 * The unsent draft an earlier identical press of a plugin's page made: the same words still lead its text, and it
 * still carries the same page and selection. What the person added since stays with it.
 */
export function findUnsentSeededDraft(input: Readonly<{ scope: ServerAccountScope; pluginId: string; seed: unknown }>): NewSessionHostParams | null {
    const seed = PluginUiNewSessionSeedV1Schema.safeParse(input.seed).data;
    const prompt = seed?.prompt;
    if (!seed?.currentUiContext || !prompt) return null;
    const wanted = [
        { pluginId: CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.pluginId,
            attachmentLocalId: CURRENT_UI_CONTEXT_ATTACHMENT_IDENTITY_V1.localId, value: seed.currentUiContext as unknown },
        ...(seed.attachments ?? []).map(item => ({ pluginId: input.pluginId, attachmentLocalId: item.attachmentLocalId, value: item.value.value as unknown })),
    ];
    const listed = listNewSessionDraftProjections(input.scope)
        .filter(item => isNewSessionDraftListed(item) && !item.localSupplement.launchUserAttemptId?.trim())
        .sort((left, right) => right.updatedAt - left.updatedAt);
    for (const { draftId } of listed) {
        const draft = readNewSessionDraftProjectionFromRepository({ scope: input.scope, draftId })?.draft;
        if (!draft?.input.startsWith(prompt)) continue;
        // The composer admits the seeds once it opens; a draft that never opened still holds them as asked.
        const held = [
            ...(draft.composerAttachments ?? []).map(({ attachment, value }) => ({
                pluginId: attachment.pluginId, attachmentLocalId: attachment.localId, value })),
            ...(draft.composerAttachmentSeeds ?? []).map(({ pluginId, attachmentLocalId, value }) => ({
                pluginId, attachmentLocalId, value: value.value })),
        ];
        if (!wanted.every(item => held.some(other => other.pluginId === item.pluginId
            && other.attachmentLocalId === item.attachmentLocalId && pluginJsonValuesEqual(other.value, item.value)))) continue;
        return { draftId, draftServerId: input.scope.serverId, draftAccountId: input.scope.accountId,
            ...(draft.selectedMachineId && draft.selectedPath ? { machineId: draft.selectedMachineId, path: draft.selectedPath } : {}) };
    }
    return null;
}
