import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createActionExecutor } from '../actionExecutor.js';
import type { ActionExecutorContext } from './types.js';
import { ProjectDefinitionInspectOutputSchema } from '../projectDefinitionActionFamily.js';
import { readProjectManifestDocument } from '../../workspaces/projectSetup/projectManifestDocument.js';
import type { ProjectManifestV1 } from '../../workspaces/projectSetup/projectManifestV1.js';
import type { ProjectExecutionChoiceV1 } from '../../workspaces/projectWorkerPreferencesV1.js';
import { readAdmittedProjectActionMachineV1, resolveProjectActionMachineV1, type ProjectPlacementActionExecutorV1 } from './projectActionPlacement.js';
import type { ManagedMachineV1 } from '../../machines/managed/managedMachineV1.js';
import type { ManagedMachineReadV1 } from '../../machines/managed/actionsV1.js';

const workspace = { serverId: 'home', workspaceId: 'checkout', machineId: 'source', rootPath: '/repo' };
const native = { kind: 'native', tool: 'make', file: 'Makefile', target: 'check' } as const;
const exact = { kind: 'workers', destination: { kind: 'machine', machineId: 'worker' } } as const satisfies ProjectExecutionChoiceV1;
const pool = { kind: 'workers', destination: { kind: 'pool', poolId: '4e9648b6-6b2d-47dc-9e3f-d927a430102d', selection: 'automatic' } } as const satisfies ProjectExecutionChoiceV1;

function sourceReads(
  manifest?: ProjectManifestV1,
  workerStatus?: unknown,
  managed?: ManagedMachineReadV1,
  poolMembers?: Array<{ machineId: string; priorityTier: number; enabled: boolean; state: 'connected' | 'offline' }>,
) {
  const bytes = JSON.stringify(manifest);
  const inspection = ProjectDefinitionInspectOutputSchema.parse({
    definition: manifest ? { basis: { kind: 'present', hash: createHash('sha256').update(bytes!).digest('hex') },
      document: readProjectManifestDocument(bytes!) } : { basis: { kind: 'absent' }, document: null },
    detection: { entries: [{ source: native, usage: 'script' }], toolchains: [], devcontainers: [], coverage: 'complete', diagnostics: [] },
    importCandidates: [],
  });
  const reads: string[] = [];
  // These are remote SOURCE/Home Action responses. Placement, declaration
  // parsing, precedence and all strict response validation remain real.
  const executeCanonicalAction: ProjectPlacementActionExecutorV1 = async (actionId, input) => {
    reads.push(actionId);
    if (actionId === 'projects.inspect') {
      expect(input).toEqual({ workspace, read: { kind: 'placement' } });
      return { ok: true, result: inspection };
    }
    if (actionId === 'projects.worker.preferences.get') return { ok: true, result: { status: 'ready', revision: 1,
      provenance: 'saved', preference: { enabled: true, destination: exact.destination, unavailable: 'fail', allowAdHoc: false, scriptOverrides: {} } } };
    if (actionId === 'projects.worker.status') return { ok: true, result: workerStatus ?? { eligible: true, load: { kind: 'unknown' },
      candidate: { serverId: 'home', machineId: 'worker' }, explanation: 'load_unknown' } };
    if (actionId === 'machines.managed.list') return { ok: true, result: { machines: managed ? [managed] : [] } };
    if (actionId === 'machines.pools.resolve') return { ok: true, result: { kind: 'resolved', poolId: pool.destination.poolId,
      machineId: 'worker', priorityTier: 0 } };
    if (actionId === 'machines.pools.get') {
      if (!poolMembers) return { ok: false, errorCode: 'machine_pool_not_found', error: 'machine_pool_not_found' };
      return { ok: true, result: {
        pool: {
          id: pool.destination.poolId,
          name: 'Workers',
          description: null,
          revision: 1,
          createdAt: 1,
          updatedAt: 1,
          members: poolMembers,
        },
        availability: {
          state: 'known',
          connectedCount: poolMembers.filter(m => m.enabled && m.state === 'connected').length,
          enabledCount: poolMembers.filter(m => m.enabled).length,
        },
      } };
    }
    throw new Error(`Unexpected placement read: ${actionId}`);
  };
  return { reads, executeCanonicalAction, place: (selection: { kind: 'native'; source: typeof native } | { kind: 'named'; name: string },
    choice?: ProjectExecutionChoiceV1, context: Parameters<typeof resolveProjectActionMachineV1>[0]['context'] = {}) =>
    resolveProjectActionMachineV1({ actionId: 'projects.script.run', input: { workspace, selection, ...(choice ? { choice } : {}) },
      context, ...(managed ? { homeId: 'home' } : {}), executeCanonicalAction, createRequestKey: () => 'request' }) };
}

describe('Project Action declaration placement ceiling', () => {
  it('enforces an explicit primary compute constraint before worker effects while omitted constraints stay portable', async () => {
    const h = sourceReads();
    const executeCanonicalAction: ProjectPlacementActionExecutorV1 = async (id, input) => {
      const result = await h.executeCanonicalAction(id, input);
      return id === 'projects.worker.preferences.get' ? { ok: true, result: {
        status: 'ready', revision: 1, provenance: 'saved', preference: { enabled: true,
          destination: exact.destination, unavailable: 'fail', allowAdHoc: true, scriptOverrides: {} },
      } } : result;
    };
    const place = (extra: object = {}, context = {}) => resolveProjectActionMachineV1({
      actionId: 'projects.compute.exec', input: { workspace, executable: '/usr/bin/tool', argv: [], cwd: '/repo', ...extra },
      context, executeCanonicalAction, createRequestKey: () => 'request',
    });
    expect(await place({ execution: 'primary' })).toEqual({ ok: true, machineId: 'source' });
    expect(await place({ execution: 'primary', choice: exact })).toMatchObject({ ok: false, errorCode: 'primary_only' });
    expect(await place({ execution: 'primary' }, { executionRunTargetMachineId: 'worker' }))
      .toMatchObject({ ok: false, errorCode: 'primary_only' });
    expect(h.reads.filter(id => id === 'projects.worker.status' || id === 'machines.pools.resolve')).toHaveLength(0);
    expect(await place()).toEqual({ ok: true, machineId: 'worker' });
  });
  it('starts independent SOURCE and preference reads together before resolving placement', async () => {
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } });
    let releaseInspection!: () => void;
    const inspectionReady = new Promise<void>(resolve => { releaseInspection = resolve; });
    const pending = resolveProjectActionMachineV1({ actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' } }, context: {}, createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => {
        const response = h.executeCanonicalAction(actionId, input);
        if (actionId === 'projects.inspect') await inspectionReady;
        return await response;
      } });
    try {
      // Home preferences are independent of SOURCE bytes. Holding the real
      // remote inspection response must not delay issuing that Home read.
      expect(h.reads).toContain('projects.worker.preferences.get');
    } finally { releaseInspection(); }
    expect(await pending).toEqual({ ok: true, machineId: 'worker' });
  });
  it.each([true, false])('preserves SOURCE refusal precedence over an early preference rejection (source fails=%s)', async sourceFails => {
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } });
    const error = new Error('Home unavailable');
    const pending = resolveProjectActionMachineV1({ actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' } }, context: {}, createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => {
        if (actionId === 'projects.worker.preferences.get') throw error;
        if (actionId === 'projects.inspect' && sourceFails) return { ok: false, errorCode: 'source_unavailable', error: 'source_unavailable' };
        return await h.executeCanonicalAction(actionId, input);
      } });
    if (sourceFails) expect(await pending).toMatchObject({ ok: false, errorCode: 'source_unavailable' });
    else await expect(pending).rejects.toBe(error);
  });
  it.each(['asleep', 'starting'] as const)('addresses an exact %s managed target before guest status, leaving wake and admission to the original finite root', async state => {
    const launch = { provider: { pluginId: 'custom.compute', localId: 'native' }, schemaVersion: 1, name: 'Worker', choices: {} };
    const managed: ManagedMachineV1 = { id: 'managed', homeId: 'home', custodianAccountId: 'account', launch,
      controller: { machineId: 'controller', installationId: 'installation' }, allocation: 'bound',
      resource: { contributionRef: launch.provider, schemaVersion: 1, value: { id: 'native' } },
      creationState: 'active', enrolledMachineId: 'worker', desired: state === 'asleep' ? 'stop' : 'start', desiredWhen: 'now', intentRevision: 1,
      retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: true,
      observation: { observedAt: 1, availability: 'present', power: 'stopped', storage: 'retained' },
      ...(state === 'starting' ? { submittedNativeEffect: { intent: 'start' as const, intentRevision: 1,
        requestId: 'start', controller: { machineId: 'controller', installationId: 'installation' } } } : {}),
    };
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } },
      { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'unavailable' }, managed);
    expect(await h.place({ kind: 'named', name: 'check' }, exact)).toEqual({ ok: true, machineId: 'worker' });
    expect(h.reads).not.toContain('projects.worker.status');
    // Revoking retained wake cannot use offline presence as finite eligibility.
    const refused = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } },
      { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'unavailable' }, { ...managed, wakeOnAcceptedMessage: false });
    expect(await refused.place({ kind: 'named', name: 'check' }, exact)).toMatchObject({ ok: false });
    for (const invalid of [{ ...managed, archivedAt: 1 }, { ...managed, desired: 'delete' as const },
      { ...managed, allocation: 'may-exist' as const, resource: undefined },
      { ...managed, observation: { ...managed.observation!, storage: 'lost' as const } }, { ...managed, enrolledMachineId: 'another' }]) {
      const stale = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } },
        { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'unavailable' }, invalid);
      expect(await stale.place({ kind: 'named', name: 'check' }, exact)).toMatchObject({ ok: false });
    }
  });
  it('addresses an exact sleeping opaque preset target through its public read wrapper', async () => {
    const machine = { id: 'managed', homeId: 'home', custodianAccountId: 'account',
      preset: { id: 'preset', revision: 1, contentEncryptionMode: 'plain' as const },
      allocation: 'bound' as const, creationState: 'active' as const, enrolledMachineId: 'worker',
      desired: 'stop' as const, desiredWhen: 'now' as const, intentRevision: 1,
      retention: { kind: 'until-delete' as const }, wakeOnAcceptedMessage: true,
      observation: { observedAt: 1, availability: 'present' as const, power: 'stopped' as const, storage: 'retained' as const },
    };
    const presetContent = { content: { t: 'plain' as const, v: { private: 'private preset body' } }, recipientEnvelope: null };
    const manifest: ProjectManifestV1 = { version: 1, scripts: { check: { execution: 'portable', source: native } } };
    const unavailable = { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'unavailable' };
    const h = sourceReads(manifest, unavailable, { machine, presetContent });
    expect(await h.place({ kind: 'named', name: 'check' }, exact)).toEqual({ ok: true, machineId: 'worker' });
    expect(h.reads).not.toContain('projects.worker.status');
    const foreign = sourceReads(manifest, unavailable, { machine: { ...machine, homeId: 'other-home' }, presetContent });
    expect(await foreign.place({ kind: 'named', name: 'check' }, exact)).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });
  it.each([false, true])('retains exact copy-setup facts at the existing frontdoor and rejects stale Machine facts (stale=%s)', async stale => {
    const workerCopy = { serverId: 'home', sourceWorkspaceRefId: 'checkout', sourceMachineId: 'source', targetMachineId: stale ? 'another-worker' : 'worker' };
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } },
      { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation: 'worker_copy_missing', workerCopy });
    expect(await h.place({ kind: 'named', name: 'check' }, exact)).toMatchObject(stale
      ? { ok: false, errorCode: 'invalid_action_output' }
      : { ok: false, errorCode: 'worker_copy_missing', details: { kind: 'no_worker_can_accept', unavailable: 'fail', reason: 'worker_copy_missing', workerCopy } });
  });
  it.each([{ label: 'exact', choice: exact }, { label: 'pool', choice: pool }])(
    'refuses detected native $label worker intent before worker or pool admission', async ({ choice }) => {
      const h = sourceReads();
      expect(await h.place({ kind: 'native', source: native }, choice)).toMatchObject({ ok: false, errorCode: 'primary_only' });
      expect(h.reads).not.toContain('projects.worker.status');
      expect(h.reads).not.toContain('machines.pools.resolve');
    });

  it('keeps detected native execution on SOURCE despite enabled workspace workers', async () => {
    const h = sourceReads();
    expect(await h.place({ kind: 'native', source: native })).toEqual({ ok: true, machineId: 'source' });
    expect(h.reads).not.toContain('projects.worker.status');
    expect(h.reads).not.toContain('machines.pools.resolve');
  });

  it('refuses an accepted worker for a named native declaration with no portable execution permission', async () => {
    const h = sourceReads({ version: 1, scripts: { check: { source: native } } });
    expect(await h.place({ kind: 'named', name: 'check' }, undefined, { executionRunTargetMachineId: 'worker' }))
      .toMatchObject({ ok: false, errorCode: 'primary_only' });
  });

  it('rejects a Session capacity wait returned for a finite project worker', async () => {
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } });
    const result = await resolveProjectActionMachineV1({ actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' }, choice: pool },
      context: {}, createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => actionId === 'machines.pools.resolve'
        ? { ok: true, result: { kind: 'waiting_for_capacity', poolId: pool.destination.poolId,
          blockers: [{ machineId: 'worker', reason: 'machine_busy' }] } }
        : await h.executeCanonicalAction(actionId, input),
    });
    expect(result).toMatchObject({ ok: false, errorCode: 'invalid_action_output' });
  });

  it('retains explicitly portable named native execution for exact, pool, default and accepted worker choices', async () => {
    for (const choice of [exact, pool, undefined]) {
      const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } });
      expect(await h.place({ kind: 'named', name: 'check' }, choice)).toEqual({ ok: true, machineId: 'worker' });
    }
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } });
    expect(await h.place({ kind: 'named', name: 'check' }, undefined, { executionRunTargetMachineId: 'worker' }))
      .toEqual({ ok: true, machineId: 'worker' });
  });

  it('reuses only an explicit admittedProjectActionPlacement matching actionId and machineId while refusing ambient executionRunTargetMachineId bypasses and strict choice violations', async () => {
    const askPool = { kind: 'workers', destination: { kind: 'pool', poolId: pool.destination.poolId, selection: 'ask' } } as const satisfies ProjectExecutionChoiceV1;
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo' },
      context: {},
    })).toBeNull();
    // Ambient executionRunTargetMachineId (from credentials/replay/frontdoor) MUST NOT short-circuit placement.
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo', choice: pool },
      context: { executionRunTargetMachineId: 'worker' },
    })).toBeNull();
    // Mismatched actionId or mismatched executionRunTargetMachineId MUST NOT short-circuit.
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo' },
      context: {
        admittedProjectActionPlacement: { actionId: 'projects.script.run', machineId: 'worker' },
        executionRunTargetMachineId: 'worker',
      },
    })).toBeNull();
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo' },
      context: {
        admittedProjectActionPlacement: { actionId: 'projects.compute.exec', machineId: 'worker' },
        executionRunTargetMachineId: 'other-worker',
      },
    })).toBeNull();

    // Explicit host-internal admittedProjectActionPlacement matching (actionId, machineId) reuses placement.
    const admittedCompute = {
      admittedProjectActionPlacement: { actionId: 'projects.compute.exec' as const, machineId: 'worker' },
      executionRunTargetMachineId: 'worker',
    };
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo', choice: pool },
      context: admittedCompute,
    })).toEqual({ ok: true, machineId: 'worker' });
    // Even when pre-admitted, choice: pool with selection: 'ask' refuses with choice_required.
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo', choice: askPool },
      context: admittedCompute,
    })).toMatchObject({ ok: false, errorCode: 'choice_required' });
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo', execution: 'primary' },
      context: admittedCompute,
    })).toMatchObject({ ok: false, errorCode: 'primary_only' });
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'native', source: native } },
      context: {
        admittedProjectActionPlacement: { actionId: 'projects.script.run', machineId: 'worker' },
        executionRunTargetMachineId: 'worker',
      },
    })).toMatchObject({ ok: false, errorCode: 'primary_only' });
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: { workspace, executable: 'echo', argv: ['ok'], cwd: '/repo', choice: exact },
      context: {
        admittedProjectActionPlacement: { actionId: 'projects.compute.exec', machineId: 'other-worker' },
        executionRunTargetMachineId: 'other-worker',
      },
    })).toMatchObject({ ok: false, errorCode: 'override_requires_review' });
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.prepare',
      input: { workspace, phase: 'setup' },
      context: {
        admittedProjectActionPlacement: { actionId: 'projects.prepare', machineId: 'worker' },
        executionRunTargetMachineId: 'worker',
      },
    })).toEqual({ ok: true, machineId: workspace.machineId });

    // Negative end-to-end check: ambient executionRunTargetMachineId without admittedProjectActionPlacement
    // falls through to resolveProjectActionMachineV1 and still refuses choice: pool with override_requires_review.
    const h = sourceReads({ version: 1, scripts: { check: { execution: 'portable', source: native } } });
    const ambientContext = { executionRunTargetMachineId: 'worker' };
    expect(readAdmittedProjectActionMachineV1({
      actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' }, choice: pool },
      context: ambientContext,
    })).toBeNull();
    expect(await h.place({ kind: 'named', name: 'check' }, pool, ambientContext))
      .toMatchObject({ ok: false, errorCode: 'override_requires_review' });
    expect(h.reads).toContain('projects.inspect');
  });

  it('strips admittedProjectActionPlacement from ordinary and host-reviewed child action contexts', async () => {
    const capturedChildContexts: ActionExecutorContext[] = [];
    let nested = false;
    const executor = createActionExecutor({
      uiCommandPaletteAction: async ({ context }) => {
        if (!nested) {
          nested = true;
          await context.executeOrdinaryChildAction!('ui.command_palette.list', {}, {
            execute: async (_id, _input, childCtx) => {
              capturedChildContexts.push(childCtx);
              return { ok: true, result: { commands: [] } };
            },
          });
          await context.executeHostReviewedChildAction!('ui.command_palette.list', {}, context);
        } else {
          capturedChildContexts.push(context);
        }
        return { ok: true, result: { commands: [] } };
      },
    });
    const result = await executor.execute('ui.command_palette.list', {}, {
      surface: 'ui',
      admittedProjectActionPlacement: { actionId: 'projects.compute.exec', machineId: 'worker' },
      executionRunTargetMachineId: 'worker',
    });
    expect(result).toMatchObject({ ok: true });
    expect(capturedChildContexts).toHaveLength(2);
    for (const childCtx of capturedChildContexts) {
      expect(childCtx.admittedProjectActionPlacement).toBeUndefined();
    }
  });

  it('retains pre-approval projects.worker.status validation for pinned explicit single-machine compute.exec', async () => {
    const workerCopy = { serverId: 'home', sourceWorkspaceRefId: 'checkout', sourceMachineId: 'source', targetMachineId: 'worker' };
    for (const [explanation, extra] of [
      ['worker_copy_missing', { workerCopy }],
      ['workspace_sync_paused', {}],
      ['workspace_sync_conflicted', {}],
      ['not_accepting', {}],
    ] as const) {
      const h = sourceReads(undefined, { eligible: false, candidate: null, load: { kind: 'unknown' }, explanation, ...extra });
      const executeCanonicalAction: ProjectPlacementActionExecutorV1 = async (id, input) => {
        const result = await h.executeCanonicalAction(id, input);
        return id === 'projects.worker.preferences.get' ? { ok: true, result: {
          status: 'ready', revision: 1, provenance: 'saved', preference: { enabled: true,
            destination: exact.destination, unavailable: 'fail', allowAdHoc: true, scriptOverrides: {} },
        } } : result;
      };
      const placed = await resolveProjectActionMachineV1({
        actionId: 'projects.compute.exec',
        input: { workspace, executable: '/usr/bin/tool', argv: [], cwd: '/repo', choice: exact },
        context: { executionRunTargetMachineId: 'worker' },
        executeCanonicalAction,
        createRequestKey: () => 'request',
      });
      expect(h.reads).toContain('projects.worker.status');
      expect(placed).toMatchObject({
        ok: false,
        errorCode: explanation,
        details: { kind: 'no_worker_can_accept', unavailable: 'fail', reason: explanation, ...extra },
      });
    }
  });

  it('propagates pool membership verification in outer resolveProjectActionMachineV1 for automatic pool replay', async () => {
    const manifest: ProjectManifestV1 = { version: 1, scripts: { check: { execution: 'portable', source: native } } };
    const askPool = { kind: 'workers', destination: { kind: 'pool', poolId: pool.destination.poolId, selection: 'ask' } } as const satisfies ProjectExecutionChoiceV1;

    // Eligible connected pool member resolves to the admitted machine after validating worker status.
    const eligible = sourceReads(manifest, undefined, undefined, [
      { machineId: 'worker', priorityTier: 0, enabled: true, state: 'connected' },
    ]);
    expect(await eligible.place({ kind: 'named', name: 'check' }, pool, { executionRunTargetMachineId: 'worker' }))
      .toEqual({ ok: true, machineId: 'worker' });
    expect(eligible.reads).toContain('machines.pools.get');
    expect(eligible.reads).toContain('projects.worker.status');

    // Non-member, offline member, and disabled member refuse with override_requires_review.
    for (const members of [
      [{ machineId: 'other-worker', priorityTier: 0, enabled: true, state: 'connected' as const }],
      [{ machineId: 'worker', priorityTier: 0, enabled: true, state: 'offline' as const }],
      [{ machineId: 'worker', priorityTier: 0, enabled: false, state: 'connected' as const }],
    ]) {
      const refused = sourceReads(manifest, undefined, undefined, members);
      expect(await refused.place({ kind: 'named', name: 'check' }, pool, { executionRunTargetMachineId: 'worker' }))
        .toMatchObject({ ok: false, errorCode: 'override_requires_review' });
      expect(refused.reads).toContain('machines.pools.get');
      expect(refused.reads).not.toContain('projects.worker.status');
    }

    // selection: 'ask' still refuses with override_requires_review without accepting pool membership.
    const ask = sourceReads(manifest, undefined, undefined, [
      { machineId: 'worker', priorityTier: 0, enabled: true, state: 'connected' },
    ]);
    expect(await ask.place({ kind: 'named', name: 'check' }, askPool, { executionRunTargetMachineId: 'worker' }))
      .toMatchObject({ ok: false, errorCode: 'override_requires_review' });
    expect(ask.reads).not.toContain('machines.pools.get');
  });

  it('starts machines.pools.get and machines.managed.list in parallel with projects.inspect and skips machines.managed.list for known online non-managed workers (F4)', async () => {
    const manifest: ProjectManifestV1 = { version: 1, scripts: { check: { execution: 'portable', source: native } } };

    // 1. Automatic pool replay starts machines.pools.get concurrently with projects.inspect.
    const poolHarness = sourceReads(manifest, undefined, undefined, [
      { machineId: 'worker', priorityTier: 0, enabled: true, state: 'connected' },
    ]);
    let releasePoolInspect!: () => void;
    const poolInspectHeld = new Promise<void>(resolve => { releasePoolInspect = resolve; });
    const pendingPool = resolveProjectActionMachineV1({
      actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' }, choice: pool },
      context: { executionRunTargetMachineId: 'worker' },
      createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => {
        const res = poolHarness.executeCanonicalAction(actionId, input);
        if (actionId === 'projects.inspect') await poolInspectHeld;
        return await res;
      },
    });
    try {
      expect(poolHarness.reads).toContain('machines.pools.get');
    } finally {
      releasePoolInspect();
    }
    expect(await pendingPool).toEqual({ ok: true, machineId: 'worker' });

    // 2. Exact worker target with homeId starts machines.managed.list concurrently with projects.inspect.
    const managedHarness = sourceReads(manifest);
    let releaseManagedInspect!: () => void;
    const managedInspectHeld = new Promise<void>(resolve => { releaseManagedInspect = resolve; });
    const pendingManaged = resolveProjectActionMachineV1({
      actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' }, choice: exact },
      context: {},
      homeId: 'home',
      createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => {
        const res = managedHarness.executeCanonicalAction(actionId, input);
        if (actionId === 'projects.inspect') await managedInspectHeld;
        return await res;
      },
    });
    try {
      expect(managedHarness.reads).toContain('machines.managed.list');
    } finally {
      releaseManagedInspect();
    }
    expect(await pendingManaged).toEqual({ ok: true, machineId: 'worker' });

    // 3. When the caller knows the candidate worker is an online non-managed machine, skip machines.managed.list completely.
    const onlineHarness = sourceReads(manifest);
    const placedOnline = await resolveProjectActionMachineV1({
      actionId: 'projects.script.run',
      input: { workspace, selection: { kind: 'named', name: 'check' }, choice: exact },
      context: {},
      homeId: 'home',
      isCandidateOnlineNonManagedMachine: (machineId: string) => machineId === 'worker',
      createRequestKey: () => 'request',
      executeCanonicalAction: onlineHarness.executeCanonicalAction,
    });
    expect(placedOnline).toEqual({ ok: true, machineId: 'worker' });
    expect(onlineHarness.reads).not.toContain('machines.managed.list');
    expect(onlineHarness.reads).toContain('projects.worker.status');
  });

  it('speculatively overlaps projects.worker.status for projects.compute.exec only when explicitWorkerMachineId matches executionRunTargetMachineId', async () => {
    const manifest: ProjectManifestV1 = { version: 1 };
    const computeInput = { workspace, executable: '/usr/bin/tool', argv: [], cwd: '/repo', choice: exact };
    const wrapAllowAdHoc = (base: ProjectPlacementActionExecutorV1): ProjectPlacementActionExecutorV1 => async (actionId, input) => {
      const res = await base(actionId, input);
      return actionId === 'projects.worker.preferences.get'
        ? { ok: true, result: { status: 'ready', revision: 1, provenance: 'saved', preference: { enabled: true, destination: exact.destination, unavailable: 'fail', allowAdHoc: true, scriptOverrides: {} } } }
        : res;
    };

    // 1. Pinned to matching executionRunTargetMachineId: projects.worker.status starts concurrently with projects.inspect.
    const matched = sourceReads(manifest);
    const matchedExec = wrapAllowAdHoc(matched.executeCanonicalAction);
    let releaseMatchedInspect!: () => void;
    const matchedInspectHeld = new Promise<void>(resolve => { releaseMatchedInspect = resolve; });
    const pendingMatched = resolveProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: computeInput,
      context: { executionRunTargetMachineId: 'worker' },
      createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => {
        const res = matchedExec(actionId, input);
        if (actionId === 'projects.inspect') await matchedInspectHeld;
        return await res;
      },
    });
    try {
      expect(matched.reads).toContain('projects.worker.status');
    } finally {
      releaseMatchedInspect();
    }
    expect(await pendingMatched).toEqual({ ok: true, machineId: 'worker' });

    // 2. Mismatched executionRunTargetMachineId: MUST NOT speculatively call projects.worker.status while projects.inspect is held.
    const mismatched = sourceReads(manifest);
    const mismatchedExec = wrapAllowAdHoc(mismatched.executeCanonicalAction);
    let releaseMismatchedInspect!: () => void;
    const mismatchedInspectHeld = new Promise<void>(resolve => { releaseMismatchedInspect = resolve; });
    const pendingMismatched = resolveProjectActionMachineV1({
      actionId: 'projects.compute.exec',
      input: computeInput,
      context: { executionRunTargetMachineId: 'other-worker' },
      createRequestKey: () => 'request',
      executeCanonicalAction: async (actionId, input) => {
        const res = mismatchedExec(actionId, input);
        if (actionId === 'projects.inspect') await mismatchedInspectHeld;
        return await res;
      },
    });
    try {
      expect(mismatched.reads).not.toContain('projects.worker.status');
    } finally {
      releaseMismatchedInspect();
    }
    await pendingMismatched;
  });
});
