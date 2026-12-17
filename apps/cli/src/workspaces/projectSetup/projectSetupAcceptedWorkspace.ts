import type { MachineWorkspaceRefV1, WorkspaceAddressV1, WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';
import type { ProjectAccountOrganizationV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { normalizeWorkspaceRootPathV1, projectWorkspaceRefV1, resolveWorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefResolutionV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readProjectAccountRows, type ProjectAccountRowsInput } from '@/workspaces/projectAccountRows';
import { isServerProfileHomeIdentity, resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';

export type ProjectSetupWorkspaceAddress = Readonly<WorkspaceAddressV1>;
/** Resolved from a Machine address, so the accepted checkout is a Machine checkout. */
export type ProjectSetupAcceptedAssociation = Readonly<{ workspace: MachineWorkspaceRefV1; project: Readonly<{ serverId: string; projectId: string }> }>;
/** A caller-retained association may name any accepted checkout, including a managed copy target. */
export type ProjectSetupAcceptedWorkspace = Readonly<{ workspace: WorkspaceRefV1; project: ProjectSetupAcceptedAssociation['project'] | null }>;
type MachineAcceptedWorkspace = Readonly<{ workspace: MachineWorkspaceRefV1; project: ProjectSetupAcceptedAssociation['project'] | null }>;

const ACCEPTED_WORKSPACE_REQUESTER_REFUSALS = new Set(['requester_account_material_unavailable',
    'project_requester_authority_unavailable', 'credential_scope_denied']);

/**
 * The Rows owner's typed requester cause for a failed accepted-Workspace read, which reaches the person
 * unchanged. That includes Home's grant-scope refusal: Project rows are Account-wide, so a target-restricted
 * API token cannot read them. Null for every other failure, which a caller may read as no accepted Workspace.
 */
export function readAcceptedWorkspaceRequesterRefusal(error: unknown): string | null {
    const code = error instanceof Error && 'code' in error ? error.code : undefined;
    return typeof code === 'string' && ACCEPTED_WORKSPACE_REQUESTER_REFUSALS.has(code) ? code : null;
}
type ProjectSetupAcceptedWorkspaceInput = ProjectAccountRowsInput & Readonly<{
    address: Omit<ProjectSetupWorkspaceAddress, 'workspaceId'> & Readonly<{ workspaceId?: string }>;
    serverId: string;
    serverHttpBaseUrl: string;
    /** Resolved through the admitted checkout's filesystem before removal. */
    physicalRootPath?: string;
    signal?: AbortSignal;
}>;

function matchAcceptedWorkspaceFromRefs(input: Readonly<{
    workspaceRefs: readonly WorkspaceRefV1[];
    address: ProjectSetupAcceptedWorkspaceInput['address'];
    serverId: string;
    homeServerId: string;
    physicalRootPath?: string;
    allowUnassociated?: true;
    allowProjectless?: true;
}>): MachineAcceptedWorkspace | null {
    const fail = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    const physicalRoot = normalizeWorkspaceRootPathV1(input.physicalRootPath);
    const context = {
        normalizeServerId: (id: string) => id === input.serverId ? input.homeServerId : id,
        ...(physicalRoot ? { rootsEqual: (candidate: string, requested: string) => candidate === requested || candidate === physicalRoot } : {}),
    };
    const resolved = resolveWorkspaceRefV1(input.workspaceRefs, input.address, context);
    if (resolved.kind !== 'resolved') {
        if (resolved.kind === 'missing' && input.allowUnassociated && input.address.workspaceId === undefined) return null;
        if (input.address.workspaceId === undefined) return fail(resolved.kind === 'ambiguous' ? 'project_workspace_ambiguous' : 'project_workspace_unavailable');
        const identity = resolveWorkspaceRefV1(input.workspaceRefs, { serverId: input.serverId, id: input.address.workspaceId }, context);
        return fail(identity.kind === 'resolved' ? 'project_workspace_changed' : 'project_workspace_unavailable');
    }
    const workspace = resolved.ref;
    if (!workspace.projectKey && input.address.workspaceId === undefined) {
        if (input.allowProjectless) return { workspace, project: null };
        if (input.allowUnassociated) return null;
        return fail('project_workspace_unavailable');
    }
    const { serverId, projectKey } = projectWorkspaceRefV1(workspace);
    return { workspace, project: { serverId, projectId: projectKey } };
}

/**
 * Resolves multiple workspace addresses in one batched `workspace-ref` list read
 * per unique server qualifier (e.g., Worker source + target post-authorization
 * revalidation in 1 HTTP call instead of 2).
 */
export async function resolveProjectSetupAcceptedWorkspaces(input: ProjectAccountRowsInput & Readonly<{
    addresses: readonly ProjectSetupWorkspaceAddress[];
    serverId: string;
    serverHttpBaseUrl: string;
    signal?: AbortSignal;
}>): Promise<readonly ProjectSetupAcceptedAssociation[]> {
    const fail = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    for (const address of input.addresses) {
        if (!await isServerProfileHomeIdentity(input.serverId, address.serverId)) return fail('server_scope_mismatch');
    }
    const homeServerId = await resolveServerProfileHomeIdentityId(input.serverId) ?? input.serverId;
    const qualifiers = [...new Set([input.serverId, homeServerId, ...input.addresses.map(address => address.serverId)])];
    let workspaceRefs: readonly WorkspaceRefV1[];
    try {
        const snapshots = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => Promise.all(qualifiers.map(serverId => readProjectAccountRows({
            ...input, serverId: input.serverId,
            selection: { kinds: ['workspace-ref'], serverId },
            ...(input.signal ? { signal: input.signal } : {}),
        }))));
        workspaceRefs = snapshots.flatMap(snapshot => snapshot.workspaceRefs);
    } catch (error) {
        if (input.signal?.aborted) return fail('cancelled');
        throw error;
    }
    return input.addresses.map(address => matchAcceptedWorkspaceFromRefs({
        workspaceRefs, address, serverId: input.serverId, homeServerId,
    }) as ProjectSetupAcceptedAssociation);
}

/**
 * Resolves the accepted workspace AND its matching `project-organization` row in
 * one batched `readProjectAccountRows` call (eliminating 2x sequential fetches in `projects.inspect`).
 */
export async function resolveProjectSetupAcceptedWorkspaceWithOrganization(input: ProjectAccountRowsInput & Readonly<{
    address: ProjectSetupWorkspaceAddress;
    serverId: string;
    serverHttpBaseUrl: string;
    signal?: AbortSignal;
}>): Promise<Readonly<{ association: ProjectSetupAcceptedAssociation; organization: ProjectAccountOrganizationV1 | null }>> {
    const fail = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    if (!await isServerProfileHomeIdentity(input.serverId, input.address.serverId)) return fail('server_scope_mismatch');
    const homeServerId = await resolveServerProfileHomeIdentityId(input.serverId) ?? input.serverId;
    const qualifiers = [...new Set([input.serverId, homeServerId, input.address.serverId])];
    let workspaceRefs: readonly WorkspaceRefV1[];
    let organizations: readonly Readonly<{ key: Readonly<{ serverId: string; projectKey: string }>; value: ProjectAccountOrganizationV1 }>[];
    try {
        const snapshots = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => Promise.all(qualifiers.map(serverId => readProjectAccountRows({
            ...input, serverId: input.serverId,
            selection: { kinds: ['workspace-ref', 'project-organization'], serverId },
            ...(input.signal ? { signal: input.signal } : {}),
        }))));
        workspaceRefs = snapshots.flatMap(snapshot => snapshot.workspaceRefs);
        organizations = snapshots.flatMap(snapshot => snapshot.organizations);
    } catch (error) {
        if (input.signal?.aborted) return fail('cancelled');
        throw error;
    }
    const association = matchAcceptedWorkspaceFromRefs({
        workspaceRefs, address: input.address, serverId: input.serverId, homeServerId,
    }) as ProjectSetupAcceptedAssociation;
    const organization = organizations.find(entry =>
        entry.key.serverId === association.project.serverId && entry.key.projectKey === association.project.projectId,
    )?.value ?? null;
    return { association, organization };
}

export function resolveProjectSetupAcceptedWorkspace(input: ProjectSetupAcceptedWorkspaceInput & Readonly<{
    allowUnassociated: true;
    allowProjectless: true;
}>): Promise<ProjectSetupAcceptedWorkspace | null>;
export function resolveProjectSetupAcceptedWorkspace(input: ProjectSetupAcceptedWorkspaceInput & Readonly<{
    allowUnassociated: true;
}>): Promise<ProjectSetupAcceptedAssociation | null>;
export function resolveProjectSetupAcceptedWorkspace(input: ProjectAccountRowsInput & Readonly<{
    address: ProjectSetupWorkspaceAddress;
    serverId: string;
    serverHttpBaseUrl: string;
    signal?: AbortSignal;
}>): Promise<ProjectSetupAcceptedAssociation>;
export async function resolveProjectSetupAcceptedWorkspace(input: ProjectSetupAcceptedWorkspaceInput & Readonly<{
    allowUnassociated?: true;
    allowProjectless?: true;
}>): Promise<ProjectSetupAcceptedWorkspace | null> {
    // The typed refusal reaches the Action caller as this code, never as a generic failure.
    const fail = (code: string): never => { throw createActionExecuteFailureError({ ok: false, errorCode: code, error: code }); };
    if (!await isServerProfileHomeIdentity(input.serverId, input.address.serverId)) return fail('server_scope_mismatch');
    const homeServerId = await resolveServerProfileHomeIdentityId(input.serverId) ?? input.serverId;
    let workspaceRefs: readonly WorkspaceRefV1[];
    try {
        const binding = input.authorization?.binding;
        const admission = binding?.deploymentPreparationAdmission;
        // Repository Apply signs its scratch checkout census for the portable Home.
        // Ordinary Project reads still include retained qualifiers to detect alias ambiguity.
        const qualifiers = binding && input.address.workspaceId === undefined
            && admission?.operation === 'template' && admission.mode === 'apply' && admission.workspace
            ? [binding.serverIdentityId]
            : [...new Set([input.serverId, homeServerId, input.address.serverId])];
        const snapshots = await runWithServerHttpBaseUrl(input.serverHttpBaseUrl, () => Promise.all(qualifiers.map(serverId => readProjectAccountRows({
            ...input, serverId: input.serverId,
            selection: input.address.workspaceId
                ? { key: { kind: 'workspace-ref', serverId, id: input.address.workspaceId } }
                : { kinds: ['workspace-ref'], serverId },
            ...(input.signal ? { signal: input.signal } : {}),
        }))));
        workspaceRefs = snapshots.flatMap(snapshot => snapshot.workspaceRefs);
    } catch (error) {
        if (!input.signal?.aborted && input.allowUnassociated && input.address.workspaceId === undefined
            && error instanceof Error && 'code' in error && error.code === 'project_account_rows_unsupported') return null;
        if (input.signal?.aborted) return fail('cancelled');
        throw error;
    }
    const physicalRoot = normalizeWorkspaceRootPathV1(input.physicalRootPath);
    const context = {
        normalizeServerId: (id: string) => id === input.serverId ? homeServerId : id,
        ...(physicalRoot ? { rootsEqual: (candidate: string, requested: string) => candidate === requested || candidate === physicalRoot } : {}),
    };
    const resolved = resolveWorkspaceRefV1(workspaceRefs, input.address, context);
    if (resolved.kind !== 'resolved') {
        // Only a cold root lookup may discover an ordinary, unassociated folder.
        // A known checkout identity becoming unavailable is still a refusal.
        if (resolved.kind === 'missing' && input.allowUnassociated && input.address.workspaceId === undefined) return null;
        if (input.address.workspaceId === undefined) return fail(resolved.kind === 'ambiguous' ? 'project_workspace_ambiguous' : 'project_workspace_unavailable');
        const identity = resolveWorkspaceRefV1(workspaceRefs, { serverId: input.serverId, id: input.address.workspaceId }, context);
        return fail(identity.kind === 'resolved' ? 'project_workspace_changed' : 'project_workspace_unavailable');
    }
    const workspace = resolved.ref;
    // A cold root lookup only opts into a Project when it already has a stable anchor.
    if (!workspace.projectKey && input.address.workspaceId === undefined) {
        if (input.allowProjectless) return { workspace, project: null };
        if (input.allowUnassociated) return null;
        return fail('project_workspace_unavailable');
    }
    const { serverId, projectKey } = projectWorkspaceRefV1(workspace);
    return { workspace, project: { serverId, projectId: projectKey } };
}
