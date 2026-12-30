import { readActionWorkflowOriginRunIdV1 } from '@happier-dev/protocol/actions/actionRequestAttributionV1';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import type { EnvVarRequirement } from '@happier-dev/protocol/profiles/environmentVariables';
import { databaseDiscoveryEnvironmentNames } from './projectDotenv';
import { listSecretReferenceOverlayV1BindingNames, readSecretReferenceOverlayV1Reference, type SecretReferenceOverlayV1 } from '@happier-dev/protocol/profiles/secretReferenceOverlayV1';
import { readRequesterAccountActionContext } from "@/daemon/sessionEncryption/requesterAccountActionContext";
import { assertProjectSecretReferenceRequirements, isProjectSecretRequirement, type ProjectSecretReferenceEnvironmentInput } from '@/settings/secrets/secretReferenceOverlay';
import { readSavedSecretMaterializerForOperation } from "@/settings/secrets/savedSecretCatalogRead";
import { projectRuntimeAccountRowsInput, readProjectAccountRows, type ProjectAccountRowsInput, type ProjectRuntimeAccountAccess } from '@/workspaces/projectAccountRows';
import type { ProjectFiniteActionRuntime } from './projectFiniteAction';
import type { ProjectSetupAcceptedAssociation } from './projectSetupAcceptedWorkspace';
import { mergeProjectLaunchLayers } from './projectLaunchEnvironment';

/** All exact references join the inherited materializer as a single overlay. */
export function composeProjectLauncherSecretBindings(
    savedSecrets: SecretReferenceOverlayV1 | undefined,
    testSecrets: SecretReferenceOverlayV1 | undefined,
    platform: NodeJS.Platform,
): SecretReferenceOverlayV1 | undefined {
    if (!testSecrets) return savedSecrets;
    const identity = (name: string) => platform === 'win32' ? name.toUpperCase() : name;
    const variables = new Set(Object.keys(savedSecrets?.bindings ?? {}).map(identity));
    for (const name of Object.keys(testSecrets.bindings)) {
        const variable = identity(name);
        if (variables.has(variable)) {
            throw Object.assign(new Error('project_environment_binding_unavailable'), { code: 'project_environment_binding_unavailable' });
        }
        variables.add(variable);
    }
    return { v: 1, bindings: mergeProjectLaunchLayers(savedSecrets?.bindings, undefined, testSecrets.bindings) };
}

export function selectProjectRequesterSecretBindings(saved: SecretReferenceOverlayV1 | undefined,
    requirements: ProjectSecretReferenceEnvironmentInput['requirements'], invocation?: SecretReferenceOverlayV1): SecretReferenceOverlayV1 | undefined {
    const projectBindings = saved ? Object.fromEntries(requirements.flatMap(requirement => {
        const ref = isProjectSecretRequirement(requirement) ? readSecretReferenceOverlayV1Reference(saved, requirement.name) : null;
        return ref ? [[requirement.name, ref]] : [];
    })) : {};
    const bindings = mergeProjectLaunchLayers(projectBindings, undefined, invocation?.bindings);
    return Object.keys(bindings).length ? { v: 1, bindings } : undefined;
}

/** Project defaults are references in the existing Account row; invocation refs override selected defaults. */
export async function resolveProjectRequesterSecretBindings(account: ProjectAccountRowsInput, input: Readonly<{
    project: ProjectSetupAcceptedAssociation['project'];
    requirements: ProjectSecretReferenceEnvironmentInput['requirements'];
    environmentBindings?: SecretReferenceOverlayV1;
}>, signal?: AbortSignal): Promise<SecretReferenceOverlayV1 | undefined> {
    assertProjectSecretReferenceRequirements(input.requirements, input.environmentBindings);
    let saved: SecretReferenceOverlayV1 | undefined;
    if (input.requirements.some(isProjectSecretRequirement)) {
        const rows = await readProjectAccountRows({ ...account,
            serverId: input.project.serverId,
            selection: { key: { kind: 'project-organization', serverId: input.project.serverId, projectKey: input.project.projectId } },
            ...(signal ? { signal } : {}) });
        saved = rows.organizations[0]?.value.environmentBindings;
    }
    return selectProjectRequesterSecretBindings(saved, input.requirements, input.environmentBindings);
}

/** The admitted requester's own Account custody and saved-secret sources; never another Account's. */
export type ProjectRequesterSecretRuntime = ProjectRuntimeAccountAccess
    & Pick<ProjectFiniteActionRuntime, 'plugins' | 'resolveSecretEnvironment' | 'secretEnvironment'>;

export async function resolveProjectRequesterSecretInputs(runtime: ProjectRequesterSecretRuntime,
    input: Parameters<typeof resolveProjectRequesterSecretBindings>[1] & { actionContext?: ActionExecutorContext }, signal?: AbortSignal): Promise<Readonly<{
    environmentBindings?: SecretReferenceOverlayV1;
    secretEnvironment: ProjectFiniteActionRuntime['secretEnvironment'];
}>> {
    const requirements = projectInvocationEnvironmentRequirements(input.requirements, input.environmentBindings, input.actionContext);
    input = { ...input, requirements };
    const environmentBindings = await resolveProjectRequesterSecretBindings(projectRuntimeAccountRowsInput(runtime), input, signal);
    const secretEnvironment = await resolveProjectRequesterSecretEnvironment(runtime, environmentBindings, signal);
    return { ...(environmentBindings ? { environmentBindings } : {}), secretEnvironment };
}

/** Materializes only the admitted requester's selected refs through the existing secret owner. */
export async function resolveProjectRequesterSecretEnvironment(runtime: ProjectRequesterSecretRuntime,
    environmentBindings?: SecretReferenceOverlayV1, signal?: AbortSignal): Promise<ProjectFiniteActionRuntime['secretEnvironment']> {
    const requester = readRequesterAccountActionContext(runtime.accountAuthorization);
    if (!requester) return runtime.resolveSecretEnvironment
        ? await runtime.resolveSecretEnvironment(environmentBindings, signal) : runtime.secretEnvironment;
    // Another person's computer can't open an encrypted person's Settings. Without a bound secret it needs nothing from them.
    if (!requester.accountSettingsContext && !environmentBindings) return undefined;
    if (!await requester.refreshAccountSettings(signal)) throw Object.assign(new Error('project_requester_credentials_unavailable'), { code: 'project_requester_credentials_unavailable' });
    const captured = requester.savedSecretOperationContext.readSnapshot();
    if (!captured?.scopeKey) throw Object.assign(new Error('project_requester_credentials_unavailable'), { code: 'project_requester_credentials_unavailable' });
    const { snapshot, materializer } = await readSavedSecretMaterializerForOperation({ expectedScopeKey: captured.scopeKey,
        secretSources: runtime.plugins?.secretSources,
        operationContext: requester.savedSecretOperationContext, ...(environmentBindings ? { secretReferenceOverlay: environmentBindings } : {}),
        ...(signal ? { signal } : {}) });
    return { accountSettings: snapshot.rawSettings ?? snapshot.settings, settingsSecretsReadKeys: snapshot.settingsSecretsReadKeys,
        savedSecretMaterializer: materializer,
        ...(snapshot.savedSecretResources ? { savedSecretResources: snapshot.savedSecretResources } : {}) };
}

/**
 * A Run's admitted private references supersede its Project's ordinary database
 * config. Keep those names out of the config layers for every child effect.
 */
export function projectInvocationEnvironmentRequirements<T extends ProjectSecretReferenceEnvironmentInput['requirements'][number]>(requirements: readonly T[],
    bindings: SecretReferenceOverlayV1 | undefined, context: ActionExecutorContext | undefined): readonly (T | EnvVarRequirement)[] {
    if (!bindings || !context || context.workflowSessionInput?.purpose !== 'invocation'
        || readActionWorkflowOriginRunIdV1(context) !== context.workflowSessionInput.runId) return requirements;
    const discoveryNames = new Set(databaseDiscoveryEnvironmentNames(requirements));
    const replacementNames = new Set(listSecretReferenceOverlayV1BindingNames(bindings).filter(name => discoveryNames.has(name)));
    if (!replacementNames.size) return requirements;
    const declared = new Set(requirements.map(({ name }) => name));
    return [
        ...requirements.map(requirement => replacementNames.has(requirement.name) ? { ...requirement, kind: 'secret' as const } : requirement),
        ...[...replacementNames].filter(name => !declared.has(name)).map(name => ({ name, kind: 'secret' as const, required: true })),
    ];
}
