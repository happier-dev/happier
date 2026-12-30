import { createExternalActionRequesterServerRequestHeaders } from '@/api/externalActionExecutionAuthorization';
import type { CurrentAccountMachineInventoryItem } from '@/api/machine/resolveCurrentAccountMachineTarget';
import { projectManagedMachineRolePurposeBindingsV1, readManagedMachineRoleCredentialConfigurationsV1,
    bindManagedMachineRoleCredentials, createManagedOpaquePresetReviewedChildPortV1, ManagedMachineControllerError,
    ManagedMachineNativeEffectGuardRefusal, projectAccountManagedProvisioners, resolveRetainedMachineProvisioner,
    type ManagedControlConnections, type ManagedNativeInvocation } from '@happier-dev/cli-common/machines/managed';
import { projectConnectedAccountHostAccessScopes, type ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import { readHostAdmittedReviewedParentV1 } from '@happier-dev/protocol/actions/actionExecutor';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import type { PluginAccountExecutionSelectionV1 } from '@happier-dev/protocol/plugins/availability';
import type { ManagedMachineFullV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedMachinePresetPreparationBindingV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';
import { readMachineProvisionerActionRolesV1, type MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { resolvePluginContributionHostAccessRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { readPluginActionFailureHandlerInvocation } from '@happier-dev/protocol/plugins/actions/invocation';
import { listQualifiedConnectedAccountsV4, readQualifiedConnectedAccountConfigurationV4 } from '@/api/client/qualifiedConnectedAccountApi';
import { parseConnectedAccountConfigurationRecordContent } from '@happier-dev/cli-common/connectedAccounts';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { resolveCliAccountContentStorageContext } from '@/api/client/accountKvJsonTransport';
import { openConnectedAccountContent } from '@/daemon/connectedServices/accountScopedCryptoMaterial';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

/** Finite Account controls and reads consume the same selected, reviewed role port. */
export function createCliManagedAccountNativeInvocation(input: Readonly<{
    machine: ManagedMachineFullV1;
    provisioner: MachineProvisionerContributionV1;
    selected: Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    requestId: string;
    readBootstrapCredential?: () => Promise<Uint8Array>;
}>): ManagedNativeInvocation {
    return createAccountNativeInvocation({ ...input, launch: input.machine.launch,
        useReviewedParent: Boolean(input.machine.preset) });
}

/** Prepared images retain their original launch and do not require a Machine row. */
export function createCliManagedAccountNativeInvocationForLaunch(input: Readonly<{
    launch: ManagedMachinePresetPreparationBindingV1['configuration']['launch'];
    credentialConfigurations: ManagedMachinePresetPreparationBindingV1['credentialConfigurations'];
    provisioner: MachineProvisionerContributionV1;
    selected: Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    requestId: string;
    /** Retained Prepare placement for Machine effects. */
    originalMachineId: string;
    /** Host-captured identity; approval replay does not reconstruct it from caller context. */
    executingMachineId?: string;
    /** Requester-visible publication from Archive's existing original-host read. */
    originalHost?: Pick<CurrentAccountMachineInventoryItem, 'id' | 'access'>;
}>): ManagedNativeInvocation {
    const destroyId = input.provisioner.preparation?.actions.destroy;
    const destroy = input.selected.manifest.contributes.actions.find(action => action.id === destroyId);
    const binding = input.context.externalActionExecutionAuthorization?.binding;
    // Native Prepare is custodian-only. Client-authored preset content cannot
    // transfer that custodian's prepared artifact to another Account.
    if (destroy && destroy.execution?.target !== 'account' && binding
        && binding.accountId !== binding.custodianAccountId) {
        const publishedCustodian = input.originalHost?.id === binding.machineId
            ? input.originalHost.access?.custodian : undefined;
        const custodianName = publishedCustodian?.accountId === binding.custodianAccountId
            ? publishedCustodian.displayName.trim() || binding.custodianAccountId : binding.custodianAccountId;
        throw createActionExecuteFailureError({ ok: false, errorCode: 'credential_scope_denied',
            error: `The image is on ${binding.machineId}; its custodian ${custodianName} must remove it, or Archive from there.`,
            failureCause: { phase: 'machines.presets.archive', errorClass: 'Error', errorCode: 'credential_scope_denied',
                nativeErrorReason: 'prepared_image_custodian_required', httpStatus: null } });
    }
    return createAccountNativeInvocation({ ...input, useReviewedParent: true,
        originalPreparation: { machineId: input.originalMachineId, executingMachineId: input.executingMachineId } });
}

function createAccountNativeInvocation(input: Readonly<{
    launch: ManagedMachinePresetPreparationBindingV1['configuration']['launch'];
    credentialConfigurations?: ManagedMachinePresetPreparationBindingV1['credentialConfigurations'];
    machine?: ManagedMachineFullV1;
    useReviewedParent: boolean;
    provisioner: MachineProvisionerContributionV1;
    selected: Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>;
    context: ActionExecutorContext;
    signal?: AbortSignal;
    requestId: string;
    originalPreparation?: Readonly<{ machineId: string; executingMachineId?: string }>;
    readBootstrapCredential?: () => Promise<Uint8Array>;
}>): ManagedNativeInvocation {
    const { launch, provisioner, selected } = input;
    const reviewedParent = input.useReviewedParent ? readHostAdmittedReviewedParentV1(input.context.hostReviewedChild) : null;
    const roles = readMachineProvisionerActionRolesV1(provisioner);
    return async (role, body, io) => {
        const signal = io?.signal ?? input.signal;
        signal?.throwIfAborted();
        const localId = roles.find(candidate => candidate.role === role)?.action;
        if (!localId) throw new ManagedMachineControllerError('provider_unavailable');
        const identity = { pluginId: launch.provider.pluginId, localId };
        const declaration = selected.manifest.contributes.actions.find(action => action.id === localId);
        if (!declaration) throw new ManagedMachineControllerError('provider_unavailable');
        if (input.originalPreparation && declaration.execution?.target !== 'account') {
            const machineId = input.originalPreparation.executingMachineId;
            // Cross-host routing waits for Home's original-placement admission. Never substitute today's controller.
            if (input.originalPreparation.machineId !== machineId) {
                throw createActionExecuteFailureError({ ok: false,
                    errorCode: 'controller_unavailable', error: 'controller_unavailable' });
            }
        }
        const port = input.useReviewedParent && reviewedParent
            ? createManagedOpaquePresetReviewedChildPortV1({ parent: reviewedParent, context: input.context,
                launch, provisioner, localId, role,
                execute: async (childInput, childContext) => {
                    const execute = childContext.executeHostReviewedChildAction;
                    return execute ? await execute('action.invoke', { action: identity,
                        input: PluginJsonValueV2Schema.parse(childInput) }, childContext)
                        : { ok: false, errorCode: 'credential_scope_denied', error: 'credential_scope_denied' };
                } })
            : input.context.hostReviewedChild;
        if (!port) throw new ManagedMachineControllerError('admission_unavailable');
        const requests = resolvePluginContributionHostAccessRequestsV2({ manifest: selected.manifest, pluginId: identity.pluginId,
            contribution: { family: 'actions', localId }, requestIds: declaration.hostAccess ?? [] });
        const authorizations = bindManagedMachineRoleCredentials({
            authorizations: projectConnectedAccountHostAccessScopes(identity.pluginId, requests).map(scope => ({ ...scope,
                purpose: { consumer: identity, purpose: scope.purpose } })),
            provider: launch.provider, credentials: io?.credentials ?? launch.credentials,
            qualification: { descriptor: provisioner, launch: launch.choices },
        });
        let active = true;
        const binding: ConnectedAccountInvocationPurposeBinding = { identity,
            operationId: input.context.externalActionExecutionAuthorization?.binding.requestId ?? input.requestId,
            purposes: authorizations.map(authorization => authorization.purpose),
            purposeBindings: projectManagedMachineRolePurposeBindingsV1(authorizations),
            actionOperation: { pluginVersion: selected.manifest.version, signal: signal ?? new AbortController().signal,
                resolveRequestHeaders: createExternalActionRequesterServerRequestHeaders(input.context) },
            isCurrent: () => active && !signal?.aborted,
            managedOperation: { role, credentialConfigurations: input.credentialConfigurations
                    ?? readManagedMachineRoleCredentialConfigurationsV1(authorizations),
                isCurrent: currentRole => active && currentRole === role && !signal?.aborted },
        };
        try {
            await io?.beforeNativeEffect?.();
            const result = await port.invoke({ action: identity, role, input: PluginJsonValueV2Schema.parse(body),
                invocationServices: { ...(input.machine ? { managedMachine: input.machine } : {}), connectedAccountPurposeBinding: binding,
                    ...(input.readBootstrapCredential ? { managedBootstrapCredential: {
                        role, isCurrent: () => active && !signal?.aborted, readBootstrapCredential: input.readBootstrapCredential,
                    } } : {}),
                } });
            if (!result.ok) {
                const ErrorClass = readPluginActionFailureHandlerInvocation({ code: result.errorCode, message: result.error,
                    data: result.details }) === 'notStarted'
                    ? ManagedMachineNativeEffectGuardRefusal : ManagedMachineControllerError;
                throw ErrorClass.fromActionFailure(result, 'action.invoke', identity);
            }
            return PluginJsonValueV2Schema.parse(result.result ?? null);
        } finally { active = false; }
    };
}

/** A finite control may look for the owner's other connections when the owner requested it. */
export function resolveManagedControlConnections(machine: ManagedMachineFullV1, input: Readonly<{
    credentials: StoredCredentials; serverUrl: string; context?: ActionExecutorContext;
}>): ManagedControlConnections | undefined {
    const requesterId = input.context?.externalActionExecutionAuthorization?.binding.accountId ?? machine.custodianAccountId;
    if (requesterId !== machine.custodianAccountId || readAccountIdFromToken(input.credentials.token) !== machine.custodianAccountId) return undefined;
    return {
        listAccounts: async (service, signal) => (await runWithServerHttpBaseUrl(input.serverUrl, () => listQualifiedConnectedAccountsV4({
            token: input.credentials.token, service, signal, requestPurpose: 'connected-accounts:purpose-binding' }))).accounts,
        readConfigurationValues: async (profile, signal) => runWithServerHttpBaseUrl(input.serverUrl, async () => {
            const row = await readQualifiedConnectedAccountConfigurationV4({
                token: input.credentials.token, target: { kind: 'account', ref: profile.ref },
                requestPurpose: 'connected-accounts:purpose-binding', signal,
            });
            if (!row || row.revisionSemantics !== 'revisioned' || row.configurationRevision !== profile.configurationRevision
                || row.target.kind !== 'account' || !sameQualifiedConnectedAccountRef(row.target.ref, profile.ref)) return;
            const { mode } = await resolveCliAccountContentStorageContext({
                credentials: input.credentials, serverBaseUrl: input.serverUrl, signal, usage: 'identity',
            });
            const opened = await openConnectedAccountContent({ credentials: input.credentials, serverBaseUrl: input.serverUrl,
                kind: 'configuration', accountMode: mode, envelope: row.configurationContent, signal });
            if (opened.status !== 'opened') return;
            return parseConnectedAccountConfigurationRecordContent(opened.value, row.configurationRevision, 'account').values;
        }),
    };
}

/** The Account-selected declaration is the local effect-time provider owner. */
export function resolveCliManagedAccountProvisioner(machine: ManagedMachineFullV1,
    selected: Extract<PluginAccountExecutionSelectionV1, { kind: 'available' }>): MachineProvisionerContributionV1 {
    const entry = resolveRetainedMachineProvisioner(projectAccountManagedProvisioners([selected]), machine.launch);
    if (!entry) throw new ManagedMachineControllerError('provider_unavailable');
    return entry.descriptor;
}
