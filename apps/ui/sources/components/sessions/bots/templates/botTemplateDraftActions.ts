import { resolveAgentExecutionTargetFromSessionMetadata } from '@happier-dev/agents';
import type { BotTemplateSourceSessionRefV1 } from '@happier-dev/protocol/bots/templates/botTemplateAddressV1';
import { createBotTemplateDefaultRoleV1, projectBotTemplateFaceV1, type BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { BotTemplateActionOutputSchemasV1, type BotTemplateOpenInputV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import { readSessionRoleIdV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { sessionSelectionToRoleEngineV1, type RoleArtifactV1 } from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { PROFILE_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/profiles/profileActionsV1';
import { StoredLaunchProfileV2Schema } from '@happier-dev/protocol/profiles/v2/schema';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { readSessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotFaceV1';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionErrorClassV1';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { createEmptyCustomProfile } from '@/sync/domains/profiles/profileMutations';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { SessionBotTemplateSource } from './openBotTemplate';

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
        role = createBotTemplateDefaultRoleV1({ name, engine });
    }
    const face = readSessionBotFaceV1(session.metadata?.botFace);
    const accountPetId = face?.pet?.kind === 'accountPet' ? face.pet.accountPetId : undefined;
    const pet = accountPetId !== undefined
        ? await import('@/sync/ops/actions/botTemplateActionDeps')
            .then(({ readUiBotTemplatePet }) => readUiBotTemplatePet(serverId, accountPetId))
            .catch((error: unknown) => {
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

export type DraftBotTemplateFromSessionInput = Readonly<{
    sessionId: string;
    serverId: string;
    messageIds: readonly string[];
}>;
export type DraftBotTemplateFromSessionResult = Readonly<{
    ok: true;
    address: Pick<BotTemplateOpenInputV1, 'draftArtifactId' | 'sourceSessionRef'>;
}> | ActionExecuteFailure;

/** Supply the mounted Action executor for the Session's Home. The address opens in the existing editor. */
export async function draftBotTemplateFromSession(execute: ReturnType<typeof useMountedActionExecution>['execute'],
    { sessionId, serverId, messageIds }: DraftBotTemplateFromSessionInput): Promise<DraftBotTemplateFromSessionResult> {
    const result = await execute('template.draft', { sourceSessionRef: { sessionId, serverId }, messageIds });
    if (!result.ok) return result;
    const draft = BotTemplateActionOutputSchemasV1['template.draft'].safeParse(result.result);
    if (!draft.success) return { ok: false, errorCode: 'invalid_result', error: 'invalid_result' };
    const { draftArtifactId, sourceSessionRef } = draft.data;
    return { ok: true, address: { draftArtifactId, sourceSessionRef } };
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
