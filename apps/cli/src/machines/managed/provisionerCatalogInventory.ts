import { createAccountServerActionDeps } from '@/api/accountServerActionDeps';
import { listQualifiedConnectedAccountsV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveExternalActionServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import { createCliPrivateLabelActionOpener } from '@/api/privateLabels';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createConnectedAccountActionTeamResourceCatalogReader } from '@/daemon/connectedServices/purposeBindings/actionTeamResourceCatalog';
import type { RequesterActionFormConnectedAccountInventory } from '@/daemon/connectedServices/purposeBindings/createDaemonConnectedAccountPurposeBindingRuntime';
import { hasInstalledRuntimeAccountCustody } from '@/daemon/lifecycle/requesterWorkAttribution';
import { readRequesterAccountActionTransportContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { MACHINE_PROVISIONERS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import type { ManagedMachineAcquisitionDriverInput } from './acquire';
import { ManagedMachineControllerError } from './controllerErrors';

/** Select authority once for the form's personal and Team metadata reads. */
export function resolveProvisionerCatalogInventory(
    input: Pick<ManagedMachineAcquisitionDriverInput, 'credentials' | 'serverUrl' | 'homeId' | 'controller' | 'externalActionMachineRequestPrivateKey'>,
    context: ActionExecutorContext | undefined,
): RequesterActionFormConnectedAccountInventory | undefined {
    const installedAccountId = readAccountIdFromToken(input.credentials.token);
    const authorization = context?.externalActionExecutionAuthorization;
    if (!authorization) {
        const installedScopeAccountId = context?.machineAdmission?.custodianAccountId ?? context?.runtimeAccountId;
        if (context?.externalActionCredential || context?.actionCaller?.kind === 'session'
            || !hasInstalledRuntimeAccountCustody(context?.machineAdmission)
            || (installedScopeAccountId && installedScopeAccountId !== installedAccountId)) {
            throw new ManagedMachineControllerError('credential_unavailable');
        }
        return undefined;
    }

    const signing = { daemonToken: '', serverIdentityId: input.homeId,
        privateKey: input.externalActionMachineRequestPrivateKey, installationId: input.controller.installationId };
    const { homeDomainAction } = createAccountServerActionDeps({
        serverId: input.homeId, serverHttpBaseUrl: input.serverUrl,
        token: signing.daemonToken, serverIdentityId: signing.serverIdentityId,
        externalActionMachineRequestPrivateKey: signing.privateKey,
        externalActionMachineInstallationId: signing.installationId,
    });
    const canOpenInstalledLabels = hasInstalledRuntimeAccountCustody(context?.machineAdmission, authorization)
        && authorization.binding.custodianAccountId === installedAccountId;
    const requesterCredentials = readRequesterAccountActionTransportContext(authorization)?.credentials;
    return {
        listAccounts: (service, signal) => runWithServerHttpBaseUrl(input.serverUrl, () => listQualifiedConnectedAccountsV4({
            service, signal, authorizeRequest: request => {
                const signed = resolveExternalActionServerRequestHeaders({
                    ...signing, ...request, context, effectActionId: MACHINE_PROVISIONERS_LIST_ACTION_ID_V1,
                });
                if (!signed.ok) throw new ManagedMachineControllerError('credential_unavailable');
                return signed.headers;
            },
        })),
        listTeamResources: createConnectedAccountActionTeamResourceCatalogReader({
            homeDomainAction: request => homeDomainAction!({
                ...request, context: { ...request.context, ...context, serverId: undefined },
            }),
            privateLabelOpen: createCliPrivateLabelActionOpener(
                (requesterCredentials ?? (canOpenInstalledLabels ? input.credentials : undefined))?.encryption,
            ),
        }),
    };
}
