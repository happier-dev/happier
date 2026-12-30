import { expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/protocol';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineControllerError, ManagedMachineNativeRefusal } from './controllerErrors.js';
import { executeManagedMachineDeleteIntent, prepareManagedMachineDeleteIntent, settleManagedMachineDeleteIntent, withManagedControlConnections } from './destroy.js';
import { QualifiedConnectedAccountProfileV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { executeManagedMachinePowerIntent } from './power.js';

it.each(['absent', 'pending', 'rejected'] as const)('settles unknown Delete diagnostics after an %s report', async reportOutcome => {
    const machine = ManagedMachineFullV1Schema.parse({
        id: 'retained', homeId: 'home', custodianAccountId: 'owner',
        launch: { provider: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, name: 'guest', choices: {} },
        resource: { contributionRef: { pluginId: 'acme.compute', localId: 'vm' }, schemaVersion: 1, value: { id: 'same-native' } },
        allocation: 'bound', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    });
    const nativeCause = { localCause: 'native_command_failed', command: 'delete', exitCode: 1,
        stderr: 'Native command failed for [redacted]' } as const;
    const reportError = new ManagedMachineControllerError('invalid-params', 400);
    const warnings: unknown[] = [];
    const settled = reportOutcome === 'pending' ? machine : { ...machine, allocation: 'confirmed-absent' as const };
    const observation: JsonValue = reportOutcome === 'pending'
        ? { observedAt: 2, availability: 'present', power: 'stopped' }
        : { observedAt: 2, availability: 'absent' };
    const work = settleManagedMachineDeleteIntent({ machine,
        // The contributed native Action and Home report are external boundaries.
        invoke: async (role): Promise<JsonValue> => role === 'destroy'
            ? { kind: 'unknown', code: 'native_command_failed', nativeCause }
            : observation,
        report: async deletion => {
            expect(deletion).toMatchObject({ result: { kind: 'unknown', code: 'native_command_failed', nativeCause },
                observation });
            if (reportOutcome === 'rejected') throw reportError;
            return settled;
        },
        onNativeFailureReportError: error => { warnings.push(error); },
    });
    if (reportOutcome !== 'absent') {
        const error = await work.catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(ManagedMachineControllerError);
        expect(error).not.toBeInstanceOf(ManagedMachineNativeRefusal);
        expect(error).toMatchObject({ code: 'native_command_failed', details: { kind: 'managedNative', nativeCause } });
        expect(warnings).toEqual(reportOutcome === 'rejected' ? [reportError] : []);
    } else {
        await expect(work).resolves.toBe(settled);
        expect(warnings).toEqual([]);
    }
});

it.each([
    { earlier: 'pending', recovery: undefined },
    { earlier: 'unknown', recovery: { reference: 'retained', reason: 'native_acquisition_unconfirmed' } },
])('finds the computer of an acquisition whose answer was lost before Delete removes it (earlier read $earlier)', async ({ recovery }) => {
    const provider = { pluginId: 'acme.compute', localId: 'vm' };
    const provisioner = MachineProvisionerContributionV1Schema.parse({ id: 'vm', title: 'Compute', icon: 'cloud', resourceKind: 'compute', schemaVersion: 1,
        launchSchema: { type: 'object', properties: {}, additionalProperties: false },
        resourceSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'], additionalProperties: false },
        platforms: ['linux'], prerequisites: [], billing: { location: 'cloud', stoppedBilling: 'billed' }, retention: { supportedIntents: ['start', 'delete'] },
        actions: { acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy', check: 'check', power: 'power' },
        reconciliation: { nativeOperationSchema: { type: 'object', properties: { correlation: { type: 'string' } }, required: ['correlation'], additionalProperties: false },
            action: 'reconcile' },
        bootstrapTransport: { kind: 'native', exec: 'exec', putFile: 'put-file' } });
    const row = { id: 'retained', homeId: 'home', custodianAccountId: 'owner', launch: { provider, schemaVersion: 1, name: 'guest', choices: {} },
        nativeOperationRef: { contributionRef: provider, schemaVersion: 1, value: { correlation: 'retained' } },
        allocation: 'may-exist', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false };
    const resource = { contributionRef: provider, schemaVersion: 1, value: { id: 'found' }, origin: 'created' as const };
    const prepared = await prepareManagedMachineDeleteIntent({ requestId: 'delete', provisioner,
        machine: ManagedMachineFullV1Schema.parse({ ...row, ...(recovery ? { recovery } : {}) }),
        // The contributed native Action and Home report are external boundaries.
        invoke: async (role): Promise<JsonValue> => {
            expect(role).toBe('reconcile');
            return { kind: 'bound', resource };
        },
        home: { correlation: machine => ({ homeId: machine.homeId, managedId: machine.id, expectedIntentRevision: machine.intentRevision, requestId: 'delete' }),
            row: async () => ManagedMachineFullV1Schema.parse({ ...row, nativeOperationRef: undefined, allocation: 'bound', resource }) } });
    expect(prepared.resource?.value).toEqual({ id: 'found' });
});

const deleteService = { pluginId: 'acme.compute', localId: 'account' };
const connection = (accountId: string, organizationId: string | null, status: 'connected' | 'needs_reauth' = 'connected') =>
    QualifiedConnectedAccountProfileV4Schema.parse({ ref: { service: deleteService, accountId }, status, authenticationModeId: 'token',
        configurationReady: true, configurationRevision: null, revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
        scopes: [], displayName: accountId, providerIdentity: { accountId: null, email: null, organizationId } });

it.each([
    { name: 'keeps a usable connection', accounts: [connection('other', 'org-a'), connection('recorded', 'org-a')], recorded: 'works', used: ['recorded'], outcome: 'confirmed' },
    { name: 'keeps another failure of a usable connection', accounts: [connection('recorded', 'org-a'), connection('same', 'org-a')], recorded: 'provider_unavailable',
        used: ['recorded'], outcome: 'provider_unavailable' },
    { name: 'passes over another organization listed first', accounts: [connection('wrong', 'org-b'), connection('same', 'org-a')], recorded: 'binding_unavailable',
        used: ['recorded', 'same'], outcome: 'confirmed' },
    { name: 'passes over a connection that needs sign-in', accounts: [connection('ended', 'org-a', 'needs_reauth'), connection('same', 'org-a')],
        recorded: 'binding_unavailable', used: ['recorded', 'same'], outcome: 'confirmed' },
    { name: 'replaces a refused key', accounts: [connection('recorded', 'org-a'), connection('same', 'org-a')], recorded: 'refused',
        used: ['recorded', 'same'], outcome: 'confirmed' },
    { name: 'continues a retained deletion', accounts: [connection('same', 'org-a')], recorded: 'binding_unavailable', retained: true,
        used: ['recorded', 'same'], outcome: 'confirmed' },
    { name: 'uses no connection of another organization', accounts: [connection('wrong', 'org-b')], recorded: 'binding_unavailable',
        used: ['recorded'], outcome: 'connected_service_credential_reconnect_required' },
    { name: 'uses no connection without a provider identity', accounts: [connection('unproved', null)], recorded: 'binding_unavailable',
        used: ['recorded'], outcome: 'connected_service_credential_reconnect_required' },
    { name: 'gives a provider without that proof no replacement', accounts: [connection('same', 'org-a')], recorded: 'binding_unavailable', resource: { id: 'vm-1' },
        used: ['recorded'], outcome: 'connected_service_credential_reconnect_required' },
    { name: 'reports a refused key when nothing replaces it', accounts: [connection('recorded', 'org-a')], recorded: 'refused',
        used: ['recorded'], outcome: 'credential_unavailable' },
])('$name when Delete runs', async scenario => {
    const provider = { pluginId: 'acme.compute', localId: 'vm' };
    const value = scenario.resource ?? { id: 'vm-1', organizationId: 'org-a' };
    const purpose = { consumer: provider, purpose: 'management' };
    const machine = ManagedMachineFullV1Schema.parse({ id: 'retained', homeId: 'home', custodianAccountId: 'owner',
        launch: { provider, schemaVersion: 1, name: 'guest', choices: {},
            credentials: [{ purpose, account: { service: deleteService, accountId: 'recorded' }, configurationRevision: 'first' }] },
        ...(scenario.retained ? { nativeOperationRef: { contributionRef: provider, schemaVersion: 1, value: { kind: 'delete', resource: value } } }
            : { resource: { contributionRef: provider, schemaVersion: 1, value } }),
        allocation: scenario.retained ? 'may-exist' : 'bound', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const used: string[] = [];
    let listed = 0;
    let loggedOut = 0;
    const work = executeManagedMachineDeleteIntent({ machine, io: { beforeDestroy: async () => { loggedOut++; } },
        // Home's connection list and the contributed native Action are external boundaries.
        invoke: withManagedControlConnections(async (role, _body, io): Promise<JsonValue> => {
            if (role === 'inspect') return { observedAt: 2, availability: 'unavailable', reason: 'provider_unavailable' };
            const selected = io?.credentials ?? machine.launch.credentials;
            expect(selected).toHaveLength(1);
            expect(selected![0].purpose).toEqual(purpose);
            const accountId = 'account' in selected![0] ? selected![0].account.accountId : 'team';
            used.push(accountId);
            // A missing binding is refused before the native role starts.
            if (accountId !== 'recorded' || scenario.recorded !== 'binding_unavailable') await io?.beforeDestroy?.(async () => null);
            if (accountId !== 'recorded' || scenario.recorded === 'works') return { kind: 'confirmed' };
            if (scenario.recorded === 'refused') return { kind: 'unknown', code: 'credential_unavailable' };
            throw new ManagedMachineControllerError(scenario.recorded === 'binding_unavailable'
                ? 'plugin_connected_account_binding_unavailable' : scenario.recorded);
        }, () => machine, { listAccounts: async service => { expect(service).toEqual(deleteService); listed++; return scenario.accounts; } }) });
    const outcome = await work.then(({ result, observation }) => {
        expect(observation?.availability === 'absent').toBe(result.kind === 'confirmed');
        return result.kind === 'confirmed' ? 'confirmed' : 'code' in result ? result.code : result.kind;
    }, (error: unknown) => error instanceof ManagedMachineControllerError ? error.code : error);
    expect(outcome).toBe(scenario.outcome);
    expect(used).toEqual(scenario.used);
    expect(loggedOut).toBe(scenario.recorded === 'binding_unavailable' && scenario.outcome !== 'confirmed' ? 0 : 1);
    expect(listed).toBe(scenario.recorded === 'works' ? 0 : 1);
});

it('uses the exact Vercel project replacement for Delete', async () => {
    const provider = { pluginId: 'happier.machine.vercel', localId: 'vercel' };
    const service = { pluginId: provider.pluginId, localId: 'vercel-account' };
    const scope = { teamId: 'team-one', projectId: 'project-right' };
    const machine = ManagedMachineFullV1Schema.parse({
        id: 'retained', homeId: 'home', custodianAccountId: 'owner',
        launch: { provider, schemaVersion: 1, name: 'guest', choices: {},
            credentials: [{ purpose: { consumer: provider, purpose: 'cloud-api' }, account: { service, accountId: 'recorded' } }] },
        resource: { contributionRef: provider, schemaVersion: 1, value: { ...scope, name: 'guest', managedId: 'retained', createdAt: 1 } },
        allocation: 'bound', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    });
    const accounts = ['wrong', 'right'].map(accountId => ({
        ...connection(accountId, scope.teamId), ref: { service, accountId }, configurationRevision: 'current',
    }));
    const connections = {
        listAccounts: async () => accounts,
        readConfigurationValues: async (account: typeof accounts[number]) => ({
            ...scope, projectId: account.ref.accountId === 'wrong' ? 'project-wrong' : scope.projectId,
        }),
    };
    const used: string[] = [];
    const invoke = withManagedControlConnections(async (_role, _body, io): Promise<JsonValue> => {
        const binding = (io?.credentials ?? machine.launch.credentials)?.[0];
        if (!binding || !('account' in binding)) throw new Error('Expected a connected account');
        if (binding.account.accountId === 'recorded') throw new ManagedMachineControllerError('plugin_connected_account_binding_unavailable');
        used.push(binding.account.accountId);
        return { kind: 'confirmed' };
    }, () => machine, connections);
    await expect(executeManagedMachineDeleteIntent({ machine, invoke })).resolves.toMatchObject({ result: { kind: 'confirmed' } });
    expect(used).toEqual(['right']);
});

it('keeps the refusal of the effect guard, whatever happened to the connection', async () => {
    const provider = { pluginId: 'acme.compute', localId: 'vm' };
    const machine = ManagedMachineFullV1Schema.parse({ id: 'retained', homeId: 'home', custodianAccountId: 'owner',
        launch: { provider, schemaVersion: 1, name: 'guest', choices: {},
            credentials: [{ purpose: { consumer: provider, purpose: 'management' }, account: { service: deleteService, accountId: 'recorded' } }] },
        resource: { contributionRef: provider, schemaVersion: 1, value: { id: 'vm-1', organizationId: 'org-a' } },
        allocation: 'bound', creationState: 'active', desired: 'delete', desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false });
    const busy = new ManagedMachineControllerError('activity_changed');
    let effects = 0;
    await expect(executeManagedMachineDeleteIntent({ machine,
        io: { beforeNativeEffect: async () => { throw busy; } },
        invoke: withManagedControlConnections(async (_role, _body, io): Promise<JsonValue> => {
            await io?.beforeNativeEffect?.();
            effects++;
            return { kind: 'confirmed' };
        }, () => machine, { listAccounts: async () => [connection('same', 'org-a')] }),
    })).rejects.toBe(busy);
    expect(effects).toBe(0);
});


it.each([
    { desired: 'delete', effect: 'destroy', visible: true },
    { desired: 'stop', effect: 'power', visible: true },
    { desired: 'start', effect: 'power', visible: true },
    { desired: 'delete', effect: 'destroy', visible: false },
    { desired: 'stop', effect: 'power', visible: false },
    { desired: 'start', effect: 'power', visible: false },
    { desired: 'delete', effect: 'destroy', visible: false, outage: true },
] as const)('uses the reconnected E2B account for $desired only when the sandbox is visible ($visible)', async scenario => {
    const { desired, effect, visible } = scenario;
    let outage = 'outage' in scenario;
    const provider = { pluginId: 'happier.machine.e2b', localId: 'e2b' };
    const service = { pluginId: provider.pluginId, localId: 'e2b-account' };
    const resource = { sandboxId: 'retained-sandbox', managedId: 'retained' };
    const machine = ManagedMachineFullV1Schema.parse({
        id: 'retained', homeId: 'home', custodianAccountId: 'owner',
        launch: { provider, schemaVersion: 1, name: 'guest', choices: {},
            credentials: [{ purpose: { consumer: provider, purpose: 'cloud-api' }, account: { service, accountId: 'recorded' } }] },
        resource: { contributionRef: provider, schemaVersion: 1, value: resource },
        allocation: 'bound', creationState: 'active', desired, desiredWhen: 'now', intentRevision: 1,
        retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
    });
    const calls: string[] = [];
    // The provider Action and the custodian's connection inventory are external boundaries.
    const invoke = withManagedControlConnections(async (role, body, io): Promise<JsonValue> => {
        const binding = (io?.credentials ?? machine.launch.credentials)?.[0];
        if (!binding || !('account' in binding)) throw new Error('Expected a connected account');
        if (binding.account.accountId === 'recorded') throw new ManagedMachineControllerError('plugin_connected_account_binding_unavailable');
        expect(body).toMatchObject({ resource });
        calls.push(role);
        if (role === 'inspect') {
            if (outage) return { observedAt: 1, availability: 'unavailable', reason: 'provider_unavailable' };
            return visible || 'outage' in scenario ? { observedAt: 1, availability: 'present',
                power: desired === 'start' && calls.includes('power') ? 'running' : 'suspended', storage: 'retained' }
                : { observedAt: 1, availability: 'absent', storage: 'lost' };
        }
        return { kind: 'confirmed' };
    }, () => machine, { listAccounts: async accountService => {
        expect(accountService).toEqual(service);
        return [{ ...connection('reconnected', null), ref: { service, accountId: 'reconnected' } }];
    } });
    const execute = () => desired === 'delete' ? executeManagedMachineDeleteIntent({ machine, invoke })
        : executeManagedMachinePowerIntent({ machine, invoke });
    const work = execute();
    if ('outage' in scenario) {
        await expect(work).rejects.toMatchObject({ code: 'provider_unavailable' });
        expect(calls).toEqual(['inspect']);
        outage = false;
        await expect(execute()).resolves.toMatchObject({ result: { kind: 'confirmed' } });
        expect(calls).toEqual(['inspect', 'inspect', effect]);
    } else if (visible) {
        await expect(work).resolves.toMatchObject({ result: { kind: 'confirmed' },
            observation: { availability: desired === 'delete' ? 'absent' : 'present' } });
        expect(calls).toEqual(desired === 'delete' ? ['inspect', effect] : ['inspect', effect, 'inspect']);
        if (desired === 'start') await expect(work).resolves.toMatchObject({ observation: { power: 'running' } });
    } else {
        await expect(work).rejects.toMatchObject({ code: 'connected_service_credential_reconnect_required' });
        expect(calls).toEqual(['inspect']);
    }
});
