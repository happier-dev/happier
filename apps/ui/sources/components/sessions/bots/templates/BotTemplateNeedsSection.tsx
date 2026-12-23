import * as React from 'react';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';
import { SetupNeedsEditor } from './SetupNeedsEditor';
import { useBotTemplateEditorValue } from './useBotTemplateEditor';
import type { BotTemplateEditorBuffer, BotTemplateEditorSnapshot, BotTemplateSave } from './botTemplateEditorBuffer';

const readNeeds = (state: BotTemplateEditorSnapshot) => state.draft.content.needs;
const readAuthoring = (state: BotTemplateEditorSnapshot) => state.needAuthoring;

export function BotTemplateNeedsSection({ buffer, save, scope }: Readonly<{ buffer: BotTemplateEditorBuffer; save: BotTemplateSave; scope: ServerAccountScope }>) {
    const needs = useBotTemplateEditorValue(buffer, readNeeds);
    const authoring = useBotTemplateEditorValue(buffer, readAuthoring);
    const { serverId, sessionId } = buffer.getSnapshot().draft.sourceSessionRef;
    const machineId = useSessionSelector(sessionId, serverId,
        session => session ? readSessionOwnerMetadataView(session)?.machineId ?? null : null);
    const edit = React.useCallback<React.ComponentProps<typeof SetupNeedsEditor>['onEdit']>(change =>
        buffer.edit(draft => ({ ...draft, content: { ...draft.content, needs: change(draft.content.needs) } })), [buffer]);
    const commit = React.useCallback(() => { void buffer.commit(save); }, [buffer, save]);
    return <SetupNeedsEditor title={t('botTemplateRecipient.needs')} description={t('botTemplates.needsDescription')}
        needs={needs} scope={scope} machine={{ serverId, machineId }} authoring={authoring}
        onAuthoring={buffer.editNeedAuthoring} onAuthoringReset={buffer.resetNeedAuthoring} onEdit={edit} onCommit={commit} />;
}
