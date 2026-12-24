import { expect, it } from 'vitest';
import type { JsonValue } from '@happier-dev/protocol';
import { MachineProvisionerContributionV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedMachineControllerError, ManagedMachineNativeRefusal } from './controllerErrors.js';
import { prepareManagedMachineDeleteIntent, settleManagedMachineDeleteIntent } from './destroy.js';

it.each([false, true])('preserves unknown Delete diagnostics without overriding confirmed absence (report rejected=%s)', async rejected => {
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
    const settled = { ...machine, allocation: 'confirmed-absent' as const };
    const work = settleManagedMachineDeleteIntent({ machine,
        // The contributed native Action and Home report are external boundaries.
        invoke: async (role): Promise<JsonValue> => role === 'destroy'
            ? { kind: 'unknown', code: 'native_command_failed', nativeCause }
            : { observedAt: 2, availability: 'absent' },
        report: async deletion => {
            expect(deletion).toMatchObject({ result: { kind: 'unknown', code: 'native_command_failed', nativeCause },
                observation: { availability: 'absent' } });
            if (rejected) throw reportError;
            return settled;
        },
        onNativeFailureReportError: error => { warnings.push(error); },
    });
    if (rejected) {
        const error = await work.catch((failure: unknown) => failure);
        expect(error).toBeInstanceOf(ManagedMachineControllerError);
        expect(error).not.toBeInstanceOf(ManagedMachineNativeRefusal);
        expect(error).toMatchObject({ code: 'native_command_failed', details: { kind: 'managedNative', nativeCause } });
        expect(warnings).toEqual([reportError]);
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
