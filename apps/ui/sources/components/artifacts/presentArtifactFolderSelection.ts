import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ARTIFACT_FOLDER_SET_ACTION_ID_V1 } from '@happier-dev/protocol/prompts/library/artifactFolderActionIdsV1';

import { createActionInputForm } from '@/components/plugins/actions/actionInputForm';
import type { presentActionInputForm } from '@/components/plugins/actions/presentActionInputForm';
import type { PluginContributedActionHostFacts } from '@/components/plugins/actions/pluginContributedActionController';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { t } from '@/text';
import { resolveActionTitle } from '@/text/actionTitles';

/** Present the folder field and inline creation from the standard Artifact Action form. */
export async function presentArtifactFolderSelection(input: Readonly<{
    host: Pick<PluginContributedActionHostFacts, 'serverId' | 'accountLifetime'>;
    folderId?: string | null;
    signal?: AbortSignal;
    isCurrent(): boolean;
    present: typeof presentActionInputForm;
    anchor?: Parameters<typeof presentActionInputForm>[0]['anchor'];
}>): Promise<Readonly<{ kind: 'artifactFolder'; folderId: string | null }>
    | Readonly<{ kind: 'cancelled' }> | Readonly<{ kind: 'unavailable'; reason: 'host_unavailable' }>> {
    const { accountLifetime } = input.host;
    const serverId = resolveServerProfileScopeIdForIdentifier(input.host.serverId);
    if (!accountLifetime || !accountLifetime.isCurrent() || !input.isCurrent() || !serverId || serverId !== resolveServerProfileScopeIdForIdentifier(accountLifetime.scope.serverId)) {
        return { kind: 'unavailable', reason: 'host_unavailable' };
    }
    const actionId = ARTIFACT_FOLDER_SET_ACTION_ID_V1;
    const fields = getActionSpec(actionId).inputHints?.fields.filter(field => field.path === 'folderId') ?? [];
    let settle!: (folderId: string | null | undefined) => void;
    const selected = new Promise<string | null | undefined>(resolve => { settle = resolve; });
    const title = resolveActionTitle(actionId, getActionSpec(actionId));
    const form = createActionInputForm({
        hostAction: true,
        presentation: { title, description: null, inputHints: { fields, submitLabel: t('common.done') } },
        initialInput: input.folderId ? { folderId: input.folderId } : {},
        accountLifetime, signal: input.signal, isCurrent: input.isCurrent,
        submit: async draft => {
            if (draft.folderId !== undefined && draft.folderId !== null && typeof draft.folderId !== 'string') return { ok: false };
            settle(typeof draft.folderId === 'string' && draft.folderId ? draft.folderId : null);
            return { ok: true };
        },
        onRetire: () => settle(undefined),
    });
    input.present({ actionId, form, anchor: input.anchor, signal: input.signal,
        pickerContext: { serverId, accountLifetime } });
    try {
        const folderId = await selected;
        return folderId === undefined ? { kind: 'cancelled' } : { kind: 'artifactFolder', folderId };
    } finally { form.retire(); }
}
