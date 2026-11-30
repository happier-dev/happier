import * as schemas from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import * as strictJson from '@happier-dev/protocol/plugins/contributions/strictJsonValue';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { ManagedMachineFullV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { expect, it, vi } from 'vitest';

import { serializeManagedInputRuntime } from '../machineSerialization';
import { projectManagedMachineFull } from './managedMachineProjection';
import type { StoredManagedMachine } from './managedRows';

function managedRow(index: number) {
    const provider = { pluginId: 'fixture.managed-census', localId: 'guest' };
    const launch = { provider, schemaVersion: 1, name: 'Guest', choices: {} };
    const billing = { location: 'cloud', stoppedBilling: 'not-billed' };
    const retentionCapabilities = { supportedIntents: ['delete'], finiteOnly: true };
    const retention = { kind: 'until-delete' };
    const launchSchema = {
        type: 'object', additionalProperties: false,
        properties: Object.fromEntries(Array.from({ length: 40 }, (_, field) =>
            [`option-${field}`, { anyOf: [{ type: 'string' }, { type: 'integer' }] }])),
    };
    return {
        id: `managed-${index}`, homeId: 'home', custodianAccountId: 'owner',
        controllerMachineId: null, controllerInstallationId: null,
        admittedActionRequestId: `request-${index}`, admittedInput: {},
        presetId: null, presetRevision: null, presetConfigurationRevision: null, presetSetupRevision: null,
        lastSessionStartedAt: null, launch,
        reviewedFacts: { launch, billing, retentionCapabilities, retention, optionStatus: 'current',
            prerequisites: [], wakeOnAcceptedMessage: false,
            provisioner: { id: 'guest', title: 'Guest', icon: 'server', resourceKind: 'sandbox', schemaVersion: 1,
                launchSchema, resourceSchema: { type: 'object', additionalProperties: false },
                platforms: ['linux'], prerequisites: [], billing, retention: retentionCapabilities,
                actions: { check: 'check', acquire: 'acquire', bootstrap: 'bootstrap', inspect: 'inspect', destroy: 'destroy' } } },
        allocation: 'bound', creationState: 'active', resource: { contributionRef: provider, schemaVersion: 1, value: {} },
        machineSetup: null, nativeOperationRef: null, recovery: null, bootstrapCredentialRef: null,
        enrolledMachineId: `guest-${index}`, desired: 'start', desiredWhen: 'now', desiredAfterMs: null,
        intentRevision: 0, archivedAt: null, retention, wakeOnAcceptedMessage: false,
        observation: { observedAt: 1, availability: 'present', storage: 'retained', power: 'running' }, cleanup: null,
        createdAt: new Date(1), updatedAt: new Date(2),
    } satisfies StoredManagedMachine;
}

it('reuses unchanged managed declarations across a census and projects changed stored runtime facts', () => {
    const rows = Array.from({ length: 110 }, (_, index) => managedRow(index));
    // Exclude first-use lazy schema setup from the census comparison.
    expect(projectManagedMachineFull(managedRow(-1)).reviewedFacts?.provisioner?.id).toBe('guest');
    const normalization = vi.spyOn(schemas, 'normalizePluginJsonSchema');
    const clones = vi.spyOn(strictJson, 'cloneStrictPluginJsonValue');
    try {
        const samples = [0, 1].map(() => {
            normalization.mockClear();
            clones.mockClear();
            const stored = structuredClone(rows);
            const start = performance.now();
            const result = stored.map(row => serializeManagedInputRuntime({ id: row.enrolledMachineId!, managedResource: row }));
            return { wire: JSON.stringify(result), ms: performance.now() - start,
                normalizations: normalization.mock.calls.length, schemaClones: clones.mock.calls.filter(([, path]) => path === 'schema').length };
        });
        console.info('managed-census-projection-cost', samples.map(({ wire, ...cost }) => ({ bytes: wire.length, ...cost })));
        expect(samples[0]!.wire).toBe(samples[1]!.wire);
        expect(JSON.parse(samples[0]!.wire)).toEqual(rows.map(() => ({
            nativeReady: true, wakeState: null, newSessionWake: { kind: 'unavailable', reason: 'no_controller' }, state: null,
        })));
        const changed = { ...rows[0]!, observation: { observedAt: 1, availability: 'present', storage: 'retained', power: 'stopped' } };
        expect(serializeManagedInputRuntime({ id: changed.enrolledMachineId!, managedResource: changed })?.state).toBe('asleep');
        expect(samples[0]!.normalizations + samples[1]!.normalizations).toBeLessThanOrEqual(2);
        expect(samples[0]!.schemaClones + samples[1]!.schemaClones).toBeLessThanOrEqual(2);
    } finally {
        normalization.mockRestore();
        clones.mockRestore();
    }
});

it('keeps stored projection bytes and historical wrappers while rejecting invalid known schema fields', () => {
    const row = managedRow(0);
    const raw = projectManagedMachineFull(row, 'owned-inventory');
    const expected = createStoredReadSchema(ManagedMachineFullV1Schema).parse(raw);
    const facts = row.reviewedFacts;
    const declaration = { ...facts.provisioner, futureField: true };
    const historical = { ...row, reviewedFacts: {
        ...facts, provisioner: { provisioner: declaration },
    } } satisfies StoredManagedMachine;
    expect(ManagedMachineFullV1Schema.safeParse({ ...raw, reviewedFacts: { ...facts, provisioner: declaration } }).success)
        .toBe(false);
    expect(JSON.stringify(projectManagedMachineFull(historical))).toBe(JSON.stringify(expected));
    expect(JSON.stringify(projectManagedMachineFull(structuredClone(historical)))).toBe(JSON.stringify(expected));

    const invalid = { ...row, reviewedFacts: {
        ...facts, provisioner: { ...declaration, launchSchema: { type: 'object', additionalProperties: true } },
    } } satisfies StoredManagedMachine;
    expect(serializeManagedInputRuntime({ id: row.enrolledMachineId!, managedResource: invalid })).toBeNull();
});
