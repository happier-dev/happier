import * as React from 'react';
import type { RoleEngineV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { useRoleEnginePresentation } from '@/components/roles/catalog/useRoleEnginePresentation';
import { useRoleMark } from '@/components/roles/catalog/useRoleMark';
import { ITEM_ICON_GLYPH_SIZE } from '@/components/ui/lists/itemDensityMetrics';
import { RoleEngineField } from '@/components/roles/engine/RoleEngineField';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { t } from '@/text';
import { RolesRailDetail } from '@/components/roles/rail/RolesRailDetail';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { readBotTemplateRole } from './botTemplateDraftActions';
import { type useBotTemplateEditor, useBotTemplateEditorValue } from './useBotTemplateEditor';
import type { BotTemplateEditorBuffer, BotTemplateSave } from './botTemplateEditorBuffer';

/**
 * Starts as: the Role a copy runs as, its suggested Agent and model, and its tools, in the order a preset shows them.
 * Instructions sit under the Role they belong to; the tool rows follow the Agent that uses them.
 */
export function BotTemplateAgentSection({ buffer, save, execute, instructions, children }: Readonly<{
    buffer: BotTemplateEditorBuffer;
    save: BotTemplateSave;
    execute: ReturnType<typeof useBotTemplateEditor>['execute'];
    instructions?: React.ReactNode;
    children?: React.ReactNode;
}>) {
    const [choosingRole, setChoosingRole] = React.useState(false);
    const roleSourceId = useBotTemplateEditorValue(buffer, state => state.draft.candidates.roleSourceId);
    const chooseRole = async (roleId: string) => {
        setChoosingRole(false);
        if (roleId === roleSourceId) return;
        const source = await readBotTemplateRole(execute, roleId);
        if (!source.ok) {
            Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(source, t('botTemplates.unavailable'), { closedCodesOnly: true }));
            return;
        }
        buffer.edit(draft => ({ ...draft, candidates: { ...draft.candidates, roleSourceId: roleId },
            content: { ...draft.content, startsAs: { ...draft.content.startsAs, role: source.role } } }));
        await buffer.commit(save);
    };
    const roleName = useBotTemplateEditorValue(buffer, state => state.draft.content.startsAs.role.name);
    const engine = useBotTemplateEditorValue(buffer, state => state.draft.content.startsAs.role.engine);
    const runsAs = useBotTemplateEditorValue(buffer, state => state.draft.content.startsAs.role.runsAs);
    const { serverId } = buffer.getSnapshot().draft.sourceSessionRef;
    const roleMark = useRoleMark(serverId)({ engine, runsAs }, ITEM_ICON_GLYPH_SIZE.cozy);
    const presentEngine = useRoleEnginePresentation(serverId);
    const presentation = presentEngine(engine);
    const writeEngine = React.useCallback((next: RoleEngineV1) => {
        buffer.edit(draft => ({ ...draft, content: { ...draft.content, startsAs: {
            ...draft.content.startsAs, role: { ...draft.content.startsAs.role, engine: next },
        } } }));
        void buffer.commit(save);
    }, [buffer, save]);
    return <ItemGroup title={t('botTemplates.startsAs')} description={t('botTemplates.startsAsDescription')}>
        <ExpandableItem expanded={choosingRole} onExpandedChange={setChoosingRole}
            header={({ headerProps }) => <Item {...headerProps} testID="bot-template-role" title={t('botTemplates.role')}
                subtitle={t('botTemplates.roleGeneralCopy', { name: roleName })} icon={roleMark} />}>
            {choosingRole ? <RolesRailDetail serverId={serverId} value={roleSourceId ?? null} onChange={chooseRole} /> : null}
        </ExpandableItem>
        {instructions}
        <Item title={t('botTemplates.agentAndModel')} subtitle={t('botTemplates.aSuggestion')} icon={presentation.icon}
            accessoryLayout="adaptive" showChevron={false}
            // The row's mark names the agent; the field says agent and model in words, as the lab's value does.
            rightElement={<RoleEngineField serverId={serverId} engine={engine} label={presentation.label}
                pending={presentation.pending} onChange={writeEngine} testID="bot-template-agent-trigger" />} />
        {children}
    </ItemGroup>;
}
