import { roleInstructionsFromTextV1 } from '@happier-dev/protocol/prompts/roles/roleInstructionsV1';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    resolveRoleRunsAsKindV1, roleEngineModelFieldsV1, type RoleArtifactV1,
} from '@happier-dev/protocol/prompts/roles/roleArtifactV1';
import { RoleActionOutputSchemasV1 } from '@happier-dev/protocol/prompts/roles/roleActionsV1';
import { projectSessionModelSelectionV2ToV1 } from '@happier-dev/protocol/providers/selection/projection';
import type { CrewRowV1 } from '@happier-dev/protocol/sessions';

import { readSetupEngine } from '@/components/sessions/authoring/customAgent/setupAuthoringSelection';
import { resolvedRoleToArtifact, type RoleCatalogEntry } from '@/sync/domains/roles/roleCatalog';
import { t } from '@/text';
import { crewRowTitle } from './crewRowPresentation';

type CreateRole = (role: RoleArtifactV1) => Promise<ActionExecuteResult>;

async function createForRow(role: RoleArtifactV1, create: CreateRole, clearInstructions: string | undefined) {
    const result = await create(role);
    if (!result.ok) return result;
    const { roleId } = RoleActionOutputSchemasV1['roles.create'].parse(result.result);
    return { ok: true as const, apply: (row: CrewRowV1): CrewRowV1 => ({
        ...row, roleId,
        ...(clearInstructions !== undefined && row.instructions === clearInstructions ? { instructions: undefined } : {}),
    }) };
}

export function copyCrewRowRole(role: RoleCatalogEntry, create: CreateRole) {
    const original = resolvedRoleToArtifact(role.role);
    return createForRow({ ...original, name: t('roles.settings.duplicateName', { name: original.name }) }, create, undefined);
}

/** Undefined means no selected model; null means the selected model has no Role representation. */
export function projectCrewRowRoleModel(row: CrewRowV1) {
    const model = row.setup?.kind === 'custom' ? row.setup.setup.preferredModelSelection : undefined;
    return model?.v === 2 ? projectSessionModelSelectionV2ToV1(model) : model ?? undefined;
}

export function authorCrewRowRole(row: CrewRowV1, existing: RoleCatalogEntry | undefined, create: CreateRole) {
    const setup = row.setup?.kind === 'custom' ? row.setup.setup : null;
    const target = setup?.preferredAgentTargetKey;
    const legacy = projectCrewRowRoleModel(row);
    const effort = setup && readSetupEngine(setup)?.effort;
    const engine = target ? { agentTargetKey: target, ...roleEngineModelFieldsV1(legacy?.ref), ...(effort ? { effort } : {}) } : existing?.role.engine;
    return createForRow({
        name: crewRowTitle(row, existing),
        instructions: roleInstructionsFromTextV1(row.instructions ?? ''),
        engine,
        runsAs: resolveRoleRunsAsKindV1(row.as === 'session' ? 'session' : 'background_run'),
        workspaceWrites: 'allow',
        secondOpinion: 'off',
        enabled: true,
    }, create, row.instructions);
}
