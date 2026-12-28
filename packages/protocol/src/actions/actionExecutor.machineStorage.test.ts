import { describe, expect, it } from 'vitest';
import { ActionIdSchema } from './actionIds.js';
import { ActionSpecSchema, getActionSpec } from './actionSpecs.js';
import { createActionExecutor, type ActionExecutorDeps } from './actionExecutor.js';
import { approvalArtifactBodyMatchesHeaderV1, buildApprovalRequestArtifactHeaderV1 } from '../approvals/approvalArtifactHeaderV1.js';
import { createApprovalRequestArtifact, decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { ActionApprovalRequestCreatedResultSchema } from './actionExecutionResult.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { isApprovalRequiredByActionsSettings } from './actionApprovalPolicy.js';
import type { HappierStorageSummaryV1 } from '../storage/storageV1.js';
import { resolveMachineRpcRoutePolicy } from '../machines/peer/mediation/rpc/routePolicyV1.js';
import { LOCAL_HISTORY_ACTION } from './specs/localHistoryActionIdsV1.js';
import type { LocalHistoryStatusResultV1 } from '../storage/localHistoryV1.js';

const summary: HappierStorageSummaryV1 = {
  revision: 1, sizedAt: 1000, volumes: [], categories: [], suggestionsTop: [],
  pile: { count: 0, freesBytes: 0, droppedSinceLastView: [] }, trash: { count: 0, allocatedBytes: 0 },
  wholeDisk: { enabled: false, scans: [] },
};

describe('machine storage Action front door', () => {
  it('makes Local History Manage-only and asks by default for changes that shorten retention', () => {
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    for (const actionId of Object.values(LOCAL_HISTORY_ACTION)) {
      const id = ActionIdSchema.parse(actionId);
      const spec = ActionSpecSchema.parse(getActionSpec(id));
      expect(resolveMachineRpcRoutePolicy(spec.bindings!.rpcMethod!))
        .toMatchObject({ sharedMachineAccess: 'manage', actionSpecId: id });
    }
    const cleanup = LOCAL_HISTORY_ACTION.setCleanup;
    const retention = LOCAL_HISTORY_ACTION.setRetention;
    const letGo = LOCAL_HISTORY_ACTION.letGo;
    const direct = [LOCAL_HISTORY_ACTION.status, LOCAL_HISTORY_ACTION.due, LOCAL_HISTORY_ACTION.list,
      LOCAL_HISTORY_ACTION.preview, LOCAL_HISTORY_ACTION.keep];
    for (const id of direct) {
      expect(isApprovalRequiredByActionsSettings(id, settings, { surface: 'agent' })).toBe(false);
    }
    expect(getActionSpec(cleanup).surfaces.voice).toBe(false);
    const asks = (id: typeof cleanup, input: object) =>
      isApprovalRequiredByActionsSettings(id, settings, { surface: 'agent' }, undefined, undefined,
        { machineId: 'machine', agentId: 'codex', ...input });
    expect(asks(cleanup, { olderThanDays: 90, expectedCurrentDays: null })).toBe(true);
    expect(asks(cleanup, { olderThanDays: 30, expectedCurrentDays: 90 })).toBe(true);
    expect(asks(cleanup, { olderThanDays: 90, expectedCurrentDays: 30 })).toBe(false);
    expect(asks(cleanup, { olderThanDays: null })).toBe(false);
    const asksRetention = (days: number, expectedCurrentDays: number) =>
      isApprovalRequiredByActionsSettings(retention, settings, { surface: 'agent' }, undefined, undefined,
        { machineId: 'machine', source: { agentId: 'claude', sourceKey: 'source' }, days, expectedCurrentDays });
    expect(asksRetention(30, 90)).toBe(true);
    expect(asksRetention(90, 30)).toBe(false);
    expect(isApprovalRequiredByActionsSettings(retention, settings, { surface: 'agent' }, undefined, undefined,
      { machineId: 'machine', source: { agentId: 'claude', sourceKey: 'source' }, days: 'never' })).toBe(false);
    expect(asks(letGo, {})).toBe(true);
    const shortening = { machineId: 'machine', source: { agentId: 'claude', sourceKey: 'source' }, days: 30, expectedCurrentDays: 90 };
    expect(isApprovalRequiredByActionsSettings(retention, settings, { surface: 'cli' }, undefined, undefined, shortening)).toBe(true);
    expect(isApprovalRequiredByActionsSettings(retention, settings, { surface: 'voice' }, undefined, undefined, shortening)).toBe(true);
  });
  it('exposes exact-target path capacity through the Storage Action front door', async () => {
    const id = ActionIdSchema.parse('machines.storage.path.capacity.get');
    const spec = getActionSpec(id);
    const input = { serverId: 'home', machineId: 'machine', path: '/archive' };
    expect(spec.inputSchema.safeParse({ ...input, installationId: 'invented' }).success).toBe(false);
    expect(spec.inputSchema.safeParse({ machineId: 'machine' }).success).toBe(false);
    expect(resolveMachineRpcRoutePolicy(spec.bindings!.rpcMethod!)).toMatchObject({ sharedMachineAccess: 'manage' });
    // Machine transport is the boundary; the real executor parses and preserves its exact selected operands.
    const executor = createActionExecutor({ machineStorageAction: async request => {
      expect(request.actionId).toBe(id);
      expect(request.input).toEqual(input);
      return { status: 'known', path: '/archive', freeBytes: 0, observedAt: 1234 };
    } } as ActionExecutorDeps);
    expect(await executor.execute(id, input, { surface: 'ui', serverId: 'home' }))
      .toEqual({ ok: true, result: { status: 'known', path: '/archive', freeBytes: 0, observedAt: 1234 } });
    expect(spec.outputSchema.safeParse({ status: 'unknown', path: '/archive', reason: 'ENOTSUP' }).success).toBe(true);
  });
  it('binds an authored retention increase to the observed native period before executing it', async () => {
    const source = { agentId: 'claude', sourceKey: 'source' };
    const status: LocalHistoryStatusResultV1 = { keptDueAtMs: null, sources: [{ source, label: 'Claude Code',
      storage: 'files', canKeep: true, olderThanDays: null, count: null, sizeBytes: null,
      retention: { currentDays: 30, never: false, defaultDays: 30, minDays: 1, presets: [30, 90], neverDays: 36500, writable: true } }] };
    const input = { serverId: 'home', machineId: 'machine', source, days: 90 };
    const outcome = { currentDays: 90, never: false };
    const executor = createActionExecutor({ machineStorageAction: async request => {
      if (request.actionId === LOCAL_HISTORY_ACTION.status) return status;
      expect(request.actionId).toBe(LOCAL_HISTORY_ACTION.setRetention);
      expect(request.input).toEqual({ ...input, expectedCurrentDays: 30 });
      return outcome;
    } } as ActionExecutorDeps);
    expect(await executor.execute(LOCAL_HISTORY_ACTION.setRetention, input, { surface: 'agent', serverId: 'home' }))
      .toEqual({ ok: true, result: outcome });
  });

  it('dispatches the cleanup batch named in the native confirmation', async () => {
    const input = { machineId: 'machine', serverId: 'home', agentId: 'pi', olderThanDays: 30, expectedCurrentDays: null };
    const executor = createActionExecutor({
      presentUserActionConfirmation: async ({ input: confirmed, preview }) => {
        expect(confirmed).toEqual({ ...input, reviewedBatch: 'batch-from-storage' });
        expect(preview).toMatchObject({ summary: expect.stringContaining('2 local Agent sessions') });
        return true;
      },
      machineStorageAction: async request => {
        if (request.actionId === LOCAL_HISTORY_ACTION.preview) {
          return { count: 2, bytes: 8192, reviewedBatch: 'batch-from-storage' };
        }
        expect(request.actionId).toBe(LOCAL_HISTORY_ACTION.setCleanup);
        expect(request.input).toEqual({ ...input, reviewedBatch: 'batch-from-storage' });
        return { olderThanDays: 30, applied: null };
      },
    });
    await expect(executor.execute(LOCAL_HISTORY_ACTION.setCleanup, input, {
      surface: 'ui', authority: 'present_user', serverId: 'home',
    })).resolves.toEqual({ ok: true, result: { olderThanDays: 30, applied: null } });
  });

  it('admits Manage scan and protection Actions with strict inputs and only ordinary agent-asks removal', () => {
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    const start = getActionSpec(ActionIdSchema.parse('machines.storage.scan.start')).inputSchema;
    expect(start.safeParse({ machineId: 'machine', target: { volumeId: 'volume' }, drawableNodes: 24 }).success).toBe(false);
    const inputs = {
      'machines.storage.scan.start': { target: { volumeId: 'volume' } },
      'machines.storage.scan.get': { view: { tab: 'old', depth: 2, olderThanDays: 1000, pageSize: 1000 } },
      'machines.storage.scan.cancel': { scanId: 'scan' },
      'machines.storage.scan.skip': { scanId: 'scan', path: '/unreadable' },
      'machines.storage.protected.add': { path: '/personal' },
      'machines.storage.protected.remove': { path: '/personal' },
    };
    for (const [id, input] of Object.entries(inputs)) {
      const actionId = ActionIdSchema.parse(id);
      const spec = getActionSpec(actionId);
      expect(spec.inputSchema.parse({ machineId: 'machine', ...input })).toEqual({ machineId: 'machine', ...input });
      expect(spec.inputSchema.safeParse({ machineId: 'machine', ...input, actorAccountId: 'forged' }).success).toBe(false);
      expect(isApprovalRequiredByActionsSettings(actionId, settings, { surface: 'agent' })).toBe(id.endsWith('protected.remove'));
      expect(resolveMachineRpcRoutePolicy(spec.bindings!.rpcMethod!)).toMatchObject({ sharedMachineAccess: 'manage', actionSpecId: id });
    }
    const get = getActionSpec(ActionIdSchema.parse('machines.storage.scan.get')).inputSchema;
    expect(get.safeParse({ machineId: 'machine', view: { tab: 'folders', depth: 1, pageSize: 500 } }).success).toBe(true);
    expect(get.safeParse({ machineId: 'machine', view: { tab: 'folders', depth: 1, drawableNodes: 12, pageSize: 500 } }).success).toBe(false);
    expect(get.safeParse({ machineId: 'machine', view: { tab: 'folders', depth: 1, drawableNodes: 0, pageSize: 500 } }).success).toBe(false);
    expect(get.safeParse({ machineId: 'machine', view: { tab: 'old', depth: 1, olderThanDays: 1, olderThanMonths: 3 } }).success).toBe(false);
    expect(get.safeParse({ machineId: 'machine', view: { tab: 'find', depth: 1, query: { name: 'cache', actor: 'forged' } } }).success).toBe(false);
    const removeId = ActionIdSchema.parse('machines.storage.protected.remove');
    expect(isApprovalRequiredByActionsSettings(removeId, ActionsSettingsV1Schema.parse({ v: 1,
      approvalWaivedSurfaces: { 'machines.storage.protected.remove': ['agent'] } }), { surface: 'agent' })).toBe(false);
  });
  it('keeps cleanup approval in the Action policy and permits an agent waiver for every reviewed verdict', async () => {
    const actionId = ActionIdSchema.parse('machines.storage.trash.move');
    const items = ['safe', 'caution', 'keep', 'forbidden'].map((claimedVerdict, i) => ({
      ref: { itemId: `item-${i}`, path: `/cache/${i}`, identity: { dev: '1', ino: `${i}`, kind: 'directory' },
        collectedAt: 1, collectedBy: { accountId: 'owner', kind: 'agent' } }, expect: `expect-${i}`, claimedVerdict,
    }));
    const result = { batchId: 'batch', mode: 'trash', outcomes: items.map(({ ref, claimedVerdict }) => ({
      itemId: ref.itemId, status: claimedVerdict === 'forbidden' ? 'refused' : 'moved',
      ...(claimedVerdict === 'forbidden' ? { reason: { code: 'system' } } : {}),
    })), inTrashBytes: 12288, freedBytes: 0 };
    // Daemon transport is the process boundary: its current filesystem classification
    // supplies refusal facts, while real Action admission must not add verdict rules.
    const executor = createActionExecutor({ machineStorageAction: async () => result,
      readActionsSettings: (ctx) => (ctx.actionsSettings),
    } as ActionExecutorDeps);
    const settings = ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'machines.storage.trash.move': ['agent'] } });
    expect(isApprovalRequiredByActionsSettings(actionId, ActionsSettingsV1Schema.parse({ v: 1 }), { surface: 'agent' })).toBe(true);
    expect(await executor.execute(actionId, { machineId: 'machine', items }, { surface: 'agent', actionsSettings: settings }))
      .toEqual({ ok: true, result });
    const deleteId = ActionIdSchema.parse('machines.storage.deleteNow');
    expect(isApprovalRequiredByActionsSettings(deleteId, ActionsSettingsV1Schema.parse({ v: 1 }), { surface: 'agent' })).toBe(true);
  });

  it('narrows approved item sets and refreshes only expectations while preserving target and presentation', () => {
    const actionId = ActionIdSchema.parse('machines.storage.trash.move');
    const ref = { itemId: 'item', path: '/cache', identity: { dev: '1', ino: '2', kind: 'directory' },
      collectedAt: 1, collectedBy: { accountId: 'owner', kind: 'agent' } };
    const original = { machineId: 'machine', items: [{ ref, expect: 'old', claimedVerdict: 'keep', reason: { code: 'in_use' } },
      { ref: { ...ref, itemId: 'second', path: '/other' }, expect: 'other', claimedVerdict: 'safe' }], emptyAfter: true, goalBytes: 4096 };
    const chosen = { ...original, items: [{ ...original.items[0], expect: 'new' }], emptyAfter: false };
    const narrow = getActionSpec(actionId).approvalNarrowing;
    expect(narrow?.narrow(original, chosen)).toEqual(chosen);
    for (const mutated of [{ ...chosen, machineId: 'other' }, { ...chosen, goalBytes: 8192 },
      { ...chosen, items: [{ ...chosen.items[0], claimedVerdict: 'safe' }] },
      { ...chosen, items: [{ ...chosen.items[0], ref: { ...ref, path: '/replacement' } }] },
      { ...chosen, items: [] }]) expect(narrow?.narrow(original, mutated)).toBeNull();
    expect(narrow?.narrow({ ...original, emptyAfter: false }, { ...chosen, emptyAfter: true })).toBeNull();
  });

  it('settles a refused Before check on a narrowed Trash approval without moving any items', async () => {
    const actionId = 'machines.storage.trash.move';
    const items = ['first', 'second'].map(itemId => ({
      ref: { itemId, path: `/cache/${itemId}`, identity: { dev: '1', ino: itemId, kind: 'directory' },
        collectedAt: 1, collectedBy: { accountId: 'owner', kind: 'agent' } },
      expect: `review-${itemId}`, claimedVerdict: 'safe',
    }));
    const input = { machineId: 'machine', items };
    const narrowedInput = { ...input, items: items.slice(0, 1) };
    const check = { automationId: 'review', triggerId: 'before', triggerRevision: 1, workflowId: 'workflow', workflowRevision: 1,
      ownerAccountId: 'owner', actionIds: [actionId], phase: 'before', mode: 'wait', onFailure: 'refuse' } as const;
    const rows = new Map<string, { header: Record<string, unknown>; body: string }>();
    const read = (artifactId: string) => {
      const row = rows.get(artifactId);
      const parsed = row && approvalArtifactBodyMatchesHeaderV1(row.header, row.body);
      return parsed?.family === 'built_in' ? parsed.request : null;
    };
    let trashCalls = 0;
    const executor = createActionExecutor({
      actionAutomations: {
        select: async () => ({ status: 'ready', subjects: [], before: [check], after: [] }),
        start: async () => ({ runs: [{ automationId: check.automationId, triggerId: check.triggerId, runId: 'review-run' }], notices: [] }),
        wait: async () => ({ state: 'failed', errorCode: 'command_failed' }),
      },
      approvalsCreate: async ({ request }) => createApprovalRequestArtifact({ request, accountId: 'owner',
        newId: () => 'unused', read: async id => rows.get(id) ? { ...rows.get(id)!, access: 'owner' } : null,
        create: async (id, header, body) => { rows.set(id, { header, body }); } }),
      approvalsGet: async ({ artifactId }) => read(artifactId),
      approvalsUpdate: async ({ artifactId, request, expectedStatus }) => {
        const previous = read(artifactId)!;
        const transition = decideApprovalRequestTransition(previous, request, { expectedStatus });
        if (!transition.ok) return transition;
        rows.set(artifactId, { header: buildApprovalRequestArtifactHeaderV1(request), body: JSON.stringify(request) });
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      machineStorageAction: async () => { trashCalls += 1; },
    } as ActionExecutorDeps);

    const opened = await executor.execute(actionId, input, {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', runtimeAccountId: 'owner', actionRequestId: 'trash-ask',
    });
    expect(opened).toMatchObject({ ok: true });
    if (!opened.ok) throw new Error(opened.errorCode);
    const { artifactId } = ActionApprovalRequestCreatedResultSchema.parse(opened.result);
    expect(read(artifactId)).toMatchObject({ status: 'open', automaticChecks: { phase: 'consent' } });
    const decided = await executor.execute('approval.request.decide', { artifactId, decision: 'approve', narrowedInput },
      { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' }, serverId: 'home', runtimeAccountId: 'owner' });

    expect(trashCalls).toBe(0);
    expect(read(artifactId)).toMatchObject({ status: 'failed',
      execution: { ok: false, errorCode: 'action_interception_rejected', effectAttempted: false },
      automaticChecks: { phase: 'refused', humanDecision: { kind: 'approve', narrowedInput: null },
        results: [{ runId: 'review-run', outcome: 'failed' }] },
    });
    expect(decided).toMatchObject({ ok: true });
  });

  it('narrows exact Trash entry identities without expanding an all-entry request', () => {
    const spec = getActionSpec(ActionIdSchema.parse('machines.storage.trash.empty'));
    const original = { machineId: 'machine', entryIds: ['one', 'two'], volume: 'volume' };
    const chosen = { ...original, entryIds: ['two'] };
    expect(spec.approvalNarrowing?.narrow(original, chosen)).toEqual(chosen);
    expect(spec.approvalNarrowing?.narrow(original, { ...chosen, entryIds: ['other'] })).toBeNull();
    expect(spec.approvalNarrowing?.narrow(original, { ...chosen, entryIds: ['two', 'two'] })).toBeNull();
    expect(spec.approvalNarrowing?.narrow(original, { machineId: 'machine', volume: 'volume' })).toBeNull();
  });
  it('admits strict machine storage operations with ordinary Allowed approval defaults', async () => {
    const settings = ActionsSettingsV1Schema.parse({ v: 1 });
    for (const id of ['machines.storage.summary.get', 'machines.storage.category.list', 'machines.storage.size.refresh']) {
      expect(ActionIdSchema.safeParse(id).success).toBe(true);
      const actionId = ActionIdSchema.parse(id);
      expect(isApprovalRequiredByActionsSettings(actionId, settings, { surface: 'agent' })).toBe(false);
      expect(getActionSpec(actionId).inputSchema.safeParse({ machineId: 'machine', ...(id.endsWith('category.list') ? { categoryId: 'logs' } : {}), unexpected: true }).success).toBe(false);
    }
    const calls: unknown[] = [];
    // The machine RPC transport is the system boundary; Action parsing and routing remain real.
    const executor = createActionExecutor({ machineStorageAction: async (request: unknown) => { calls.push(request); return summary; } } as unknown as ActionExecutorDeps);
    const actionId = ActionIdSchema.parse('machines.storage.summary.get');
    expect(await executor.execute(actionId, { machineId: 'machine' }, { surface: 'cli', serverId: 'home' }))
      .toEqual({ ok: true, result: summary });
    expect(await executor.execute(actionId, { machineId: 'machine', serverId: 'other' }, { surface: 'cli', serverId: 'home' }))
      .toMatchObject({ ok: false, errorCode: 'server_target_mismatch' });
    expect(calls).toHaveLength(1);
  });

  it('executes category reads and remeasurement through the same typed front door and validates answers', async () => {
    const executor = createActionExecutor({ machineStorageAction: async ({ actionId }) => actionId === 'machines.storage.category.list'
      ? { revision: 1, sizedAt: 1000, categoryId: 'logs', items: [] } : summary } as ActionExecutorDeps);
    expect(await executor.execute('machines.storage.category.list', { machineId: 'machine', categoryId: 'logs' }, { surface: 'agent' }))
      .toEqual({ ok: true, result: { revision: 1, sizedAt: 1000, categoryId: 'logs', items: [] } });
    expect(await executor.execute('machines.storage.size.refresh', { machineId: 'machine' }, { surface: 'cli' }))
      .toEqual({ ok: true, result: summary });
    const broken = createActionExecutor({ machineStorageAction: async () => ({ revision: 1 }) } as unknown as ActionExecutorDeps);
    expect(await broken.execute('machines.storage.summary.get', { machineId: 'machine' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
    const failed = createActionExecutor({ machineStorageAction: async () => ({ ok: false, errorCode: 'native_disk_unavailable', error: 'native_disk_unavailable' }) } as unknown as ActionExecutorDeps);
    expect(await failed.execute('machines.storage.size.refresh', { machineId: 'machine' }, { surface: 'cli' }))
      .toMatchObject({ ok: false, errorCode: 'native_disk_unavailable' });
  });
});
