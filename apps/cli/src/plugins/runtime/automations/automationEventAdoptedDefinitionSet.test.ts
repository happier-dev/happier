import { describe, expect, it, vi } from 'vitest';
import { runCheckpointedPluginEventObserverV1, type BackgroundServiceContext } from '@happier-dev/plugin-sdk/background-services';
import type { HostEventEnvelope } from '@happier-dev/plugin-sdk/events';
import {
  admitCheckpointedPluginEventObservationForSourcesV1,
  admitCheckpointedPluginEventObservationV1,
} from '@happier-dev/plugin-sdk/events';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { AutomationEventSourcesListInputV1Schema } from '@happier-dev/protocol/automations/automationActionSpecsV1';
import {
  AutomationSourceSelectorIdV1Schema,
  AutomationTriggerIdSchema,
  type AutomationSourceSelectorIdV1,
} from '@happier-dev/protocol';
import type {
  AutomationEventDeclarationReleaseV1,
  AutomationEventCheckpointRetirementCandidateV1,
  AutomationEventSourceDefinitionV1,
  AutomationEventSourceObservationTransportV1,
  AutomationEventStoredDefinitionProjectionV1,
  AutomationEventStoredDefinitionsReadResultV1,
  AutomationEventSourcesListInputV1,
  AutomationStoredContentEnvelopeV1,
  PluginMachineMaterializationRefV1,
  PluginWebhookInvocationReferenceV1,
} from '@happier-dev/protocol';

import type { AvailableAutomationAccountEncryptionV1 } from './automationAccountCurrentness';
import {
  createAutomationEventAdoptedDefinitionSetV1,
} from './automationEventAdoptedDefinitionSet';

const caller = {
  pluginId: 'com.acme.github',
  machineId: 'machine-current',
  materializationId: 'materialization-current',
} as const satisfies PluginMachineMaterializationRefV1;

function sourceSelector(index: number): AutomationSourceSelectorIdV1 {
  return AutomationSourceSelectorIdV1Schema.parse(
    `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
  );
}

function storedDefinition(index: number): AutomationEventStoredDefinitionProjectionV1 {
  const observationTransport: AutomationEventSourceObservationTransportV1 = {
    kind: 'checkpointedPull',
    watcherMaterializationRef: caller,
  };
  const storedDefinitionEnvelope: AutomationStoredContentEnvelopeV1 = {
    t: 'plain',
    v: {
      v: 1,
      sourceInstanceId: `repository-${index}`,
      sourceConfig: { repositoryId: index },
      filter: null,
      maximumObservationAgeMs: null,
    },
  };
  return {
    automationId: `automation-${String(index).padStart(4, '0')}`,
    triggerId: AutomationTriggerIdSchema.parse(`trigger-${String(index).padStart(4, '0')}`),
    triggerRevision: index,
    eventRef: { pluginId: caller.pluginId, localId: 'repository-event' },
    sourceSelectorId: sourceSelector(index),
    sourceContractVersion: 1,
    observationTransport,
    storedDefinitionEnvelope,
    payloadSchema: { type: 'object' },
  };
}

function durableStoredDefinition(params: Readonly<{
  index: number;
  webhookEndpointId: string;
  webhookRoutingSourceInstanceId: string;
}>): AutomationEventStoredDefinitionProjectionV1 {
  return {
    ...storedDefinition(params.index),
    observationTransport: {
      kind: 'durablePush',
      webhookEndpointId: params.webhookEndpointId,
      endpointMaterializationRef: caller,
      observationStartsAt: 1,
    },
    storedDefinitionEnvelope: {
      t: 'plain',
      v: {
        v: 1,
        sourceInstanceId: `repository-${params.index}`,
        webhookRoutingSourceInstanceId: params.webhookRoutingSourceInstanceId,
        sourceConfig: { repositoryId: params.index },
        filter: null,
        maximumObservationAgeMs: null,
      },
    },
  };
}

function projectStoredDefinition(
  stored: AutomationEventStoredDefinitionProjectionV1,
): AutomationEventSourceDefinitionV1 | null {
  if (stored.storedDefinitionEnvelope.t !== 'plain') return null;
  const payload = stored.storedDefinitionEnvelope.v;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const values = payload as Readonly<{
    sourceInstanceId?: unknown;
    sourceConfig?: unknown;
    filter?: unknown;
    maximumObservationAgeMs?: unknown;
  }>;
  if (
    typeof values.sourceInstanceId !== 'string'
    || values.sourceConfig === undefined
    || values.filter === undefined
    || values.maximumObservationAgeMs === undefined
  ) {
    return null;
  }
  return {
    automationId: stored.automationId,
    triggerId: stored.triggerId,
    triggerRevision: stored.triggerRevision,
    eventRef: stored.eventRef,
    sourceInstanceId: values.sourceInstanceId,
    sourceSelectorId: stored.sourceSelectorId,
    sourceContractVersion: stored.sourceContractVersion,
    sourceConfig: values.sourceConfig as AutomationEventSourceDefinitionV1['sourceConfig'],
    observationTransport: stored.observationTransport,
    filter: values.filter as AutomationEventSourceDefinitionV1['filter'],
    maximumObservationAgeMs: values.maximumObservationAgeMs as AutomationEventSourceDefinitionV1['maximumObservationAgeMs'],
  };
}

function projectDurableStoredDefinition(
  stored: AutomationEventStoredDefinitionProjectionV1,
): AutomationEventSourceDefinitionV1 & Readonly<{ webhookRoutingSourceInstanceId?: string }> | null {
  const projected = projectStoredDefinition(stored);
  if (projected === null || stored.storedDefinitionEnvelope.t !== 'plain') return null;
  const value = stored.storedDefinitionEnvelope.v;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const webhookRoutingSourceInstanceId = (value as Readonly<{
    webhookRoutingSourceInstanceId?: unknown;
  }>).webhookRoutingSourceInstanceId;
  return typeof webhookRoutingSourceInstanceId === 'string'
    ? { ...projected, webhookRoutingSourceInstanceId }
    : null;
}

const durableWebhookInvocationReference = {
  v: 1,
  deliveryId: 'delivery-1',
  endpoint: {
    webhookEndpointId: 'wh_ep_AAECAwQFBgcICQoLDA0ODw',
    revision: 3,
    webhookContribution: { pluginId: caller.pluginId, localId: 'repository-events' },
    handlerActionLocalId: 'receive-repository-events',
    sourceInstanceId: 'routing-source-a',
  },
  target: {
    materialization: caller,
    machineInstallationId: 'installation-current',
  },
  lease: { leaseId: 'wh_lease_AAECAwQFBgcICQoLDA0ODw', revision: 5 },
} as const satisfies PluginWebhookInvocationReferenceV1;

const durableAllEndpointsScope = 'a'.repeat(43);
const durableEndpointScope = 'b'.repeat(43);
const eventDeclarationRelease = {
  release: { pluginId: caller.pluginId, version: '1.0.0' },
  archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
} as const satisfies AutomationEventDeclarationReleaseV1;

/** The keyless plain Account snapshot every fixture set adopts under. */
const PLAIN_ACCOUNT_ENCRYPTION = {
  kind: 'available',
  witness: { mode: 'plain', version: 4, contentKeyFingerprint: null },
} as const satisfies AvailableAutomationAccountEncryptionV1;

function page(
  revision: string,
  definitions: readonly AutomationEventStoredDefinitionProjectionV1[],
  nextCursor: string | null,
  release: AutomationEventDeclarationReleaseV1 = eventDeclarationRelease,
): AutomationEventStoredDefinitionsReadResultV1 {
  return {
    kind: 'page',
    revision,
    eventDeclarationRelease: release,
    definitions: [...definitions],
    nextCursor,
  };
}

function unchanged(
  revision: string,
  release: AutomationEventDeclarationReleaseV1 = eventDeclarationRelease,
): AutomationEventStoredDefinitionsReadResultV1 {
  return { kind: 'unchanged', revision, eventDeclarationRelease: release };
}

describe('createAutomationEventAdoptedDefinitionSetV1', () => {
  it('selects a newly armed checkpointed source while the invalidated catalog is refreshing', async () => {
    const armed = storedDefinition(1);
    const started = Promise.withResolvers<void>();
    const response = Promise.withResolvers<AutomationEventStoredDefinitionsReadResultV1>();
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (input.knownRevision === undefined) return page('7', [], null);
      started.resolve();
      return response.promise;
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: definition }) => projectStoredDefinition(definition),
    });
    const select = () => owner.listPublicProjection({
      accountId: 'account-1',
      input: {
        transport: { kind: 'checkpointedPull' },
        pageSize: 500,
        source: { eventRef: armed.eventRef, sourceInstanceId: 'repository-1', sourceContractVersion: 1 },
      },
    });

    await owner.reconcileCatalog();
    await expect(select()).resolves.toMatchObject({ kind: 'page', revision: '7', definitions: [] });
    owner.invalidate();
    const refresh = owner.reconcileCatalog();
    await started.promise;
    const firstObservation = select();
    // If the read uses the retained snapshot, its exact-source selection
    // completes on the empty catalog before the Home can return the new row.
    const settledBeforeHome = await Promise.race([
      firstObservation.then(() => true),
      new Promise<false>(resolve => setImmediate(() => resolve(false))),
    ]);
    response.resolve(page('8', [armed], null));
    await refresh;

    expect(settledBeforeHome).toBe(false);
    await expect(firstObservation).resolves.toMatchObject({
      kind: 'page', revision: '8', definitions: [{ triggerId: armed.triggerId }],
    });
    await expect(select()).resolves.toMatchObject({
      kind: 'page', revision: '8', definitions: [{ triggerId: armed.triggerId }],
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);

    owner.invalidate();
    readStoredDefinitions.mockRejectedValueOnce(new Error('Home catalog unavailable'));
    await expect(select()).resolves.toEqual({ kind: 'unavailable' });
  });

  it('reads only the observed source across an adopted multi-page catalog', async () => {
    const stored = Array.from({ length: 1001 }, (_, index) => storedDefinition(index + 1));
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ input }) => {
        const start = input.cursor === undefined ? 0 : Number(input.cursor);
        const end = Math.min(start + 500, stored.length);
        return page('7', stored.slice(start, end), end < stored.length ? String(end) : null);
      },
      projectStoredDefinition: async ({ storedDefinition: definition }) => projectStoredDefinition(definition),
    });
    await owner.refresh();
    let reads = 0;
    let disclosedDefinitions = 0;
    const admittedDefinitions: unknown[] = [];
    // Action execution is the plugin-to-host boundary; source selection runs through the real owner.
    const context = {
      signal: new AbortController().signal,
      services: { actions: { async execute(id: string, input: unknown) {
        if (id === 'automation.event.sources.list') {
          reads += 1;
          const result = await owner.listPublicProjection({ accountId: 'account-1',
            input: AutomationEventSourcesListInputV1Schema.parse(input) });
          if (result.kind === 'page') disclosedDefinitions += result.definitions.length;
          return result;
        }
        if (id === 'automation.event.admit') {
          admittedDefinitions.push(input);
          return { results: [{ kind: 'observed', checkpointSafe: true }] };
        }
        return {};
      } } },
    } as unknown as PluginInvocationContext;
    const result = await admitCheckpointedPluginEventObservationV1({
      eventRef: stored[1000]!.eventRef, sourceInstanceId: 'repository-1001', sourceContractVersion: 1,
      occurrenceId: 'observation-1', occurredAt: 1, observationReceivedAt: 1, observedDelta: 1, payload: {},
    }, context);
    expect(result.kind).toBe('checkpointSafe');
    expect(admittedDefinitions).toEqual([expect.objectContaining({ definitions: [expect.objectContaining({
      triggerId: stored[1000]!.triggerId,
    })] })]);
    expect({ reads, disclosedDefinitions }).toEqual({ reads: 1, disclosedDefinitions: 1 });
  });

  it('paginates every matching trigger and binds the cursor to the exact source selection', async () => {
    const stored = [storedDefinition(1), storedDefinition(2), storedDefinition(3)];
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller, transport: { kind: 'checkpointedPull' }, occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => page('7', stored, null),
      projectStoredDefinition: async ({ storedDefinition: definition }) => {
        const projected = projectStoredDefinition(definition);
        return projected === null ? null : { ...projected,
          sourceInstanceId: definition.triggerId === stored[2]!.triggerId ? 'unrelated' : 'shared-source' };
      },
    });
    await owner.refresh();
    const source = { eventRef: stored[0]!.eventRef, sourceInstanceId: 'shared-source', sourceContractVersion: 1 };
    const input = { transport: { kind: 'checkpointedPull' as const }, pageSize: 1, source };
    const first = await owner.listPublicProjection({ accountId: 'account-1', input });
    expect(first).toMatchObject({ kind: 'page', definitions: [{ triggerId: stored[0]!.triggerId }] });
    if (first.kind !== 'page' || first.nextCursor === null) throw new Error('Expected a second matching page');
    await expect(owner.listPublicProjection({ accountId: 'account-1', input: { ...input, cursor: first.nextCursor } }))
      .resolves.toMatchObject({ kind: 'page', definitions: [{ triggerId: stored[1]!.triggerId }], nextCursor: null });
    const changedSourceInput = { ...input, cursor: first.nextCursor,
      source: { ...source, sourceInstanceId: 'unrelated' } };
    await expect(owner.listPublicProjection({ accountId: 'account-1', input: changedSourceInput }))
      .resolves.toEqual({ kind: 'cursorStale', currentRevision: '7' });
    for (const unmatchedSource of [
      { ...source, sourceContractVersion: 2 },
      { ...source, eventRef: { ...source.eventRef, localId: 'other-event' } },
      { ...source, sourceInstanceId: 'missing-source' },
    ]) {
      const unmatchedInput = { ...input, source: unmatchedSource };
      await expect(owner.listPublicProjection({ accountId: 'account-1', input: unmatchedInput }))
        .resolves.toMatchObject({ kind: 'page', definitions: [], nextCursor: null });
    }
    await expect(owner.listPublicProjection({ accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 } }))
      .resolves.toMatchObject({ kind: 'page', definitions: [expect.anything(), expect.anything(), expect.anything()] });
    expect(owner.readPublicProjection({ definitions: [] })).toMatchObject({ kind: 'available', definitions: [] });
    expect(owner.readPublicProjection({ definitions: [stored[1]!] })).toMatchObject({
      kind: 'available', definitions: [{ triggerId: stored[1]!.triggerId }],
    });
  });

  it('serves an exact pair of sourceInstanceIds in one revision-stable query without duplicates and skips payload build when empty', async () => {
    const stored = [storedDefinition(1), storedDefinition(2), storedDefinition(3)];
    const sourceByTrigger = new Map([
      [stored[0]!.triggerId, 'machine-wide'],
      [stored[1]!.triggerId, 'database-exact'],
      [stored[2]!.triggerId, 'other-database'],
    ]);
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller, transport: { kind: 'checkpointedPull' }, occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true, revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => page('7', stored, null),
      projectStoredDefinition: async ({ storedDefinition: definition }) => {
        const projected = projectStoredDefinition(definition);
        return projected === null ? null : {
          ...projected,
          sourceInstanceId: sourceByTrigger.get(definition.triggerId) ?? projected.sourceInstanceId,
        };
      },
    });
    await owner.refresh();

    let listCalls = 0;
    let buildCalls = 0;
    const admitted: unknown[] = [];
    const context = {
      signal: new AbortController().signal,
      services: {
        actions: {
          async execute(id: string, input: unknown) {
            if (id === 'automation.event.sources.list') {
              listCalls += 1;
              return await owner.listPublicProjection({
                accountId: 'account-1',
                input: AutomationEventSourcesListInputV1Schema.parse(input),
              });
            }
            if (id === 'automation.event.admit') {
              admitted.push(input);
              const parsed = input as { definitions: unknown[] };
              return { results: parsed.definitions.map(() => ({ kind: 'observed', checkpointSafe: true })) };
            }
            return {};
          },
        },
      },
    } as unknown as PluginInvocationContext;

    const emptyResult = await admitCheckpointedPluginEventObservationForSourcesV1({
      eventRef: stored[0]!.eventRef,
      sourceInstanceIds: ['unarmed-machine', 'unarmed-database'],
      sourceContractVersion: 1,
      buildObservation: () => {
        buildCalls += 1;
        return { occurrenceId: 'empty', occurredAt: 1, observationReceivedAt: 1, observedDelta: 1, payload: {} };
      },
    }, context);
    expect(emptyResult).toEqual({ kind: 'checkpointSafe' });
    expect({ listCalls, buildCalls, admitted: admitted.length }).toEqual({ listCalls: 1, buildCalls: 0, admitted: 0 });

    const matchedResult = await admitCheckpointedPluginEventObservationForSourcesV1({
      eventRef: stored[0]!.eventRef,
      sourceInstanceIds: ['machine-wide', 'database-exact', 'machine-wide'],
      sourceContractVersion: 1,
      buildObservation: () => {
        buildCalls += 1;
        return { occurrenceId: 'matched', occurredAt: 2, observationReceivedAt: 2, observedDelta: 1, payload: { ok: true } };
      },
    }, context);
    expect(matchedResult.kind).toBe('checkpointSafe');
    expect(matchedResult.admissions?.map(entry => entry.observation.sourceInstanceId)).toEqual([
      'machine-wide',
      'database-exact',
    ]);
    expect({ listCalls, buildCalls }).toEqual({ listCalls: 2, buildCalls: 1 });
    expect(admitted).toEqual([expect.objectContaining({
      definitions: [
        expect.objectContaining({ triggerId: stored[0]!.triggerId }),
        expect.objectContaining({ triggerId: stored[1]!.triggerId }),
      ],
    })]);
  });

  it('forwards only server-classified checkpoint retirements at the exact refreshed revision', async () => {
    const definition = storedDefinition(1);
    const candidate = {
      automationId: definition.automationId,
      triggerId: definition.triggerId,
      triggerRevision: definition.triggerRevision,
      eventRef: definition.eventRef,
      sourceSelectorId: definition.sourceSelectorId,
      sourceContractVersion: definition.sourceContractVersion,
    } as const satisfies AutomationEventCheckpointRetirementCandidateV1;
    let retirementResult: AutomationEventStoredDefinitionsReadResultV1 = {
      kind: 'unchanged',
      revision: '7',
      eventDeclarationRelease,
      checkpointRetirements: [candidate],
    };
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (input.checkpointRetirementCandidates !== undefined) {
        expect(input).toEqual({
          transport: { kind: 'checkpointedPull' },
          pageSize: 500,
          knownRevision: '7',
          checkpointRetirementCandidates: [candidate],
        });
        return retirementResult;
      }
      if (input.knownRevision === '7') return unchanged('7');
      return page('7', [definition], null);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: {
        transport: { kind: 'checkpointedPull' },
        pageSize: 500,
        knownRevision: '7',
        checkpointRetirementCandidates: [candidate],
      },
    })).resolves.toEqual({
      kind: 'unchanged',
      revision: '7',
      checkpointRetirements: [candidate],
    });

    retirementResult = { kind: 'cursorStale', currentRevision: '8' };
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: {
        transport: { kind: 'checkpointedPull' },
        pageSize: 500,
        knownRevision: '7',
        checkpointRetirementCandidates: [candidate],
      },
    })).resolves.toEqual({ kind: 'cursorStale', currentRevision: '8' });
  });

  it('pages only the adopted public projection with a revision- and caller-scoped continuation', async () => {
    const definitions = [storedDefinition(1), storedDefinition(2), storedDefinition(3)];
    let revision = '7';
    const readStoredDefinitions = vi.fn(async (): Promise<AutomationEventStoredDefinitionsReadResultV1> => (
      page(revision, definitions, null)
    ));
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    const listPublicProjection = Reflect.get(owner, 'listPublicProjection');
    expect(listPublicProjection).toBeTypeOf('function');
    if (typeof listPublicProjection !== 'function') return;

    const first = await Reflect.apply(listPublicProjection, owner, [{
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 2 },
    }]);
    expect(first).toMatchObject({
      kind: 'page',
      revision: '7',
      definitions: [
        { automationId: definitions[0]!.automationId },
        { automationId: definitions[1]!.automationId },
      ],
      nextCursor: expect.any(String),
    });
    if (!first || typeof first !== 'object' || !('nextCursor' in first) || typeof first.nextCursor !== 'string') {
      return;
    }

    const second = await Reflect.apply(listPublicProjection, owner, [{
      accountId: 'account-1',
      input: {
        transport: { kind: 'checkpointedPull' },
        pageSize: 2,
        cursor: first.nextCursor,
      },
    }]);
    expect(second).toEqual({
      kind: 'page',
      revision: '7',
      definitions: [expect.objectContaining({ automationId: definitions[2]!.automationId })],
      nextCursor: null,
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);

    revision = '8';
    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '8' });
    await expect(Reflect.apply(listPublicProjection, owner, [{
      accountId: 'account-1',
      input: {
        transport: { kind: 'checkpointedPull' },
        pageSize: 2,
        cursor: first.nextCursor,
      },
    }])).resolves.toEqual({ kind: 'cursorStale', currentRevision: '8' });
  });

  it('rebuilds one current adopted snapshot for concurrent checkpointed-pull source reads after a catalog revision changes', async () => {
    const previousDefinition = storedDefinition(1);
    const currentDefinition = storedDefinition(2);
    let revision = '7';
    let definitions: readonly AutomationEventStoredDefinitionProjectionV1[] = [previousDefinition];
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (input.knownRevision === revision) return unchanged(revision);
      return page(revision, definitions, null);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    revision = '8';
    definitions = [currentDefinition];

    const [first, second] = await Promise.all([
      owner.listPublicProjection({
        accountId: 'account-1',
        input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
      }),
      owner.listPublicProjection({
        accountId: 'account-1',
        input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
      }),
    ]);

    expect(first).toMatchObject({
      kind: 'page',
      revision: '8',
      definitions: [{ automationId: currentDefinition.automationId }],
      nextCursor: null,
    });
    expect(second).toMatchObject({
      kind: 'page',
      revision: '8',
      definitions: [{ automationId: currentDefinition.automationId }],
      nextCursor: null,
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
    expect(readStoredDefinitions).toHaveBeenNthCalledWith(2, expect.objectContaining({
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    }));
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available',
      revision: '8',
      definitions: [{ automationId: currentDefinition.automationId }],
    });
  });

  it.each(['deadline', 'invalidation', 'long deadline'] as const)('shares one failed-catalog retry across five subscribers until %s', async recovery => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const retryAt = recovery === 'long deadline' ? 2_147_486_000 : 2000;
    const readStoredDefinitions = vi.fn(async (_request: { input: AutomationEventSourcesListInputV1 }): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (readStoredDefinitions.mock.calls.length === 1) throw new Error('DB unavailable');
      return page('7', [storedDefinition(1)], null);
    });
    const controller = new AbortController();
    const owner = createAutomationEventAdoptedDefinitionSetV1({ caller, transport: { kind: 'checkpointedPull' },
      occurrenceSignal: controller.signal, isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true, resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions, projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored) });
    const read = (catalogRefresh: NonNullable<AutomationEventSourcesListInputV1['catalogRefresh']> = { kind: 'refresh' }) => owner.listPublicProjection({
      accountId: 'account-1', input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, ...(catalogRefresh ? { catalogRefresh } : {}) },
    });
    const pending: ReturnType<typeof read>[] = [];
    try {
      expect(await Promise.all(Array.from({ length: 5 }, () => read()))).toEqual(Array.from({ length: 5 }, () => ({ kind: 'unavailable' })));
      expect(readStoredDefinitions).toHaveBeenCalledOnce();
      for (let n = 0; n < 5; n += 1) {
        pending.push(read({ kind: 'retry', retryAt: retryAt + n * 100 }));
        await vi.advanceTimersByTimeAsync(0);
      }
      await vi.advanceTimersByTimeAsync(999);
      expect(readStoredDefinitions).toHaveBeenCalledOnce();
      if (recovery === 'invalidation') {
        owner.invalidate();
        for (let n = 0; n < 5; n += 1) pending.push(read({ kind: 'refresh' }));
      } else {
        await vi.advanceTimersByTimeAsync(retryAt - Date.now() - 1);
        expect(readStoredDefinitions).toHaveBeenCalledOnce();
      }
      await vi.advanceTimersByTimeAsync(recovery === 'invalidation' ? 0 : 1);
      const results = await Promise.all(pending);
      expect(results.every(result => result.kind === 'page' && result.revision === '7')).toBe(true);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
      // A late subscriber consumes the settled shared result, even if its
      // own provider selected a later deadline from the original failure.
      await expect(read({ kind: 'retry', retryAt: Date.now() + 500 })).resolves.toMatchObject({ kind: 'page', revision: '7' });
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
      expect(readStoredDefinitions.mock.calls[1]?.[0]).not.toHaveProperty('input.catalogRefresh');
      // A real same-revision membership change reaches every subscriber, even
      // when each prior request has already settled before the next arrives.
      readStoredDefinitions.mockImplementation(async () => page('7', [storedDefinition(2)], null));
      owner.invalidate();
      for (let n = 0; n < 5; n += 1) await expect(read({ kind: 'refresh' })).resolves.toMatchObject({
        kind: 'page', definitions: [{ automationId: storedDefinition(2).automationId }],
      });
      expect(readStoredDefinitions).toHaveBeenCalledTimes(3);
    } finally {
      controller.abort();
      await Promise.all(pending);
      vi.useRealTimers();
    }
  });

  it('composes five real SDK observers with one host retry through repeated failure, reconnect and changed membership', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1000);
    const controller = new AbortController();
    let definitions = [storedDefinition(1)];
    const readStoredDefinitions = vi.fn(async (): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (readStoredDefinitions.mock.calls.length <= 2) throw new Error('DB unavailable');
      return page('7', definitions, null);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({ caller, transport: { kind: 'checkpointedPull' },
      occurrenceSignal: controller.signal, isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true, resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions, projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored) });
    type Invalidation = HostEventEnvelope<'@happier/automation/event-sources-invalidated'>;
    const listeners = new Set<(event: Invalidation) => void>();
    const observed: string[] = [];
    // Actions, authenticated Host Events and stored HTTP are real boundaries;
    // SDK orchestration, paging, adoption and retry ownership remain real.
    const running = Array.from({ length: 5 }, (_, index) => {
      const context = { plugin: { id: caller.pluginId, version: '1.0.0' },
        contribution: { id: `service-${index}`, qualifiedId: `${caller.pluginId}/backgroundServices/service-${index}` },
        surface: 'background', invokedAtMs: 1000, materialization: caller, signal: controller.signal,
        services: { actions: { async execute(id: string, input: unknown, options?: { signal?: AbortSignal }) {
          if (id !== 'automation.event.sources.list') return {};
          const result = await owner.listPublicProjection({ accountId: 'account-1',
            input: AutomationEventSourcesListInputV1Schema.parse(input), signal: options?.signal });
          if (result.kind === 'unavailable') throw new Error('Catalog unavailable');
          return result;
        } }, events: { host: { subscribe(_target: unknown, listener: (event: Invalidation) => void) {
          listeners.add(listener); return { dispose() { listeners.delete(listener); } };
        } } } } } as unknown as BackgroundServiceContext;
      return runCheckpointedPluginEventObserverV1({ context, source: { decode: definition => definition.sourceInstanceId,
        async observe({ source }) { observed.push(source); return { observations: [], complete: true, nextEligibleAt: null }; },
        async save() {}, retryAt: ({ now }) => now + 1000 } });
    });
    const invalidate = () => {
      owner.invalidate();
      for (const listener of listeners) listener({ eventId: '@happier/automation/event-sources-invalidated', scope: { kind: 'account' }, payload: { reason: 'reconnect' } });
    };
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(readStoredDefinitions).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1000);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
      expect(observed).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(999);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
      invalidate();
      await vi.advanceTimersByTimeAsync(0);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(3);
      expect(observed).toEqual(Array.from({ length: 5 }, () => 'repository-1'));
      await vi.advanceTimersByTimeAsync(60_000);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(3);
      definitions = [storedDefinition(2)];
      invalidate();
      await vi.advanceTimersByTimeAsync(0);
      expect(readStoredDefinitions).toHaveBeenCalledTimes(4);
      expect(observed.slice(5)).toEqual(Array.from({ length: 5 }, () => 'repository-2'));
    } finally {
      controller.abort();
      await Promise.all(running);
      vi.useRealTimers();
    }
  });

  it('re-adopts a same-revision snapshot when the Event payload-validator release changes', async () => {
    const definition = storedDefinition(1);
    const releaseA = eventDeclarationRelease;
    const releaseB = {
      release: { pluginId: caller.pluginId, version: '1.0.1' },
      archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
    } as const satisfies AutomationEventDeclarationReleaseV1;
    let fullReads = 0;
    const projectPrivateDefinition = vi.fn(async ({
      storedDefinition: stored,
    }: Readonly<{
      storedDefinition: AutomationEventStoredDefinitionProjectionV1;
      eventDeclarationRelease: AutomationEventDeclarationReleaseV1;
      signal?: AbortSignal;
    }>) => projectStoredDefinition(stored));
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (input.knownRevision === '7') return unchanged('7', releaseB);
      fullReads += 1;
      return page('7', [definition], null, fullReads === 1 ? releaseA : releaseB);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: projectPrivateDefinition,
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    })).resolves.toEqual({
      kind: 'page',
      revision: '7',
      definitions: [expect.objectContaining({ automationId: definition.automationId })],
      nextCursor: null,
    });

    expect(readStoredDefinitions).toHaveBeenCalledTimes(3);
    expect(readStoredDefinitions).toHaveBeenNthCalledWith(2, expect.objectContaining({
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    }));
    expect(readStoredDefinitions).toHaveBeenNthCalledWith(3, expect.objectContaining({
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    }));
    expect(projectPrivateDefinition).toHaveBeenNthCalledWith(1, expect.objectContaining({
      eventDeclarationRelease: releaseA,
    }));
    expect(projectPrivateDefinition).toHaveBeenNthCalledWith(2, expect.objectContaining({
      eventDeclarationRelease: releaseB,
    }));

    // Once release B is adopted, an equal wake confirms the revision without
    // re-reading or re-projecting the stored definition snapshot.
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    })).resolves.toEqual({ kind: 'unchanged', revision: '7' });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(4);
    expect(fullReads).toBe(2);
    expect(projectPrivateDefinition).toHaveBeenCalledTimes(2);
  });

  it('returns only the exact current durable webhook endpoint and private routing source for a host invocation', async () => {
    const endpointA = durableWebhookInvocationReference.endpoint.webhookEndpointId;
    const definitions = [
      durableStoredDefinition({
        index: 1,
        webhookEndpointId: endpointA,
        webhookRoutingSourceInstanceId: 'routing-source-a',
      }),
      durableStoredDefinition({
        index: 2,
        webhookEndpointId: endpointA,
        webhookRoutingSourceInstanceId: 'routing-source-b',
      }),
      durableStoredDefinition({
        index: 3,
        webhookEndpointId: 'wh_ep_AQIDBAUGBwgJCgsMDQ4PEA',
        webhookRoutingSourceInstanceId: 'routing-source-a',
      }),
    ];
    const readStoredDefinitions = vi.fn(async (request: Readonly<{
      input: AutomationEventSourcesListInputV1;
      webhookInvocationReference?: PluginWebhookInvocationReferenceV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (request.webhookInvocationReference) {
        expect(request.webhookInvocationReference).toEqual(durableWebhookInvocationReference);
        return {
          kind: 'unchanged',
          revision: '7',
          eventDeclarationRelease,
          scope: durableEndpointScope,
        };
      }
      if (request.input.knownRevision === '7') {
        return {
          kind: 'unchanged',
          revision: '7',
          eventDeclarationRelease,
          scope: durableAllEndpointsScope,
        };
      }
      return {
        kind: 'page',
        revision: '7',
        eventDeclarationRelease,
        scope: durableAllEndpointsScope,
        definitions,
        nextCursor: null,
      };
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'durablePush' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectDurableStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'durablePush' }, pageSize: 500 },
      webhookInvocationReference: durableWebhookInvocationReference,
    })).resolves.toMatchObject({
      kind: 'page',
      revision: '7',
      definitions: [{ automationId: definitions[0]!.automationId }],
      nextCursor: null,
    });
    expect(readStoredDefinitions).toHaveBeenLastCalledWith(expect.objectContaining({
      caller,
      input: {
        transport: { kind: 'durablePush' },
        pageSize: 500,
        knownRevision: '7',
      },
      webhookInvocationReference: durableWebhookInvocationReference,
    }));
  });

  it('exhausts a 501-definition private scan before atomically publishing one public projection', async () => {
    const definitions = Array.from({ length: 501 }, (_, index) => storedDefinition(index + 1));
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (input.knownRevision === '7') return unchanged('7');
      if (input.cursor === undefined) return page('7', definitions.slice(0, 500), 'next-500');
      if (input.cursor === 'next-500') return page('7', definitions.slice(500), null);
      throw new Error(`unexpected cursor ${input.cursor}`);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    expect(readStoredDefinitions).toHaveBeenNthCalledWith(1, expect.objectContaining({
      caller,
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    }));
    expect(readStoredDefinitions).toHaveBeenNthCalledWith(2, expect.objectContaining({
      caller,
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, cursor: 'next-500' },
    }));

    const publicProjection = owner.readPublicProjection();
    expect(publicProjection).toMatchObject({ kind: 'available', revision: '7' });
    if (publicProjection.kind !== 'available') return;
    expect(publicProjection.definitions).toHaveLength(501);
    const pluginCopy = publicProjection.definitions[500]!;
    pluginCopy.sourceConfig = { repositoryId: 'plugin-mutated' };
    const reReadProjection = owner.readPublicProjection();
    expect(reReadProjection).toMatchObject({ kind: 'available', revision: '7' });
    if (reReadProjection.kind !== 'available') return;
    expect(reReadProjection.definitions[500]).toMatchObject({
      automationId: definitions[500]!.automationId,
      sourceConfig: { repositoryId: 501 },
    });
  });

  it('accepts the server cursor order when Automation IDs sort in the opposite direction', async () => {
    const first = { ...storedDefinition(1), automationId: 'automation-z' };
    const second = { ...storedDefinition(2), automationId: 'automation-a' };
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ input }) => input.cursor === undefined
        ? page('7', [first], 'next')
        : page('7', [second], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available',
      definitions: [
        { triggerId: first.triggerId },
        { triggerId: second.triggerId },
      ],
    });
  });

  it('retains the prior complete observation set until a later live source read adopts a valid replacement', async () => {
    const first = storedDefinition(1);
    const duplicate = storedDefinition(2);
    let phase: 'initial' | 'mixed' | 'verify' = 'initial';
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (phase === 'initial') {
        if (input.cursor === undefined) return page('7', [first], null);
        throw new Error('initial scan must have one page');
      }
      if (phase === 'mixed') {
        if (input.cursor === undefined) return page('8', [duplicate], 'cursor-2');
        if (input.cursor === 'cursor-2') return page('8', [duplicate, first], null);
        throw new Error('unexpected mixed cursor');
      }
      return page('8', [duplicate], null);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    phase = 'mixed';
    await expect(owner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'invalidPage' });
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available',
      revision: '7',
      definitions: [{ automationId: first.automationId }],
    });

    phase = 'verify';
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    })).resolves.toMatchObject({
      kind: 'page',
      revision: '8',
      definitions: [{ automationId: duplicate.automationId }],
    });
  });

  it('rejects a repeating continuation cursor rather than mistaking a missing page for a complete set', async () => {
    const first = storedDefinition(1);
    const second = storedDefinition(2);
    const readStoredDefinitions = vi.fn(async ({ input }: Readonly<{
      input: AutomationEventSourcesListInputV1;
    }>): Promise<AutomationEventStoredDefinitionsReadResultV1> => {
      if (input.cursor === undefined) return page('7', [first], 'cursor-loop');
      if (input.cursor === 'cursor-loop' && readStoredDefinitions.mock.calls.length === 2) {
        return page('7', [second], 'cursor-loop');
      }
      throw new Error('the owner requested a repeated cursor');
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'invalidPage' });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it('rejects a malformed private projection before it can become the adopted E2 authority', async () => {
    const definition = storedDefinition(1);
    const malformed = {
      ...definition,
      storedDefinitionEnvelope: { ...definition.storedDefinitionEnvelope, sourceInstanceId: 'server-readable-leak' },
    };
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => page('7', [malformed], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'invalidPage' });
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it('strips additive Home answer metadata before projecting a private definition', async () => {
    const definition = storedDefinition(1);
    const additiveHomeAnswer = { ...definition, sourceInstanceId: 'server-readable-leak' };
    const project = vi.fn(projectStoredDefinition);
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => page('7', [additiveHomeAnswer], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => project(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    expect(project.mock.calls).toEqual([[definition]]);
    expect(JSON.stringify(owner.readPublicProjection())).not.toContain('server-readable-leak');
  });

  it('treats malformed private transport bytes as unavailable on a revision-confirming source read', async () => {
    const definition = storedDefinition(1);
    const malformedUnchanged = {
      kind: 'unchanged' as const,
      revision: '7',
      storedDefinitionEnvelope: { t: 'plain', v: { sourceInstanceId: 'forbidden' } },
    };
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '7'
        ? malformedUnchanged
        : page('7', [definition], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
    })).resolves.toEqual({ kind: 'unavailable' });
  });

  it('rejects an oversized private page before it can become an adopted snapshot', async () => {
    const oversizedPage = {
      kind: 'page' as const,
      revision: '7',
      eventDeclarationRelease,
      definitions: Array.from({ length: 501 }, (_, index) => storedDefinition(index + 1)),
      nextCursor: null,
    };
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => oversizedPage,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'invalidPage' });
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it('forwards cancellation into the private read and refuses to publish the aborted candidate', async () => {
    const definition = storedDefinition(1);
    const refreshAbort = new AbortController();
    let observedSignal: AbortSignal | undefined;
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ signal }) => {
        observedSignal = signal;
        refreshAbort.abort();
        return page('7', [definition], null);
      },
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh(refreshAbort.signal)).resolves.toEqual({
      kind: 'discarded',
      reason: 'notCurrent',
    });
    expect(observedSignal?.aborted).toBe(true);
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it('cancels a sole revision-confirming checkpointed-pull source read when its caller aborts', async () => {
    const definition = storedDefinition(1);
    const operation = new AbortController();
    let markRevisionReadStarted: (() => void) | undefined;
    const revisionReadStarted = new Promise<void>((resolve) => {
      markRevisionReadStarted = resolve;
    });
    let privateReadAborted = false;
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ input, signal }) => {
        if (input.knownRevision === undefined) return page('7', [definition], null);
        if (input.knownRevision !== '7') throw new Error('unexpected revision check');
        return await new Promise<AutomationEventStoredDefinitionsReadResultV1>((_resolve, reject) => {
          if (!signal) {
            reject(new Error('private source read requires an operation signal'));
            return;
          }
          markRevisionReadStarted?.();
          signal.addEventListener('abort', () => {
            privateReadAborted = true;
            reject(signal.reason);
          }, { once: true });
        });
      },
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    const sourceRead = owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, knownRevision: '7' },
      signal: operation.signal,
    });
    await revisionReadStarted;
    try {
      operation.abort();
      await Promise.resolve();

      expect(privateReadAborted).toBe(true);
      await expect(sourceRead).resolves.toEqual({ kind: 'unavailable' });
    } finally {
      operation.abort();
      await sourceRead;
    }
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available',
      revision: '7',
      definitions: [{ automationId: definition.automationId }],
    });
  });

  it('cancels an in-flight private refresh read when its generation retires', async () => {
    const definition = storedDefinition(1);
    const generation = new AbortController();
    const operation = new AbortController();
    let markReadStarted: (() => void) | undefined;
    const readStarted = new Promise<void>((resolve) => {
      markReadStarted = resolve;
    });
    let privateReadAborted = false;
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: generation.signal,
      isOccurrenceCurrent: () => !generation.signal.aborted,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ signal }) => await new Promise<AutomationEventStoredDefinitionsReadResultV1>(
        (_resolve, reject) => {
          if (!signal) {
            reject(new Error('private refresh read requires an operation signal'));
            return;
          }
          markReadStarted?.();
          signal.addEventListener('abort', () => {
            privateReadAborted = true;
            reject(signal.reason);
          }, { once: true });
        },
      ),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    const refresh = owner.refresh(operation.signal);
    await readStarted;
    try {
      generation.abort();
      await Promise.resolve();

      expect(privateReadAborted).toBe(true);
      await expect(refresh).resolves.toEqual({ kind: 'discarded', reason: 'notCurrent' });
    } finally {
      operation.abort();
      await refresh;
    }
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it('does not let a delayed older complete refresh regress a newer adopted revision beyond Number precision', async () => {
    const olderDefinition = storedDefinition(1);
    const newerDefinition = storedDefinition(2);
    const olderRevision = '9007199254740992';
    const newerRevision = '9007199254740993';
    let releaseOlderRead: ((value: AutomationEventStoredDefinitionsReadResultV1) => void) | undefined;
    const olderRead = new Promise<AutomationEventStoredDefinitionsReadResultV1>((resolve) => {
      releaseOlderRead = resolve;
    });
    let markOlderReadStarted: (() => void) | undefined;
    const olderReadStarted = new Promise<void>((resolve) => {
      markOlderReadStarted = resolve;
    });
    let reads = 0;
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => {
        reads += 1;
        if (reads === 1) {
          markOlderReadStarted?.();
          return await olderRead;
        }
        if (reads === 2) return page(newerRevision, [newerDefinition], null);
        throw new Error(`unexpected read ${reads}`);
      },
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    const olderRefresh = owner.refresh();
    await olderReadStarted;
    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: newerRevision });
    releaseOlderRead?.(page(olderRevision, [olderDefinition], null));

    await expect(olderRefresh).resolves.toEqual({ kind: 'discarded', reason: 'cursorStale' });
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available',
      revision: newerRevision,
      definitions: [{ automationId: newerDefinition.automationId }],
    });
  });

  it('allows a delayed complete refresh at the already adopted revision', async () => {
    const definition = storedDefinition(1);
    let releaseFirstRead: ((value: AutomationEventStoredDefinitionsReadResultV1) => void) | undefined;
    const firstRead = new Promise<AutomationEventStoredDefinitionsReadResultV1>((resolve) => {
      releaseFirstRead = resolve;
    });
    let markFirstReadStarted: (() => void) | undefined;
    const firstReadStarted = new Promise<void>((resolve) => {
      markFirstReadStarted = resolve;
    });
    let reads = 0;
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => {
        reads += 1;
        if (reads === 1) {
          markFirstReadStarted?.();
          return await firstRead;
        }
        if (reads === 2) return page('8', [definition], null);
        throw new Error(`unexpected read ${reads}`);
      },
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    const firstRefresh = owner.refresh();
    await firstReadStarted;
    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '8' });
    releaseFirstRead?.(page('8', [definition], null));

    await expect(firstRefresh).resolves.toEqual({ kind: 'adopted', revision: '8' });
    expect(owner.readPublicProjection()).toMatchObject({
      kind: 'available',
      revision: '8',
      definitions: [{ automationId: definition.automationId }],
    });
  });

  it('does not publish a candidate when current caller, Account content, or generation retires during the scan', async () => {
    const definition = storedDefinition(1);
    const generation = new AbortController();
    let callerCurrent = true;
    let accountCurrent = true;
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: generation.signal,
      isOccurrenceCurrent: () => !generation.signal.aborted,
      revalidateCallerMaterialization: async () => callerCurrent,
      resolveAccountEncryption: async () => (accountCurrent ? PLAIN_ACCOUNT_ENCRYPTION : null),
      readStoredDefinitions: async () => {
        callerCurrent = false;
        return page('7', [definition], null);
      },
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'notCurrent' });
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });

    callerCurrent = true;
    accountCurrent = true;
    const accountRetiringOwner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: generation.signal,
      isOccurrenceCurrent: () => !generation.signal.aborted,
      revalidateCallerMaterialization: async () => callerCurrent,
      resolveAccountEncryption: async () => (accountCurrent ? PLAIN_ACCOUNT_ENCRYPTION : null),
      readStoredDefinitions: async () => {
        accountCurrent = false;
        return page('7', [definition], null);
      },
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });
    await expect(accountRetiringOwner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'notCurrent' });
    generation.abort();
    await expect(accountRetiringOwner.refresh()).resolves.toEqual({ kind: 'discarded', reason: 'notCurrent' });
  });

  it('keeps adoption generation-local: a moved materialization serves only its own adopted catalog', async () => {
    const first = storedDefinition(1);
    let originalCallerCurrent = true;
    const original = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => originalCallerCurrent,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async ({ input }) => input.knownRevision === '7'
        ? unchanged('7')
        : page('7', [first], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });
    await expect(original.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });

    const movedCaller = {
      ...caller,
      machineId: 'machine-moved',
      materializationId: 'materialization-moved',
    } as const satisfies PluginMachineMaterializationRefV1;
    const replacement = createAutomationEventAdoptedDefinitionSetV1({
      caller: movedCaller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => page('9', [], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });
    expect(replacement.readPublicProjection()).toEqual({ kind: 'initializing' });

    originalCallerCurrent = false;
    await expect(original.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    })).resolves.toEqual({ kind: 'unavailable' });
    // The replacement is current for its own materialization, so it adopts its
    // own caller-scoped catalog on first use. What it must never do is inherit
    // the predecessor's snapshot: the revision and definitions are its own.
    await expect(replacement.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500 },
    })).resolves.toEqual({ kind: 'page', revision: '9', definitions: [], nextCursor: null });
  });

  it('does not retain a public projection after the generation is retired for reload', async () => {
    const definition = storedDefinition(1);
    const generation = new AbortController();
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: generation.signal,
      isOccurrenceCurrent: () => !generation.signal.aborted,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: async () => page('7', [definition], null),
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.refresh()).resolves.toEqual({ kind: 'adopted', revision: '7' });
    generation.abort();
    expect(owner.readPublicProjection()).toEqual({ kind: 'initializing' });
  });

  it('latches HTTP 409 stored-definition conflicts until invalidate() while preserving transient retries', async () => {
    const conflictError = Object.assign(new Error('caller_materialization_not_current'), {
      status: 409,
      code: 'caller_materialization_not_current',
    });
    let mode: 'conflict' | 'recovered' | 'conflictAgain' = 'conflict';
    const readStoredDefinitions = vi.fn(async () => {
      if (mode === 'conflict') throw conflictError;
      if (mode === 'conflictAgain') {
        throw Object.assign(new Error('Request failed with status code 409'), {
          response: { status: 409, data: { error: 'event_contribution_not_current' } },
        });
      }
      return page('11', [storedDefinition(1)], null);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'refresh' } },
    })).resolves.toEqual({
      kind: 'unavailable',
      retryable: false,
      conflictCode: 'caller_materialization_not_current',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);

    // Subsequent retry, refresh, and reconcileCatalog calls produce 0 additional reads while latched.
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'retry', retryAt: Date.now() + 1_000 } },
    })).resolves.toEqual({
      kind: 'unavailable',
      retryable: false,
      conflictCode: 'caller_materialization_not_current',
    });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'refresh' } },
    })).resolves.toEqual({
      kind: 'unavailable',
      retryable: false,
      conflictCode: 'caller_materialization_not_current',
    });
    await expect(owner.reconcileCatalog()).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'caller_materialization_not_current',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);

    // invalidate() clears the conflict latch and allows exactly 1 fresh read (which latches again if 409).
    mode = 'conflictAgain';
    owner.invalidate();
    await expect(owner.reconcileCatalog()).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'event_contribution_not_current',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);
    await expect(owner.reconcileCatalog()).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'event_contribution_not_current',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);

    // invalidate() followed by a 200 recovers cleanly.
    mode = 'recovered';
    owner.invalidate();
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'refresh' } },
    })).resolves.toMatchObject({ kind: 'page', revision: '11' });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(3);

    // Non-409 transient failures preserve existing retry behavior.
    const transientRead = vi.fn(async () => {
      throw Object.assign(new Error('Service Unavailable'), { response: { status: 503 } });
    });
    const transientOwner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions: transientRead,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });
    await expect(transientOwner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'refresh' } },
    })).resolves.toEqual({ kind: 'unavailable' });
    expect(transientRead).toHaveBeenCalledTimes(1);
    await expect(transientOwner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'retry', retryAt: Date.now() } },
    })).resolves.toEqual({ kind: 'unavailable' });
    expect(transientRead).toHaveBeenCalledTimes(2);
  });

  it('does not retain a stale 409 latch when invalidate() arrives during an in-flight 409 followed by a transient 503', async () => {
    let releaseFirstRead!: () => void;
    let calls = 0;
    const readStoredDefinitions = vi.fn(async () => {
      calls += 1;
      if (calls === 1) {
        await new Promise<void>(resolve => { releaseFirstRead = resolve; });
        throw Object.assign(new Error('Request failed with status code 409'), {
          code: 'ERR_BAD_REQUEST',
          response: { status: 409, data: { error: 'caller_materialization_not_current' } },
        });
      }
      throw Object.assign(new Error('Service Unavailable'), { response: { status: 503 } });
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    const first = owner.reconcileCatalog();
    await vi.waitFor(() => expect(readStoredDefinitions).toHaveBeenCalledTimes(1));
    owner.invalidate();
    releaseFirstRead();
    await expect(first).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'caller_materialization_not_current',
    });

    // Follow-up read hits transient 503: must NOT be stuck on the old 409 conflict latch.
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'refresh' } },
    })).resolves.toEqual({ kind: 'unavailable' });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);

    // Retry after 503 still runs (not parked by stale 409).
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'retry', retryAt: Date.now() } },
    })).resolves.toEqual({ kind: 'unavailable' });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(3);
  });

  it('preserves caller-scoped 409 conflicts across generic catalog invalidations while recovering on full invalidation', async () => {
    let mode: 'callerConflict' | 'accountConflict' | 'recovered' = 'callerConflict';
    const readStoredDefinitions = vi.fn(async () => {
      if (mode === 'callerConflict') {
        throw Object.assign(new Error('Request failed with status code 409'), {
          response: { status: 409, data: { error: 'caller_materialization_not_current' } },
        });
      }
      if (mode === 'accountConflict') {
        throw Object.assign(new Error('Request failed with status code 409'), {
          response: { status: 409, data: { error: 'account_content_unavailable' } },
        });
      }
      return page('15', [storedDefinition(1)], null);
    });
    const owner = createAutomationEventAdoptedDefinitionSetV1({
      caller,
      transport: { kind: 'checkpointedPull' },
      occurrenceSignal: new AbortController().signal,
      isOccurrenceCurrent: () => true,
      revalidateCallerMaterialization: async () => true,
      resolveAccountEncryption: async () => PLAIN_ACCOUNT_ENCRYPTION,
      readStoredDefinitions,
      projectStoredDefinition: async ({ storedDefinition: stored }) => projectStoredDefinition(stored),
    });

    // First read hits 409 caller_materialization_not_current.
    await expect(owner.reconcileCatalog()).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'caller_materialization_not_current',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);

    // Generic catalog invalidation (preserveCallerConflict: true) must NOT re-fire 409.
    owner.invalidate({ preserveCallerConflict: true });
    await expect(owner.reconcileCatalog()).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'caller_materialization_not_current',
    });
    await expect(owner.listPublicProjection({
      accountId: 'account-1',
      input: { transport: { kind: 'checkpointedPull' }, pageSize: 500, catalogRefresh: { kind: 'refresh' } },
    })).resolves.toEqual({
      kind: 'unavailable',
      retryable: false,
      conflictCode: 'caller_materialization_not_current',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(1);

    // Full invalidation (reconnect / plugin-scoped availability change) clears the latch.
    mode = 'accountConflict';
    owner.invalidate();
    await expect(owner.reconcileCatalog()).resolves.toEqual({
      kind: 'discarded',
      reason: 'conflict',
      conflictCode: 'account_content_unavailable',
    });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(2);

    // Non-caller 409 (account_content_unavailable) IS cleared by preserveCallerConflict: true and recovers.
    mode = 'recovered';
    owner.invalidate({ preserveCallerConflict: true });
    await expect(owner.reconcileCatalog()).resolves.toEqual({ kind: 'adopted', revision: '15' });
    expect(readStoredDefinitions).toHaveBeenCalledTimes(3);
  });
});
