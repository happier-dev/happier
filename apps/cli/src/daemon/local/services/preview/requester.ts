import type { RpcHandlerContext } from '@/api/rpc/types';
import type { LocalServicePreviewResourceV1, LocalServicePreviewServiceTargetV1 } from '@happier-dev/protocol/local/services/preview/v1';
import type { createManagedServicesOwner } from '@/plugins/runtime/invocation/services/managedServicesOwner';
import { readRequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { assertLocalServiceCredentialAdmission, assertLocalServiceReadCustody } from '../credentialAdmission';
import { selectVisibleMachineProjectServices } from '../launch/machineServiceDisclosure';
import { readRequesterSessionPlacement } from '@/daemon/sessionRegistry';
import { previewIdForInventoryEntry } from './registry';
import { createLocalServicePreviewServerRoutes, type LocalServicePreviewServerInput } from './serverRoutes';

/** A found program is a requester's while the Session it belongs to runs on this Machine for them. */
export async function isRequesterSessionRunningHere(sessionId: string, accountId: string): Promise<boolean> {
    const placement = await readRequesterSessionPlacement(sessionId, accountId);
    return placement?.running === true && !placement.requiresManagedTarget;
}

/** Select credentials and disclosure together at the preview lifecycle owner. Native
 * registration remains the daemon's job; an Open's viewer admission belongs to its actor. */
export async function admitLocalServicePreviewRequest(input: Readonly<{
    machineId: string;
    serverId?: string;
    accountId?: string;
    server?: LocalServicePreviewServerInput;
    projectManagedServices?: Pick<ReturnType<typeof createManagedServicesOwner>, 'resolveProjectService'>
        & Partial<Pick<ReturnType<typeof createManagedServicesOwner>, 'restoreProjectServices'>>;
    context?: RpcHandlerContext;
    effect: boolean;
}>) {
    const scope = { accountId: input.accountId, machineId: input.machineId, context: input.context };
    const requesterAccountId = await assertLocalServiceReadCustody(scope, 'requester_managed_services');
    await input.projectManagedServices?.restoreProjectServices?.();
    const authorization = input.context?.callerInputAuthorization;
    const admission = input.context?.machineAdmission;
    const requester = readRequesterAccountActionContext(authorization);
    if (requesterAccountId && (input.effect && !authorization || !input.serverId && !authorization
        || authorization && (authorization.binding.accountId !== requesterAccountId
            || authorization.binding.machineId !== input.machineId
            || authorization.binding.custodianAccountId !== input.accountId
            || authorization.binding.installationId !== admission?.installationId))) {
        throw new Error('requester_credentials_unavailable');
    }
    if (input.effect) {
        if (requesterAccountId && (!requester || !await requester.isCurrent())) throw new Error('requester_credentials_unavailable');
        await assertLocalServiceCredentialAdmission({ ...scope, accountId: requesterAccountId ?? input.accountId });
    }
    const serverInput = requesterAccountId && requester && input.server
        ? { ...input.server, token: requester.credentials.token, serverBaseUrl: requester.serverHttpBaseUrl }
        : input.server;
    const selectTargets = async (targets: readonly LocalServicePreviewServiceTargetV1[]) => {
        const handles = targets.flatMap(target => {
            const resolved = input.projectManagedServices?.resolveProjectService(target);
            return resolved?.status === 'found' ? [resolved.handle] : [];
        });
        const serverId = input.serverId ?? authorization?.binding.serverIdentityId;
        return serverId ? await selectVisibleMachineProjectServices({ serverId,
            machineId: input.machineId }, handles, { requesterAccountId,
            context: { externalActionExecutionAuthorization: authorization } }) : [];
    };
    // The id carries the Account it was opened for, so a requester's own found program needs no second record.
    const isOwnInventoryPreview = (resource: LocalServicePreviewResourceV1) => requesterAccountId !== undefined
        && resource.inventoryEntryId !== undefined && resource.previewId === previewIdForInventoryEntry(
            requesterAccountId, resource.machineId, resource.sessionId, resource.inventoryEntryId);
    return {
        requesterOnly: requesterAccountId !== undefined,
        requesterAccountId,
        /** Whose inventory preview this request opens. */
        accountId: requesterAccountId ?? input.accountId,
        async canAccessPreview(resource: LocalServicePreviewResourceV1 | undefined) {
            return !!resource && isOwnInventoryPreview(resource) || await this.canAccess(resource?.serviceTarget);
        },
        server: serverInput ? createLocalServicePreviewServerRoutes(serverInput) : null,
        async canAccess(target: LocalServicePreviewServiceTargetV1 | undefined) {
            return !requesterAccountId || !!target && (await selectTargets([target])).length > 0;
        },
        async selectResources(resources: readonly LocalServicePreviewResourceV1[]) {
            if (!requesterAccountId) return resources;
            const visible = new Set((await selectTargets(resources.flatMap(resource => resource.serviceTarget ? [resource.serviceTarget] : [])))
                .map(handle => handle.instanceId));
            return resources.filter(resource => isOwnInventoryPreview(resource)
                || resource.serviceTarget && visible.has(resource.serviceTarget.managedServiceId));
        },
    };
}
