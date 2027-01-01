import { admitAccountWritePolicy, resolveAccountContentSecretKey } from '../../crypto/accountScopedCipher.js';
import { DATABASE_FINDING_EVENT_REF, DATABASE_FINDING_SOURCE_CONTRACT_VERSION, databaseFindingEventSourceInstanceId } from '../../automations/serviceDatabaseFindingEvidenceV1.js';
import { deriveAccountContentRootV2 } from '../../crypto/keyDerivation.js';
import { openAccountRecoveryHistoryV1, sealAccountRecoveryHistoryV1 } from '../../auth/recoveryHistoryV1.js';
import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createAccountWorkflowTriggerActions, type WorkflowTriggerAccountHostParams } from './workflowTriggerAccountHost.js';
import type { AdmittedAutomationAccountEncryptionV1 } from '../../automations/automationAccountCurrentnessV1.js';
import type { AutomationDefinitionCreateRequest, AutomationDefinitionDetail, AutomationDefinitionReconcileRequest } from '../../automations/automationApiV3.js';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '../../crypto/accountScopedCipher.js';
import { WorkflowDefinitionV1Schema } from '../../workflows/workflowV1.js';

const definition = WorkflowDefinitionV1Schema.parse({
  version: 1,
  defaults: {},
  blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me', input: { message: { kind: 'literal', value: 'Hello' } } }],
});

const e2eeEncryption: AdmittedAutomationAccountEncryptionV1 = {
  kind: 'available',
  witness: { mode: 'e2ee', version: 1, contentKeyFingerprint: 'current' },
  writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), material: createAccountScopedCryptoMaterialSnapshotV1({
    accountEncryptionMode: 'e2ee',
    material: { type: 'legacy', secret: new Uint8Array(32).fill(7) },
  }),
};

function createPluginEventTrigger(overrides?: Partial<{ enabled: boolean; sourceInstanceId: string; sourceConfig: Record<string, unknown> }>) {
  return {
    kind: 'pluginEvent' as const,
    enabled: overrides?.enabled ?? true,
    eventRef: { pluginId: 'happier.scm.forge.github', localId: 'automation/repository-pushed-v1' },
    sourceContractVersion: 1,
    sourceInstanceId: overrides?.sourceInstanceId ?? 'src-1',
    sourceConfig: overrides?.sourceConfig ?? { url: 'https://example.test/a' },
    displayLabel: 'Repository',
    observationTransport: {
      kind: 'checkpointedPull' as const,
      watcherMaterializationRef: { machineId: 'machine-one', pluginId: 'happier.scm.forge.github', materializationId: 'services' },
    },
    filter: null,
    maximumObservationAgeMs: null,
  };
}

function createInMemoryHost(initialRows: AutomationDefinitionDetail[] = []) {
  const rows = new Map<string, AutomationDefinitionDetail>(initialRows.map(row => [row.id, row]));
  let nextId = 0;
  let now = 1_700_000_000_000;

  const toSummary = (row: AutomationDefinitionDetail) => ({
    id: row.id,
    name: row.name,
    description: row.description,
    enabled: row.enabled,
    templateVersion: row.templateVersion,
    workflowDefinitionId: row.workflowDefinitionId,
    scopeSessionId: row.scopeSessionId,
    executionRecipe: row.executionRecipe,
    triggers: row.triggers.map(trigger => ({
      id: trigger.id,
      revision: trigger.revision,
      kind: trigger.kind,
      enabled: trigger.enabled,
      ...(trigger.kind === 'pluginEvent' ? { eventRef: trigger.eventRef, sourceContractVersion: trigger.sourceContractVersion } : {}),
    })),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  });

  const buildDetail = (id: string, templateVersion: number, input: Pick<AutomationDefinitionCreateRequest, 'name' | 'description' | 'enabled' | 'workflowDefinitionId' | 'scopeSessionId' | 'executionRecipe' | 'assignments'>, triggers: AutomationDefinitionDetail['triggers']): AutomationDefinitionDetail => ({
    id,
    name: input.name,
    description: input.description ?? null,
    enabled: input.enabled,
    templateVersion,
    workflowDefinitionId: input.workflowDefinitionId ?? null,
    scopeSessionId: input.scopeSessionId ?? null,
    executionRecipe: input.executionRecipe ?? null,
    assignments: (input.assignments ?? []).map(a => ({
      machineId: a.machineId,
      enabled: a.enabled ?? true,
      priority: a.priority ?? 0,
      updatedAt: now,
    })),
    triggers,
    createdAt: now,
    updatedAt: now,
  });

  const convertTrigger = (item: AutomationDefinitionCreateRequest['triggers'][number], revision = 0): AutomationDefinitionDetail['triggers'][number] => {
    const t = item.trigger;
    if (t.kind === 'pluginEvent') {
      return {
        id: item.triggerId,
        revision,
        kind: 'pluginEvent',
        enabled: t.enabled,
        eventRef: t.eventRef,
        sourceContractVersion: t.sourceContractVersion,
        sourceSelectorId: 'sourceSelectorId' in t ? t.sourceSelectorId : '',
        observation: t.observationTransport.kind === 'durablePush'
          ? { kind: 'durablePush' }
          : { kind: 'checkpointedPull', watcher: t.observationTransport.watcherMaterializationRef },
        triggerDefinitionEnvelope: 'triggerDefinitionEnvelope' in t ? JSON.stringify(t.triggerDefinitionEnvelope) : '{}',
      } as AutomationDefinitionDetail['triggers'][number];
    }
    return {
      id: item.triggerId,
      revision,
      kind: t.kind,
      enabled: t.enabled,
      ...(t.kind === 'schedule' ? { schedule: t.schedule } : {}),
    } as AutomationDefinitionDetail['triggers'][number];
  };

  const resolveEncryption = vi.fn(async () => e2eeEncryption);
  const resolveReadEncryption = vi.fn(async () => e2eeEncryption);
  const resolveWorkflow = vi.fn(async (_ref: string) => ({ definition, owner: { kind: 'account' as const, accountId: 'author' } }));
  const resolveWorkflows = vi.fn<NonNullable<WorkflowTriggerAccountHostParams['resolveWorkflows']>>(async refs => new Map(
    refs.map(ref => [ref, { status: 'fulfilled' as const, value: { definition, owner: { kind: 'account' as const, accountId: 'author' } } }] as const),
  ));
  const randomBytes = vi.fn((length: number) => new Uint8Array(length).fill(3));
  const list = vi.fn(async () => ({ automations: [...rows.values()].map(toSummary) as never, nextCursor: null }));
  const listDetails = vi.fn(async (input: Readonly<Record<string, unknown>>) => {
    const ids = Array.isArray(input.automationIds) ? new Set(input.automationIds as string[]) : null;
    const matched = [...rows.values()].filter(row => !ids || ids.has(row.id));
    return { automations: matched, nextCursor: null };
  });
  const get = vi.fn(async (automationId: string) => rows.get(automationId) ?? null);
  const create = vi.fn(async (input: AutomationDefinitionCreateRequest) => {
    now += 10;
    const row = buildDetail(input.automationId, input.executionRecipe?.templateVersion ?? 1, input, input.triggers.map(item => convertTrigger(item, 0)));
    rows.set(row.id, row);
    return row;
  });
  const reconcile = vi.fn(async (automationId: string, input: AutomationDefinitionReconcileRequest) => {
    now += 10;
    const prev = rows.get(automationId)!;
    const nextTriggers = input.triggers.map(item => {
      if (item.kind === 'new') return convertTrigger(item, 0);
      const existing = prev.triggers.find(t => t.id === item.triggerId)!;
      if (item.trigger) return convertTrigger({ triggerId: item.triggerId, trigger: { ...item.trigger, enabled: item.enabled ?? existing.enabled } }, existing.revision + 1);
      return {
        ...existing,
        enabled: item.enabled ?? existing.enabled,
        revision: item.enabled !== undefined && item.enabled !== existing.enabled ? existing.revision + 1 : existing.revision,
        ...(item.triggerDefinitionEnvelope && { triggerDefinitionEnvelope: JSON.stringify(item.triggerDefinitionEnvelope) }),
      };
    });
    const row = buildDetail(automationId, prev.templateVersion + 1, {
      name: input.name,
      description: input.description,
      enabled: input.enabled,
      workflowDefinitionId: input.workflowDefinitionId ?? prev.workflowDefinitionId,
      scopeSessionId: prev.scopeSessionId,
      executionRecipe: input.executionRecipe ?? prev.executionRecipe,
      assignments: input.assignments,
    }, nextTriggers);
    rows.set(row.id, row);
    return row;
  });
  const del = vi.fn(async (automationId: string) => { rows.delete(automationId); return { ok: true as const }; });

  const params: WorkflowTriggerAccountHostParams = {
    resolveEncryption,
    randomBytes,
    newId: () => crypto.randomUUID(),
    resolveWorkflow,
    resolveWorkflowTeamIds: async () => [],
    resolveSession: async () => ({ project: { machineId: 'machine-one', directory: '/workspace' }, nativeGoalOwner: null }),
    automations: { list, listDetails, get, create, reconcile, delete: del },
  };

  return {
    actions: createAccountWorkflowTriggerActions(params),
    createActionsWithOverrides: (overrides: Partial<WorkflowTriggerAccountHostParams>) =>
      createAccountWorkflowTriggerActions({ ...params, ...overrides }),
    spies: { resolveEncryption, resolveReadEncryption, resolveWorkflow, resolveWorkflows, randomBytes, list, listDetails, get, create, reconcile },
    rows,
  };
}

describe('workflowTriggerAccountHost perf contracts (W2-06)', () => {
  it('discloses retained Workflow and Event definitions after Account rotation and checks their source configuration when authoring', async () => {
    const { actions, createActionsWithOverrides, spies } = createInMemoryHost();
    const trigger = createPluginEventTrigger();
    const input = {
      target: { kind: 'inline' as const, definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger,
    };
    const saved = await actions.add(input);
    const secret = new Uint8Array(32).fill(7);
    const recoverySecret = new Uint8Array(32).fill(8);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const scope = { homeId: 'home', accountId: 'account', locator: new Uint8Array(32).fill(9) };
    const capsule = sealAccountRecoveryHistoryV1({
      scope, recoverySecret, legacyContentKey: resolveAccountContentSecretKey({ type: 'legacy', secret }),
      legacySecretboxKey: secret, predecessorContentRoots: [deriveAccountContentRootV2(secret)],
      randomBytes: length => new Uint8Array(length).fill(4),
    });
    const readPredecessorHistory = vi.fn(async () => openAccountRecoveryHistoryV1({ scope, capsule, contentRoot }));
    const resolveEncryption = async () => ({
      kind: 'available' as const,
      witness: { mode: 'e2ee' as const, version: 2, contentKeyFingerprint: 'rotated' },
      rotatedContentKeyFingerprint: 'first-rotated-root',
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      material: createAccountScopedCryptoMaterialSnapshotV1({
        accountEncryptionMode: 'e2ee', material: { type: 'contentRoot', contentRoot },
      }),
      readPredecessorHistory,
    });
    const rotated = createActionsWithOverrides({ resolveEncryption, resolveReadEncryption: resolveEncryption });

    const listed = await rotated.list({ automationId: saved.set.automationId, triggerId: saved.triggerId! });
    expect(listed.sets).toEqual([expect.objectContaining({ automationId: saved.set.automationId, health: 'available' })]);
    expect(listed.triggerDefinition).toMatchObject({ triggerId: saved.triggerId,
      definition: { sourceConfig: trigger.sourceConfig } });
    expect(readPredecessorHistory).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    await expect(rotated.add({ ...input, trigger: { ...trigger, sourceConfig: { url: 'https://conflict.test' } } }))
      .rejects.toMatchObject({ code: 'invalid_input', details: { issues: [expect.objectContaining({ path: '/trigger/sourceConfig' })] } });
    expect(spies.create).not.toHaveBeenCalled();
    expect(readPredecessorHistory).toHaveBeenCalledTimes(1);

    const retiredBeforeDisclosure = createActionsWithOverrides({
      resolveReadEncryption: resolveEncryption,
      resolveEncryption: async () => ({ ...await resolveEncryption(), rotatedContentKeyFingerprint: 'next-rotated-root' }),
    });
    await expect(retiredBeforeDisclosure.list({ automationId: saved.set.automationId, triggerId: saved.triggerId! }))
      .rejects.toMatchObject({ code: 'content_unavailable' });
  });

  it('memoizes resolveEncryption to 1 call and skips Account-wide source census on simple enabled toggles', async () => {
    const { actions, spies } = createInMemoryHost();
    // Seed 3 pluginEvent automations
    const first = await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger({ sourceInstanceId: 'src-1', sourceConfig: { url: 'https://a.test' } }),
    });
    await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger({ sourceInstanceId: 'src-2', sourceConfig: { url: 'https://b.test' } }),
    });

    vi.clearAllMocks();

    // Toggle enabled on the first automation (no trigger event source changed)
    const updated = await actions.update({
      automationId: first.set.automationId,
      expectedRevision: first.set.revision,
      triggerId: first.triggerId,
      patch: { enabled: false },
    });

    expect(updated.set.triggers[0]?.enabled).toBe(false);
    expect(spies.resolveEncryption).toHaveBeenCalledTimes(1);
    expect(spies.list).toHaveBeenCalledTimes(0);
    expect(spies.listDetails).toHaveBeenCalledTimes(0);
    // Zero N+1 sibling gets (every get is only for the target automation)
    expect(spies.get.mock.calls.every(([id]) => id === first.set.automationId)).toBe(true);
  });

  it('seals workflow context once on add without encrypt-decrypt-reencrypt and uses 1 resolveEncryption', async () => {
    const { actions, spies } = createInMemoryHost();

    await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger(),
    });

    expect(spies.resolveEncryption).toHaveBeenCalledTimes(1);
    // 1 encryption nonce for the workflow context + 1 for the private pluginEvent trigger (no second re-encrypt for private display)
    expect(spies.randomBytes).toHaveBeenCalledTimes(2);
  });

  it('rejects conflicting pluginEvent sourceConfig using batched listDetails instead of serial automations.get', async () => {
    const { actions, spies } = createInMemoryHost();
    await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger({ sourceInstanceId: 'src-shared', sourceConfig: { url: 'https://one.test' } }),
    });
    await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger({ sourceInstanceId: 'src-other', sourceConfig: { url: 'https://two.test' } }),
    });

    vi.clearAllMocks();

    await expect(actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger({ sourceInstanceId: 'src-shared', sourceConfig: { url: 'https://conflict.test' } }),
    })).rejects.toMatchObject({
      code: 'invalid_input',
      details: { issues: [expect.objectContaining({ path: '/trigger/sourceConfig' })] },
    });

    expect(spies.resolveEncryption).toHaveBeenCalledTimes(1);
    expect(spies.get).toHaveBeenCalledTimes(0);
    expect(spies.listDetails).toHaveBeenCalledTimes(1);
  });

  it('W7-03: read callbacks invoke resolveReadEncryption (0 resolveEncryption calls) while write callbacks still invoke resolveEncryption', async () => {
    const { createActionsWithOverrides, spies } = createInMemoryHost();
    const actions = createActionsWithOverrides({ resolveReadEncryption: spies.resolveReadEncryption });

    const created = await actions.add({
      lifetimeSession: { sessionId: 'session-w703' },
      target: { kind: 'inline', definition },
      trigger: {
        kind: 'schedule',
        enabled: true,
        schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null },
      },
    });
    expect(spies.resolveEncryption).toHaveBeenCalledTimes(1);
    expect(spies.resolveReadEncryption).toHaveBeenCalledTimes(0);

    vi.clearAllMocks();

    const listed = await actions.sessionList({ sessionId: 'session-w703' });
    expect(listed.sets).toHaveLength(1);
    expect(listed.sets[0]?.health).toBe('available');
    expect(spies.resolveReadEncryption.mock.calls.length).toBeGreaterThan(0);
    expect(spies.resolveEncryption).toHaveBeenCalledTimes(0);

    vi.clearAllMocks();

    const updated = await actions.update({
      automationId: created.set.automationId,
      expectedRevision: created.set.revision,
      triggerId: created.triggerId,
      patch: { enabled: false },
    });
    expect(updated.set.triggers[0]?.enabled).toBe(false);
    expect(spies.resolveEncryption).toHaveBeenCalledTimes(1);
    expect(spies.resolveReadEncryption).toHaveBeenCalledTimes(0);
  });

  it('W7-05: list() batch-reads unique saved workflow refs once via resolveWorkflows and deduplicates fallback resolveWorkflow', async () => {
    const { createActionsWithOverrides, spies } = createInMemoryHost();
    const batchedActions = createActionsWithOverrides({
      resolveWorkflows: spies.resolveWorkflows,
    });

    const scheduleTrigger = {
      kind: 'schedule' as const,
      enabled: true,
      schedule: { kind: 'interval' as const, everyMs: 60_000, scheduleExpr: null, timezone: null },
    };
    const wf1 = '00000000-0000-4000-8000-000000000001';
    const wf2 = '00000000-0000-4000-8000-000000000002';
    const wf3 = '00000000-0000-4000-8000-000000000003';

    for (const [ref, everyMs] of [
      [wf1, 60_000],
      [wf2, 120_000],
      [wf3, 180_000],
    ] as const) {
      await batchedActions.add({
        target: { kind: 'workflow', ref },
        project: { machineId: 'machine-one', directory: '/workspace-a' },
        trigger: { ...scheduleTrigger, schedule: { ...scheduleTrigger.schedule, everyMs } },
      });
    }
    await batchedActions.add({
      lifetimeSession: { sessionId: 'session-w705' },
      target: { kind: 'workflow', ref: wf1 },
      trigger: { ...scheduleTrigger, schedule: { ...scheduleTrigger.schedule, everyMs: 240_000 } },
    });

    vi.clearAllMocks();

    const listed = await batchedActions.list({ scope: 'account_all' });
    expect(listed.sets).toHaveLength(4);
    expect(listed.sets.every(set => set.health === 'available')).toBe(true);
    expect(spies.resolveWorkflows).toHaveBeenCalledTimes(1);
    expect([...(spies.resolveWorkflows.mock.calls[0]?.[0] ?? [])].sort()).toEqual([wf1, wf2, wf3]);
    expect(spies.resolveWorkflow).toHaveBeenCalledTimes(0);

    // Without resolveWorkflows, list() still deduplicates repeated saved workflow refs across rows.
    const unbatchedActions = createActionsWithOverrides({});
    vi.clearAllMocks();

    const listedFallback = await unbatchedActions.list({ scope: 'account_all' });
    expect(listedFallback.sets).toHaveLength(4);
    expect(listedFallback.sets.every(set => set.health === 'available')).toBe(true);
    expect(spies.resolveWorkflow).toHaveBeenCalledTimes(3);
  });

  it('adds a second trigger to a saved Workflow with one Automation detail read', async () => {
    const { actions, spies } = createInMemoryHost();
    const target = { kind: 'workflow' as const, ref: '00000000-0000-4000-8000-000000000023' };
    const project = { machineId: 'machine-one', directory: '/workspace' };
    const trigger = {
      kind: 'schedule' as const,
      enabled: true,
      schedule: { kind: 'interval' as const, everyMs: 60_000, scheduleExpr: null, timezone: null },
    };
    const first = await actions.add({ target, project, trigger });
    vi.clearAllMocks();

    const added = await actions.add({ target, project,
      trigger: { ...trigger, schedule: { ...trigger.schedule, everyMs: 120_000 } } });

    expect(added.set.automationId).toBe(first.set.automationId);
    expect(added.set.triggers).toHaveLength(2);
    expect(spies.listDetails).toHaveBeenCalledTimes(1);
    expect(spies.list).not.toHaveBeenCalled();
    expect(spies.get).not.toHaveBeenCalled();
  });

  it('starts the Session PR-link read with trigger details and batches only in-scope Workflow sources', async () => {
    const { actions, createActionsWithOverrides, spies } = createInMemoryHost();
    const sessionId = 'session-trigger-panel';
    const refs = ['00000000-0000-4000-8000-000000000024', '00000000-0000-4000-8000-000000000025'];
    const addTrigger = (ref: string, scopedSessionId: string) => actions.add({
      lifetimeSession: { sessionId: scopedSessionId }, target: { kind: 'workflow', ref },
      trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } },
    });
    const first = await addTrigger(refs[0]!, sessionId);
    const second = await addTrigger(refs[1]!, sessionId);
    await addTrigger('00000000-0000-4000-8000-000000000026', 'different-session');

    const readingDetails = Promise.withResolvers<void>();
    const releaseDetails = Promise.withResolvers<void>();
    const listDetails = spies.listDetails.getMockImplementation()!;
    spies.listDetails.mockImplementation(async query => {
      readingDetails.resolve();
      await releaseDetails.promise;
      return listDetails(query);
    });
    const listLinks = vi.fn(async () => []);
    vi.clearAllMocks();
    const result = createActionsWithOverrides({ resolveWorkflows: spies.resolveWorkflows,
      pullRequests: { listLinks, attach: async () => {}, removeTrigger: async () => {} },
    }).sessionList({ sessionId });

    await readingDetails.promise;
    const linkReadsBeforeDetails = listLinks.mock.calls.length;
    releaseDetails.resolve();
    await expect(result).resolves.toMatchObject({
      sessionId, pullRequestLinks: [], sets: [first, second].map(({ set }) => ({ automationId: set.automationId, health: 'available' })),
    });
    expect(linkReadsBeforeDetails).toBe(1);
    expect(spies.resolveWorkflows).toHaveBeenCalledExactlyOnceWith(refs);
    expect(spies.resolveWorkflow).not.toHaveBeenCalled();
  });

  it('finds orphaned saved triggers with one batch Workflow read and no individual reads', async () => {
    const { actions, createActionsWithOverrides, spies } = createInMemoryHost();
    const surviving = '00000000-0000-4000-8000-000000000021';
    const missing = '00000000-0000-4000-8000-000000000022';
    const trigger = {
      kind: 'schedule' as const,
      enabled: true,
      schedule: { kind: 'interval' as const, everyMs: 60_000, scheduleExpr: null, timezone: null },
    };
    const addTrigger = (ref: string) => actions.add({ target: { kind: 'workflow', ref },
      project: { machineId: 'machine-one', directory: '/workspace' }, trigger });
    await addTrigger(surviving);
    const orphanedTrigger = await addTrigger(missing);
    const sourceGone = Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' });
    spies.resolveWorkflow.mockImplementation(async ref => {
      if (ref === missing) throw sourceGone;
      return { definition };
    });
    spies.resolveWorkflows.mockImplementation(async refs => new Map(refs.map(ref => [
      ref, ref === missing ? { status: 'rejected', reason: sourceGone }
        : { status: 'fulfilled', value: { definition } },
    ])));
    vi.clearAllMocks();

    const result = await createActionsWithOverrides({ resolveWorkflows: spies.resolveWorkflows })
      .list({ scope: 'account_source_unavailable' });

    expect(result.sets).toMatchObject([{ automationId: orphanedTrigger.set.automationId, health: 'source_unavailable' }]);
    expect(spies.resolveWorkflows).toHaveBeenCalledExactlyOnceWith([surviving, missing]);
    expect(spies.resolveWorkflow).not.toHaveBeenCalled();
  });

  it('SEC47-M1/L2: list() preserves typed per-ref rejections from resolveWorkflows and avoids unhandled rejections', async () => {
    const { createActionsWithOverrides } = createInMemoryHost();
    const wfTypedError = '00000000-0000-4000-8000-000000000011';
    const wfSourceMissing = '00000000-0000-4000-8000-000000000012';
    const scheduleTrigger = {
      kind: 'schedule' as const,
      enabled: true,
      schedule: { kind: 'interval' as const, everyMs: 60_000, scheduleExpr: null, timezone: null },
    };

    const seedActions = createActionsWithOverrides({});
    await seedActions.add({
      target: { kind: 'workflow', ref: wfTypedError },
      project: { machineId: 'machine-one', directory: '/workspace-a' },
      trigger: scheduleTrigger,
    });

    // 1) A typed error (e.g. content_unavailable) must rethrow unchanged instead of collapsing to source_unavailable.
    const typedErrorActions = createActionsWithOverrides({
      resolveWorkflows: async (refs) => new Map(refs.map(ref => [
        ref,
        { status: 'rejected' as const, reason: Object.assign(new Error('content_unavailable'), { code: 'content_unavailable' }) },
      ])),
    });
    await expect(typedErrorActions.list({ scope: 'account_all' })).rejects.toMatchObject({ code: 'content_unavailable' });

    // 2) A source_unavailable rejection still projects health: 'source_unavailable'.
    const missingActions = createActionsWithOverrides({
      resolveWorkflows: async (refs) => new Map(refs.map(ref => [
        ref,
        { status: 'rejected' as const, reason: Object.assign(new Error('source_unavailable'), { code: 'source_unavailable' }) },
      ])),
    });
    const missingListed = await missingActions.list({ scope: 'account_all' });
    expect(missingListed.sets).toHaveLength(1);
    expect(missingListed.sets[0]?.health).toBe('source_unavailable');

    // 3) Batch rejection with an unused ref (e.g. missing row filter) does not trigger unhandledRejection.
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => { unhandled.push(reason); };
    process.on('unhandledRejection', onUnhandled);
    try {
      const rejectingActions = createActionsWithOverrides({
        resolveWorkflows: async () => Promise.reject(Object.assign(new Error('transport_down'), { code: 'transport_down' })),
      });
      await expect(rejectingActions.list({ scope: 'account_all' })).rejects.toMatchObject({ code: 'transport_down' });
      await new Promise(resolve => setTimeout(resolve, 10));
      expect(unhandled).toEqual([]);
      expect(wfSourceMissing).toBeTruthy();
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('database finding trigger saves', () => {
  it('delivers source changes after create, disable and remove, and keeps the save when delivery fails', async () => {
    const { rows, createActionsWithOverrides } = createInMemoryHost();
    const source = { v: 1 as const, sourceScope: { serverId: 'home', machineId: 'machine-one' } };
    const seen: Array<{ sourceIds: string[]; state: boolean | undefined }> = [];
    const actions = createActionsWithOverrides({
      refreshServiceDatabaseFinding: async sources => {
        seen.push({
          sourceIds: sources.map(({ source }) => databaseFindingEventSourceInstanceId(source)),
          state: [...rows.values()][0]?.triggers[0]?.enabled,
        });
        return false;
      },
    });
    const saved = await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: {
        ...createPluginEventTrigger({ sourceInstanceId: databaseFindingEventSourceInstanceId(source), sourceConfig: source }),
        eventRef: DATABASE_FINDING_EVENT_REF,
        sourceContractVersion: DATABASE_FINDING_SOURCE_CONTRACT_VERSION,
        observationTransport: {
          kind: 'checkpointedPull',
          watcherMaterializationRef: { machineId: 'machine-one', pluginId: DATABASE_FINDING_EVENT_REF.pluginId, materializationId: 'services' },
        },
      },
    });
    expect(saved).toMatchObject({ databaseFindingAlertsInactive: true });
    const unrelated = await actions.add({
      target: { kind: 'inline', definition },
      project: { machineId: 'machine-one', directory: '/workspace' },
      trigger: createPluginEventTrigger({ sourceInstanceId: 'unrelated', sourceConfig: {} }),
    });
    expect(unrelated).not.toHaveProperty('databaseFindingAlertsInactive');
    expect(seen).toHaveLength(1);
    const row = [...rows.values()][0]!;
    const trigger = row.triggers[0]!;
    const disabled = await actions.update({
      automationId: row.id, triggerId: trigger.id, expectedRevision: row.templateVersion, patch: { enabled: false },
    });
    expect(disabled).not.toHaveProperty("databaseFindingAlertsInactive");
    const disabledTrigger = rows.get(row.id)!.triggers[0]!;
    const removed = await actions.remove({
      automationId: row.id, triggerId: disabledTrigger.id, expectedRevision: disabledTrigger.revision,
    });
    expect(removed).not.toHaveProperty("databaseFindingAlertsInactive");
    const sourceIds = [databaseFindingEventSourceInstanceId(source)];
    expect(seen).toEqual([
      { sourceIds, state: true },
      { sourceIds, state: false },
      { sourceIds, state: undefined },
    ]);
  });
});
