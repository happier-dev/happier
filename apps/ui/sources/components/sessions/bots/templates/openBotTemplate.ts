import * as React from 'react';
import { readSessionStateFieldFromMetadata, resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents';
import { BotTemplateActionOutputSchemasV1, type BotTemplateOpenInputV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { projectBotTemplateFaceV1, type BotTemplateContentV1, type BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { readSessionRoleIdV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { sessionSelectionToRoleEngineV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { StoredLaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readSessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotFaceV1';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { selectArtifactDestination } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation,
    type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { buildBotTemplateEditorRoute, BOT_TEMPLATE_EDITOR_DESTINATION, createBotTemplateEditorDetailsTab } from './botTemplateEditorDestination';
import { useOptionalDetailsRegionTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import { readUiBotTemplatePet } from '@/sync/ops/actions/botTemplateActionDeps';
export { buildBotTemplateEditorRoute, createBotTemplateEditorDetailsTab, readBotTemplateEditorResource } from './botTemplateEditorDestination';
export type SessionBotTemplateSource = Pick<Session, 'id' | 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'access'>;

/**
 * Every authored entry reads the owner-private address, never a whole Artifact inventory. A draft lives in its
 * Session's own Home; the stored id can be the name only the computer that wrote it uses for that Home.
 */
export function readSessionTemplateDraftRef(session: SessionBotTemplateSource, serverId: string) {
    const metadata = readSessionOwnerMetadataView(session);
    const ref = metadata ? readSessionStateFieldFromMetadata(metadata, 'intent.templateDraftRef') : null;
    return ref ? { serverId, artifactId: ref.artifactId } : null;
}

/**
 * Initial creation and a deleted/dangling draft call `template.draft` directly with what this Bot is now (its name,
 * face, Agent and Instructions), then open the private draft in the editor through `template.open`. The person reviews and
 * edits it there; nothing is shared. Never a chat message naming an Action.
 */
export async function readBotTemplateRole(execute: ReturnType<typeof useMountedActionExecution>['execute'], roleId: string) {
    const result = await execute('roles.get', { roleId });
    if (!result.ok) return result;
    const opened = RoleActionOutputSchemasV1['roles.get'].safeParse(result.result);
    if (!opened.success) return { ok: false as const, errorCode: 'invalid_result', error: 'invalid_result' };
    return { ok: true as const, role: opened.data.role };
}

export async function requestBotTemplateDraft(execute: ReturnType<typeof useMountedActionExecution>['execute'],
    session: SessionBotTemplateSource & Parameters<typeof getSessionName>[0], serverId: string,
    owner?: ArtifactTeamOwner, open?: (input: BotTemplateOpenInputV1) => void, copy = false): Promise<ActionExecuteResult> {
    const sourceSessionRef: BotTemplateSourceSessionRefV1 = { serverId, sessionId: session.id };
    const metadata = readSessionOwnerMetadataView(session);
    const name = getSessionName(session, serverId);
    const profileId = metadata && typeof metadata === 'object' && 'profileId' in metadata
        && typeof metadata.profileId === 'string' ? metadata.profileId : null;
    const sourcePreset = profileId ? await execute('launch_profiles.read', { id: profileId }) : null;
    if (sourcePreset?.ok === false) return sourcePreset;
    let preset;
    if (sourcePreset) {
        const result = PROFILE_ACTION_OUTPUT_SCHEMAS_V1['launch_profiles.read'].safeParse(sourcePreset.result);
        if (!result.success) return { ok: false, errorCode: 'invalid_result', error: 'invalid_result' };
        if (result.data.status !== 'present') {
            const code = result.data.status === 'conflict' ? 'currentness_conflict' : result.data.reason;
            return { ok: false, errorCode: code, error: code };
        }
        const body = createStoredReadSchema(StoredLaunchProfileV2Schema).safeParse(result.data.profile);
        if (!body.success) return { ok: false, errorCode: 'invalid_definition', error: 'invalid_definition' };
        preset = body.data;
    } else {
        preset = { ...createEmptyCustomProfile(), name };
    }
    const roleId = readSessionRoleIdV1(metadata) ?? (preset.startsAs?.kind === 'role' ? preset.startsAs.roleId : null);
    const sourceRole = roleId ? await readBotTemplateRole(execute, roleId) : null;
    if (sourceRole?.ok === false) return sourceRole;
    let role: RoleArtifactV1;
    if (sourceRole) {
        role = sourceRole.role;
    } else {
        const agentTarget = resolveAgentExecutionTargetFromSessionMetadata(metadata) ?? undefined;
        const engine = sessionSelectionToRoleEngineV1({ agentTarget });
        role = { name, instructions: [], ...(engine ? { engine } : {}), runsAs: { kind: 'session' },
            workspaceWrites: 'allow', secondOpinion: 'off', enabled: true };
    }
    const face = readSessionBotFaceV1(session.metadata?.botFace);
    const pet = face?.pet?.kind === 'accountPet'
        ? await readUiBotTemplatePet(serverId, face.pet.accountPetId).catch((error: unknown) => {
            const errorCode = readActionErrorCodeV1(error) ?? 'action_failed';
            return { ok: false as const, errorCode, error: errorCode };
        }) : null;
    if (pet && !pet.ok) return pet;
    const drafted = await execute('template.draft', { sourceSessionRef, ...(owner ? { owner } : {}), ...(copy ? { copy: true } : {}),
        ...(roleId ? { candidates: { roleSourceId: roleId, memoryRules: [], skills: [] } } : {}), content: {
        v: 1, identity: { name, description: '', ...(face ? { face: projectBotTemplateFaceV1(face) } : {}) },
        ...(pet?.ok ? { pet: pet.pet } : {}),
        startsAs: { preset, role, skills: [] },
        memoryRules: [], needs: { software: [], connectedAccounts: [], mcpServers: [] },
    } });
    if (!drafted.ok) return drafted;
    const draft = BotTemplateActionOutputSchemasV1['template.draft'].safeParse(drafted.result);
    if (!draft.success) return { ok: false, errorCode: 'invalid_result', error: 'invalid_result' };
    if (open) {
        open({ draftArtifactId: draft.data.draftArtifactId, sourceSessionRef, presentation: 'page' });
        return drafted;
    }
    return execute('template.open', { draftArtifactId: draft.data.draftArtifactId, sourceSessionRef, presentation: 'pane' });
}

export async function copyBotTemplateDraft(execute: ReturnType<typeof useMountedActionExecution>['execute'], input: Readonly<{
    content: BotTemplateContentV1;
    sourceSessionRef: BotTemplateSourceSessionRefV1;
    owner?: ArtifactTeamOwner;
    open(input: BotTemplateOpenInputV1): void;
}>): Promise<ActionExecuteResult> {
    const { content, sourceSessionRef, owner, open } = input;
    const result = await execute('template.draft', { copy: true, sourceSessionRef, content, ...(owner ? { owner } : {}) });
    if (!result.ok) return result;
    const draft = BotTemplateActionOutputSchemasV1['template.draft'].safeParse(result.result);
    if (!draft.success) return { ok: false, errorCode: 'invalid_result', error: 'invalid_result' };
    open({ draftArtifactId: draft.data.draftArtifactId, sourceSessionRef: draft.data.sourceSessionRef, presentation: 'page' });
    return result;
}

export function useOpenBotTemplate(session: SessionBotTemplateSource | null, serverId: string, registerCommand = false) {
    const sessionId = session?.id ?? '';
    const open = usePresentBotTemplate(sessionId, serverId);
    const executorOptions = React.useMemo(() => ({ openBotTemplate: open }), [open]);
    const actions = useMountedActionExecution(serverId, { executorOptions });
    const current = React.useRef(session);
    current.current = session;
    const available = session !== null && readSessionBotV1(session.metadata?.bot)?.kind === 'bot'
        && (readSessionTemplateDraftRef(session, serverId) !== null || session.access?.capabilities.submitAgentInput === true);
    const invoke = React.useCallback(async (invocation?: CurrentUiContextCommandInvocation) => {
        const source = current.current;
        if (!source) return;
        const ref = readSessionTemplateDraftRef(source, serverId);
        const execute: typeof actions.execute = (actionId, input, operation) => invocation
            ? invocation.execute(actions, actionId, input, operation) : actions.execute(actionId, input, operation);
        let owner: ArtifactTeamOwner | undefined;
        if (!ref && !invocation) {
            if (!actions.binding) return;
            const selected = await selectArtifactDestination({
                lifetime: actions.binding, purpose: 'create', isCurrent: actions.isCurrent, signal: actions.getSignal(),
            });
            if (selected.kind === 'cancelled') return;
            owner = selected.owner ?? undefined;
        }
        const result = ref ? await execute('template.open', { draftArtifactId: ref.artifactId,
            sourceSessionRef: { serverId: ref.serverId, sessionId }, presentation: 'pane' })
            : await requestBotTemplateDraft(execute, source, serverId, owner);
        // Taking Info's pane retires its mounted command. That cancellation says
        // nothing about the template now presented by the successor view.
        if (!result.ok && actions.isCurrent()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(result, t('botTemplates.unavailable'), { closedCodesOnly: true }));
        return result;
    }, [actions.execute, actions.executeForCaller, actions.binding, actions.isCurrent, actions.getSignal, serverId, sessionId]);
    const commands = React.useMemo<readonly CurrentUiContextLocalCommand[]>(() => registerCommand && available ? [{ key: BOT_TEMPLATE_EDITOR_DESTINATION,
        title: t('botTemplates.giveCopy'), description: t('botTemplates.giveCopyDescription'),
        invoke: async (_input, _caller, invocation) => {
            const result = await invoke(invocation);
            return result?.ok === false ? { ok: false, code: 'denied', errorCode: result.errorCode } : { ok: true };
        } }] : [], [invoke, registerCommand, available]);
    useCurrentUiContextLocalCommands(commands);
    const touch = React.useCallback(() => invoke(), [invoke]);
    return available ? touch : null;
}

export function usePresentBotTemplate(sessionId: string, serverId: string) {
    const router = useRouter();
    const scopeId = useDestinationPaneScopeId(createSessionPaneScopeId(sessionId, serverId));
    const openDetailsTab = useOptionalDetailsRegionTabOpener();
    const open = React.useCallback(async (input: BotTemplateOpenInputV1) => {
        if (input.presentation === 'page') router.pushRetainingCurrent(buildBotTemplateEditorRoute(input) as never);
        else {
            const tab = createBotTemplateEditorDetailsTab({ artifactId: input.draftArtifactId, serverId: input.sourceSessionRef.serverId });
            openDetailsTab?.(scopeId, tab, { intent: 'pinned', start: true });
        }
    }, [router, openDetailsTab, scopeId]);
    return open;
}
