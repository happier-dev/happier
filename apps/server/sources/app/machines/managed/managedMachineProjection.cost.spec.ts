import * as schemas from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import * as strictJson from '@happier-dev/protocol/plugins/contributions/strictJsonValue';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { ManagedMachineFullV1Schema, ManagedOpaqueMachineSetupStateV1Schema, ManagedOpaquePresetMachineV1Schema } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { ManagedOpaquePresetObservationV1Schema } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { expect, it, vi } from 'vitest';

import { serializeManagedInputRuntime } from '../machineSerialization';
import { projectManagedMachine, projectManagedMachineFull, readStoredPresetLaunch, storeOpaquePresetLaunch } from './managedMachineProjection';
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
        controllerMachineId: null, controllerInstallationId: null, machinePoolId: null,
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

it('validates each opaque field once and rejects private or inconsistent stored fields', () => {
    const full = managedRow(0);
    const row = {
        ...full, presetId: 'preset', presetRevision: 0,
        launch: storeOpaquePresetLaunch({
            contentEncryptionMode: 'plain',
            content: { t: 'plain', v: { v: 1, name: 'Private preset', launch: full.launch } },
            recipients: [],
        }),
        machineSetup: { state: 'pending', operation: { operationId: 'install' } },
    } satisfies StoredManagedMachine;
    const observation = vi.spyOn(ManagedOpaquePresetObservationV1Schema._zod.def.checks![0]!._zod, 'check');
    const setup = vi.spyOn(ManagedOpaqueMachineSetupStateV1Schema._zod.def.checks![0]!._zod, 'check');
    try {
        const projected = projectManagedMachine(row);
        const counts = { observation: observation.mock.calls.length, setup: setup.mock.calls.length };
        expect(ManagedOpaquePresetMachineV1Schema.parse(projected)).toEqual(projected);
        expect(projected).toMatchObject({ observation: row.observation, machineSetup: row.machineSetup });
        for (const key of ['launch', 'resource', 'reviewedFacts']) expect(projected).not.toHaveProperty(key);
        expect(() => projectManagedMachine({ ...row, observation: { ...row.observation, nativeCause: 'private' } })).toThrow();
        expect(() => projectManagedMachine({ ...row, observation: { ...row.observation, observedAt: 'bad' } })).toThrow();
        expect(() => projectManagedMachine({ ...row, machineSetup: { ...row.machineSetup, errorCode: 'bad' } })).toThrow();
        expect(() => projectManagedMachine({ ...row, machineSetup: { state: 'pending', operation: { operationId: 'install', private: true } } })).toThrow();
        console.info('managed-opaque-validation-counts', counts);
        expect(counts).toEqual({ observation: 1, setup: 1 });
    } finally {
        observation.mockRestore();
        setup.mockRestore();
    }
});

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

it.each([
    ['asked for', { cleanup: { disposition: 'pending', reason: 'delete_requested' } }],
    ['not confirmed', { cleanup: { disposition: 'pending', reason: 'native_effect_unknown' }, admittedInput: { submittedEffect: {
        homeId: 'home', managedId: 'managed-0', expectedIntentRevision: 1, requestId: 'delete', intent: 'delete' } } }],
] as const)('never calls a stopped computer asleep while it is being deleted: %s', (_name, deleting) => {
    const stopped = { ...managedRow(0), observation: { observedAt: 1, availability: 'present', storage: 'retained', power: 'stopped' } };
    expect(serializeManagedInputRuntime({ id: stopped.enrolledMachineId!, managedResource: stopped })?.state).toBe('asleep');
    const runtime = serializeManagedInputRuntime({ id: stopped.enrolledMachineId!, managedResource: { ...stopped, desired: 'delete', intentRevision: 1, ...deleting } });
    expect(runtime).toMatchObject({ state: null, wakeState: null });
    expect(runtime).not.toHaveProperty('asleepWake');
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

it('projects legacy raw preset rows as plain full machines while failing closed on malformed opaque envelopes', () => {
    const legacyPresetRow = {
        ...managedRow(0),
        presetId: 'legacy-preset-id',
        presetRevision: 3,
    } satisfies StoredManagedMachine;
    const projected = projectManagedMachine(legacyPresetRow);
    expect(projected).toMatchObject({
        id: legacyPresetRow.id,
        preset: { id: 'legacy-preset-id', revision: 3, contentEncryptionMode: 'plain' },
        launch: legacyPresetRow.launch,
    });
    expect(ManagedMachineFullV1Schema.parse(projected)).toEqual(projected);

    const malformedOpaqueRow = {
        ...managedRow(1),
        presetId: 'opaque-preset-id',
        presetRevision: 1,
        launch: { content: { t: 'plain', v: { v: 1, name: 'Malformed', launch: managedRow(1).launch } }, recipients: [] },
    } satisfies StoredManagedMachine;
    expect(() => projectManagedMachine(malformedOpaqueRow)).toThrow('Expected persisted opaque preset content mode');
});

it('readStoredPresetLaunch projects legacy raw preset rows as plain while failing closed on malformed opaque envelopes', () => {
    const rawLaunch = managedRow(1).launch;
    const projected = readStoredPresetLaunch({ name: 'Legacy raw preset', launch: rawLaunch });
    expect(projected).toEqual({
        contentEncryptionMode: 'plain',
        content: { t: 'plain', v: { v: 1, name: 'Legacy raw preset', launch: rawLaunch } },
        recipients: [],
    });

    const fallbackName = readStoredPresetLaunch({ name: '', launch: rawLaunch });
    expect(fallbackName).toEqual({
        contentEncryptionMode: 'plain',
        content: { t: 'plain', v: { v: 1, name: 'Guest', launch: rawLaunch } },
        recipients: [],
    });

    const withSetupAndController = readStoredPresetLaunch({
        name: 'Legacy with setup',
        launch: { ...rawLaunch, controllerPoolId: '11111111-1111-4111-8111-111111111111', controllerDisplayName: 'Build Host' },
        setup: { items: [{ kind: 'agent', agentId: 'claude' }] },
    });
    expect(withSetupAndController).toEqual({
        contentEncryptionMode: 'plain',
        controllerPoolId: '11111111-1111-4111-8111-111111111111',
        content: { t: 'plain', v: { v: 1, name: 'Legacy with setup', launch: rawLaunch, setup: { items: [{ kind: 'agent', agentId: 'claude' }] }, controllerDisplayName: 'Build Host' } },
        recipients: [],
    });

    const setupOnly = readStoredPresetLaunch({
        name: 'Setup only legacy',
        launch: null,
        setup: { items: [{ kind: 'agent', agentId: 'claude' }] },
    });
    expect(setupOnly).toEqual({
        contentEncryptionMode: 'plain',
        content: { t: 'plain', v: { v: 1, name: 'Setup only legacy', setup: { items: [{ kind: 'agent', agentId: 'claude' }] } } },
        recipients: [],
    });

    expect(() => readStoredPresetLaunch({
        name: 'Malformed',
        launch: { content: { t: 'plain', v: { v: 1, name: 'Malformed', launch: rawLaunch } }, recipients: [] },
    })).toThrow('Expected persisted opaque preset content mode');

    expect(() => readStoredPresetLaunch({ name: 'Broken', launch: null })).toThrow('Expected stored opaque preset launch');
});
