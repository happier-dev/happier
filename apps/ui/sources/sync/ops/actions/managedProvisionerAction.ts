import { isManagedRetainedControlInvocation, MANAGED_DELETE_ACTION_ID_V1, MANAGED_RESIZE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/actionIdsV1';
import { prepareManagedAcquireProvisionerAdmissionV1, prepareManagedPowerProvisionerAdmissionV1, executeManagedProvisionerDiscovery, projectAccountManagedProvisioners,
    type ManagedProvisionerDiscoveryEntry } from '@happier-dev/cli-common/machines/managed/provisioners';
import { isManagedHomeOwnedControlV1, type ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { unwrapManagedMachineReadV1, ManagedMachineActionInputSchemasV1, type ManagedMachineActionInputV1, type ManagedMachineActionOutputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ActionExecutorDeps, ActionExecutorContext, ActionExecuteFailure, HostReviewedChildrenPreparationV1 } from '@happier-dev/protocol/actions/executor/types';
import { readPluginAccountAvailability } from '@/sync/domains/plugins/availability/projection';
import type { LazyActionAccountContext } from './actionAccountContext';
import { createManagedMachineActionClient, ManagedMachineActionError } from '@/sync/api/machines/managedMachineActions';
import { resolvePluginActionConnectedAccountUseRequestsV2 } from '@happier-dev/protocol/plugins/manifest/v2';
import { projectConnectedAccountHostAccessScopes, type ConnectedAccountInvocationPurposeBinding } from '@happier-dev/cli-common/connectedAccounts';
import { bindManagedMachineRoleCredentials, ManagedMachineControllerError, projectManagedMachineRolePurposeBindingsV1, prepareManagedMachinePresetAuthoringV1,
    readManagedMachineRoleCredentialConfigurationsV1, executeManagedMachinePresetCaptureV1, type AdmittedManagedMachinePresetAuthorCensusV1 } from '@happier-dev/cli-common/machines/managed';
import type { MachinePresetCaptureInputV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { PluginJsonValueV2Schema } from '@happier-dev/protocol/plugins/contributions/jsonSchema';
import { openManagedMachineReadSnapshots, requestManagedMachinePresetRecipientCensusInContext } from '@/sync/ops/machines/machinePresetCollectionClient';
import { readUiConnectedAccountActionFormOptions } from '@/sync/ops/connectedAccounts/connectedAccountFormOptions';
import { captureManagedMachinePresetCustodyV1 } from '@/sync/ops/machines/managedMachinePresetCustody';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { MACHINE_PRESET_ARCHIVE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/managed/machinePresetActionIdsV1';
import { prepareUiMachinePresetArchive } from './machinePresetArchive';

/** Exact effects demand one selected declaration; chooser discovery retains the family inventory. */
export async function readUiManagedProvisioners(account: LazyActionAccountContext,
    pluginId?: string): Promise<readonly ManagedProvisionerDiscoveryEntry[] | ActionExecuteFailure> {
    const reader = readPluginAccountAvailability(account.accountLifetime.scope);
    if (pluginId !== undefined) {
        const selection = await reader.ensureCurrentAccountExecution(pluginId);
        account.assertCurrent();
        return selection.kind === 'available' ? projectAccountManagedProvisioners([selection])
            : { ok: false, errorCode: selection.code, error: selection.code };
    }
    const declarations = await reader.ensureCurrentAccountExecutionDeclarations({ family: 'machineProvisioners' });
    account.assertCurrent();
    if (declarations.kind === 'unavailable') return { ok: false as const, errorCode: declarations.code, error: declarations.code };
    return projectAccountManagedProvisioners(declarations.declarations);
}

export async function executeUiManagedProvisionerList(account: LazyActionAccountContext,
    input: ManagedMachineActionInputV1<'machines.provisioners.list'>, signal: AbortSignal = new AbortController().signal,
    context?: Pick<ActionExecutorContext, 'surface' | 'authority' | 'actionCaller'>) {
    const entries = await readUiManagedProvisioners(account, input.contribution?.pluginId);
    return 'ok' in entries ? entries : executeManagedProvisionerDiscovery({
        actionId: 'machines.provisioners.list', value: input, entries,
        // The mounted configurator demands one provider's account choices. The broad
        // chooser only needs declarations and does not read every service's accounts.
        ...(input.contribution ? { readCredentialPurposes: async (entry: ManagedProvisionerDiscoveryEntry) => {
            const selection = readPluginAccountAvailability(account.accountLifetime.scope)
                .readCurrentAccountExecution(entry.contribution.pluginId);
            if (selection.kind !== 'available') return undefined;
            const requests = resolvePluginActionConnectedAccountUseRequestsV2(selection.manifest, entry.descriptor.actions.acquire);
            if (!requests) return undefined;
            const scopes = projectConnectedAccountHostAccessScopes(entry.contribution.pluginId, requests);
            return await Promise.all(scopes.map(async scope => ({
                purpose: { consumer: entry.contribution, purpose: scope.purpose },
                options: [...await readUiConnectedAccountActionFormOptions(account, scope.serviceRefs, signal, context)],
            })));
        } } : {}),
    });
}

async function withUiPresetAuthoringCustody<T>(
    account: LazyActionAccountContext, signal: AbortSignal | undefined,
    operation: (ports: Parameters<typeof prepareManagedMachinePresetAuthoringV1>[1]) => Promise<T>,
): Promise<T | ActionExecuteFailure> {
    const custody = await captureManagedMachinePresetCustodyV1({ account, signal });
    if (!custody) return { ok: false, errorCode: 'content_unavailable', error: 'content_unavailable' };
    try {
        return await operation({
            custody: { accountId: custody.accountId, readWriterMode: async () => custody.mode, open: params => custody.open(params),
                ...(custody.mode === 'e2ee' ? { openE2eeDataKey: custody.openDataKey, readXWingPublicKey: custody.readXWingPublicKey } : {}),
                withE2eeAccountKey: operation => custody.mode === 'e2ee' ? custody.withAccountKey(operation) : null,
                readRecipientCensus: census => requestManagedMachinePresetRecipientCensusInContext({ homeId: census.homeId, account, signal }, census) },
            readSelectedProvisioners: pluginId => readUiManagedProvisioners(account, pluginId),
            randomBytes: getRandomBytes,
        });
    } finally { custody.dispose(); }
}

export async function executeUiManagedMachinePresetCapture(
    input: MachinePresetCaptureInputV1, context: ActionExecutorContext, account: LazyActionAccountContext,
    io: Pick<Parameters<typeof executeManagedMachinePresetCaptureV1>[2], 'readCaptureMachineSetup' | 'create'>,
) {
    return withUiPresetAuthoringCustody(account, context.signal, ports => executeManagedMachinePresetCaptureV1(input, context, { ...ports, ...io }));
}

/** Nothing here may call the provider for a computer made from a preset; its own daemon keeps the same log. */
export function readsManagedLogFromComputer(machine: ManagedMachineV1, actionId: string, input: object): boolean {
    return actionId === 'machines.managed.inspect' && 'includeGuestDiagnostics' in input && input.includeGuestDiagnostics === true
        && !machine.controller && Boolean(machine.preset);
}

/** Runs at original Action preparation, before the executor reviews any descriptor-derived role. */
export async function prepareUiManagedProvisionerAdmission(
    request: Parameters<NonNullable<ActionExecutorDeps['prepareHostReviewedChildren']>>[0],
    account: LazyActionAccountContext | undefined,
    admittedRecipientCensus?: AdmittedManagedMachinePresetAuthorCensusV1,
    retainedCancelRead?: ManagedMachineActionOutputV1<'machines.managed.get'>,
): Promise<HostReviewedChildrenPreparationV1 | ActionExecuteFailure | null> {
    if (request.actionId === MACHINE_PRESET_ARCHIVE_ACTION_ID_V1) {
        if (!account) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
        try {
            return await prepareUiMachinePresetArchive(request, account);
        } catch (error) {
            return { ok: false, ...normalizeActionExecutorThrownError(error, request.actionId) };
        }
    }
    if (request.actionId === 'machines.presets.create' || request.actionId === 'machines.presets.update') {
        if ('capture' in readRecord(request.input)) return null;
        if (!account) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
        return withUiPresetAuthoringCustody(account, request.context.signal,
            ports => prepareManagedMachinePresetAuthoringV1(request, { ...ports, admittedRecipientCensus }));
    }
    if (request.actionId === 'machines.provisioners.check' || request.actionId === 'machines.provisioners.options') {
        const actionId = request.actionId;
        const input = ManagedMachineActionInputSchemasV1[actionId].parse(request.input);
        if ('contributions' in input || input.controller) return null;
        if (!account?.serverIdentityId) return { ok: false, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
        if (input.homeId !== account.serverIdentityId) return { ok: false, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
        const selected = await readPluginAccountAvailability(account.accountLifetime.scope)
            .ensureCurrentAccountExecution(input.contribution.pluginId);
        account.assertCurrent();
        if (selected.kind !== 'available') return { ok: false, errorCode: selected.code, error: selected.code };
        const entry = projectAccountManagedProvisioners([selected]).find(candidate => candidate.contribution.localId === input.contribution.localId);
        const role = actionId === 'machines.provisioners.check' ? 'check' : 'options';
        const localId = entry?.descriptor.actions[role];
        const declaration = selected.manifest.contributes.actions.find(action => action.id === localId);
        if (declaration?.execution.target === 'daemon') {
            return { ok: false, errorCode: 'controller_unavailable', error: 'controller_unavailable' };
        }
        const requests = localId && resolvePluginActionConnectedAccountUseRequestsV2(selected.manifest, localId);
        if (!entry || !localId || !requests) return { ok: false, errorCode: 'provider_unavailable', error: 'provider_unavailable' };
        const identity = { pluginId: input.contribution.pluginId, localId };
        const roleInput = PluginJsonValueV2Schema.parse(actionId === 'machines.provisioners.options' ? input.selectors ?? {} : {});
        let authorizations;
        try {
            authorizations = bindManagedMachineRoleCredentials({
                authorizations: projectConnectedAccountHostAccessScopes(identity.pluginId, requests).map(scope => ({
                    ...scope, purpose: { consumer: identity, purpose: scope.purpose },
                })),
                provider: input.contribution, credentials: input.credentials,
                qualification: { descriptor: entry.descriptor, launch: input.selectors },
            });
        } catch (error) {
            if (!(error instanceof ManagedMachineControllerError)) throw error;
            return { ok: false, errorCode: error.code, error: error.code };
        }
        // Retain the selected role and its qualified credentials through ordinary
        // child admission; Account discovery never needs a controller or Home write.
        return { children: [{ action: identity, role, input: roleInput }],
            executeAdmittedAction: async ({ context }) => {
                let active = true;
                const binding: ConnectedAccountInvocationPurposeBinding = {
                    identity, operationId: context.operationAcceptance?.operationId ?? context.actionRequestId!,
                    purposes: authorizations.map(authorization => authorization.purpose),
                    purposeBindings: projectManagedMachineRolePurposeBindingsV1(authorizations),
                    isCurrent: () => active && !context.signal?.aborted,
                    managedOperation: { role,
                        credentialConfigurations: readManagedMachineRoleCredentialConfigurationsV1(authorizations),
                        isCurrent: currentRole => active && currentRole === role && !context.signal?.aborted },
                };
                try {
                    const result = await executeManagedProvisionerDiscovery({ actionId, value: input, entries: [entry],
                        invoke: async () => {
                            const invoked = await context.hostReviewedChild!.invoke({ action: identity, role, input: roleInput,
                                invocationServices: { connectedAccountPurposeBinding: binding } });
                            if (!invoked.ok) throw ManagedMachineControllerError.fromActionFailure(invoked, actionId, identity);
                            return invoked.result;
                        } });
                    return { ok: true, result };
                } catch (error) {
                    if (!context.signal?.aborted && error instanceof ManagedMachineControllerError) {
                        return error.toActionFailure(actionId);
                    }
                    const code = context.signal?.aborted ? 'cancelled' : 'provider_unavailable';
                    return { ok: false, errorCode: code, error: code };
                } finally { active = false; }
            } };
    }
    const readSelected = async (pluginId: string) => account ? readUiManagedProvisioners(account, pluginId) : null;
    if (request.actionId === 'machines.managed.power.set' || request.actionId === MANAGED_RESIZE_ACTION_ID_V1 || request.actionId === 'machines.managed.inspect'
        || request.actionId === 'machines.managed.bootstrap.retry'
        || (request.actionId === MANAGED_DELETE_ACTION_ID_V1 && isManagedRetainedControlInvocation(request.actionId, request.input))
        || request.actionId === 'machines.managed.cancel') {
        const input = ManagedMachineActionInputSchemasV1[request.actionId].parse(request.input);
        if ('when' in input && input.when !== 'now') return null;
        if (!account?.serverIdentityId) return { ok: false as const, errorCode: 'admission_unavailable', error: 'admission_unavailable' };
        if (input.homeId !== account.serverIdentityId) return { ok: false as const, errorCode: 'server_target_mismatch', error: 'server_target_mismatch' };
        try {
            const read = retainedCancelRead ?? await createManagedMachineActionClient({ request: account.request }).execute('machines.managed.get',
                { homeId: input.homeId, managedId: input.managedId }, { signal: request.context.signal });
            account.assertCurrent();
            const structural = unwrapManagedMachineReadV1(read);
            if (structural.id !== input.managedId || structural.homeId !== input.homeId)
                return { ok: false as const, errorCode: 'managed_response_invalid', error: 'managed_response_invalid' };
            if (structural.controller || isManagedHomeOwnedControlV1(structural, request.actionId, input)
                || readsManagedLogFromComputer(structural, request.actionId, input)) return null;
            const [opened] = await openManagedMachineReadSnapshots(account.accountLifetime.scope, [read], request.context.signal);
            account.assertCurrent();
            if (!opened?.launch) return { ok: false as const, errorCode: 'content_unavailable', error: 'content_unavailable' };
            return prepareManagedPowerProvisionerAdmissionV1(opened, readSelected, request.actionId,
                'includeGuestDiagnostics' in input && input.includeGuestDiagnostics ? { includeGuestDiagnostics: true } : undefined);
        } catch (error) {
            const code = request.context.signal?.aborted ? 'cancelled'
                : error instanceof ManagedMachineActionError ? error.code : 'managed_request_failed';
            return prepareManagedPowerProvisionerAdmissionV1({ ok: false, errorCode: code, error: code }, readSelected, request.actionId);
        }
    }
    return prepareManagedAcquireProvisionerAdmissionV1(request, readSelected);
}
