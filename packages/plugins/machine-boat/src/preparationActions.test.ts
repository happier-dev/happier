import { createHash } from 'node:crypto';
import { PluginError } from '@happier-dev/plugin-sdk';
import { MachineProvisionerPreparationBuildResultV1Schema, MachineProvisionerPreparationInspectInputV1Schema,
  MachineProvisionerPreparationInspectResultV1Schema, MachineProvisionerPreparationDestroyInputV1Schema,
  MachineProvisionerPreparationDestroyResultV1Schema } from '@happier-dev/plugin-sdk/machine-provisioners';
import { advanceManagedMachinePresetPreparationOperationV1, archiveManagedMachinePreset,
  type ManagedMachinePresetPreparationStorageV1 } from '../../../cli-common/src/machines/managed/presetPreparationOperation.js';
import { createPluginTestkit, type PluginTestServicesFixture } from '@happier-dev/plugin-sdk/testing';
import { describe, expect, it, vi } from 'vitest';
import * as entry from './index.js';

const operationId = 'build-one';
const name = 'happier-prepared-' + createHash('sha256').update(operationId).digest('hex').slice(0, 46);
const launch = { size: 'small', source: { kind: 'blank' } };
const input = { operationId, input: {
  launch: { provider: { pluginId: 'happier.machine.boat', localId: 'boat' }, schemaVersion: 1, choices: launch },
  cli: { identity: 'release:0.3.0', versionId: '0.3.0', binaryPath: '/opt/happier/cli/happier',
    installScript: 'printf prepared', files: [{ path: 'payload.tar.gz', contentsBase64: 'AAECAw==' }] },
  setupScript: 'printf setup',
} };
type Request = { url: string; method: string; body?: Uint8Array };
const response = (status: number, value: unknown) => ({ status, body: new TextEncoder().encode(JSON.stringify(value)) });
function fixture(options: { lost?: 'create' | 'command' | 'save'; beforeCommand?: () => Promise<void>; cancelled?: boolean; foreign?: boolean; refused?: boolean; failed?: boolean; setupExitCode?: number; deletePending?: boolean; deleteBlocked?: boolean; firstDeleteReadUnavailable?: boolean } = {}) {
  let guest = false, saved = false, status = 'saving', waits = 0, deletionAccepted = false;
  let firstDeleteReadUnavailable = options.firstDeleteReadUnavailable;
  let deleteBlocked = options.deleteBlocked, rejectStaleDeletionRead = false;
  const calls: Request[] = [];
  const snapshot = () => ({ name, sourceSandboxId: options.foreign ? 'bx_abcdefgh' : 'bx_23456789', snapshotId: 'snap-one', createdAt: '2026-11-15T00:00:00Z', status });
  const request = async (request: Request) => {
    calls.push(request);
    const path = new URL(request.url).pathname, method = request.method;
    if (path.endsWith('/limits')) return response(200, { ok: true, type: 'limits.info', sandboxPlanKey: 'paid' });
    if ((path.endsWith('/sandboxes') || path.endsWith('/fork')) && method === 'POST') {
      if (options.refused) return response(403, { ok: false, code: 'api_key_action_forbidden' });
      guest = true;
      if (options.lost === 'create') throw new TypeError('lost private response');
      return response(202, { ok: true, sandbox: { id: 'bx_23456789' } });
    }
    if (path.endsWith('/sandboxes')) return response(200, { ok: true, type: 'sandbox.list', sandboxes: guest ? [{ id: 'bx_23456789' }] : [] });
    if (path.endsWith('/sandboxes/bx_23456789')) {
      if (method === 'DELETE') { deletionAccepted = true; if (!options.deletePending && !deleteBlocked) guest = false; return response(202, { ok: true, type: 'sandbox.deleting', operation: { id: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', kind: 'sandbox', targetId: 'bx_23456789', status: 'pending' } }); }
      if (deletionAccepted && firstDeleteReadUnavailable) {
        firstDeleteReadUnavailable = false;
        return response(503, { ok: false, code: 'service_unavailable' });
      }
      return guest ? response(200, { ok: true, type: 'sandbox.info', sandbox: { id: 'bx_23456789', state: options.failed ? 'cancelled' : 'ready' } }) : response(404, { ok: false, code: 'not_found' });
    }
    if (path.includes('/deletion-operations/')) {
      if (rejectStaleDeletionRead) throw new PluginError({ code: 'fixture_stale_deletion_read' });
      return response(200, { ok: true, type: 'deletion.operation', operation: { id: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', kind: 'sandbox', targetId: 'bx_23456789', status: deleteBlocked ? 'blocked' : 'pending' } });
    }
    if (path.endsWith('/files/upload-url')) return response(200, { ok: true, type: 'file.upload_url', url: 'https://upload.example/private', method: 'PUT', expiresAt: '2026-11-15T00:15:00Z', path: JSON.parse(new TextDecoder().decode(request.body)).path });
    if (path.endsWith('/commands') && method === 'POST') {
      await options.beforeCommand?.();
      if (options.lost === 'command') throw new TypeError('lost reply');
      return response(200, { ok: true, type: 'command.started', success: true, processId: 42, pid: 42, command: JSON.parse(new TextDecoder().decode(request.body)).command, startedAt: '2026-11-15T00:00:00Z' });
    }
    if (path.endsWith('/commands/42')) return response(200, { ok: true, type: 'command.status', success: true, processId: 42, status: 'exited', running: false, exitCode: options.setupExitCode ?? 0, stdout: '', stderr: '' });
    if (path.endsWith('/saved-snapshots') && method === 'POST') {
      saved = true;
      if (options.lost === 'save') throw new TypeError('lost response');
      return response(202, { ok: true, type: 'snapshot.saved.saving', status, snapshot: snapshot() });
    }
    if (path.endsWith('/saved-snapshots/' + name)) {
      if (method === 'DELETE') { saved = false; return response(200, { ok: true, type: 'snapshot.saved.deleted', name, status: 'deleted' }); }
      return saved ? response(200, { ok: true, type: 'snapshot.saved.info', snapshot: snapshot() }) : response(404, { ok: false, code: 'not_found' });
    }
    throw new Error('Unexpected ' + method + ' ' + path);
  };
  const services = { connectedAccounts: { materialize: async () => ({ kind: 'httpHeaders', headers: { authorization: 'Bearer fixture-private' } }) },
    http: { request: async (input: Request) => ({ finalUrl: input.url, headers: {}, ...await request(input) }) },
    machineProvisioners: { waitForNativeObservation: async () => { waits++; status = 'ready'; if (deletionAccepted) guest = false; if (options.cancelled) throw new DOMException('Cancelled', 'AbortError'); } },
  } as unknown as PluginTestServicesFixture;
  return { calls, services, allowFreshDeletion: () => { deleteBlocked = false; rejectStaleDeletionRead = true; }, finishDeletion: () => { if (deletionAccepted) guest = false; }, setReady: () => { status = 'ready'; }, hasGuest: () => guest, hasSnapshot: () => saved, waits: () => waits };
}

describe('Boat native preparation through public Actions', () => {
  it('builds a credential-free cold guest, saves its image, confirms guest deletion and launches by name', async () => {
    const native = fixture();
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    try {
      const ready = await kit.invokeAction('prepare-build', input, { surface: 'plugin' });
      expect(ready).toMatchObject({ kind: 'ready', artifact: { value: { name, sourceSandboxId: 'bx_23456789', launch: { size: 'small', source: { kind: 'named-snapshot', name } } } } });
      expect(native.hasGuest()).toBe(false);
      expect(ready.kind === 'ready' && ready.artifact.value.name).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
      expect(native.waits()).toBe(1);
      const create = native.calls.find(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/sandboxes'));
      expect(JSON.parse(new TextDecoder().decode(create?.body))).toMatchObject({ noEnv: true, snapshots: true, type: 'small', labels: { 'happier-managed-id': operationId } });
      const command = native.calls.find(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/commands'));
      const commandBody = JSON.parse(new TextDecoder().decode(command?.body));
      expect(commandBody).toMatchObject({ detached: true });
      expect(commandBody.command).toContain(input.input.cli.installScript);
      expect(commandBody.command).toContain(input.input.setupScript);
      expect(commandBody.command).not.toMatch(/fixture-private|auth login|daemon start/);
      expect(upload.mock.calls[0]?.[1]?.headers).toBeUndefined();
      expect(new Uint8Array(await new Response(upload.mock.calls[0]?.[1]?.body).arrayBuffer())).toEqual(new Uint8Array([0, 1, 2, 3]));
      if (ready.kind !== 'ready') throw new Error('Expected ready');
      expect(await kit.invokeAction('prepare-inspect', { operationId, launch }, { surface: 'plugin' })).toEqual(ready);
      expect(await kit.invokeAction('prepare-destroy', { artifact: ready.artifact }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
      expect(native.hasSnapshot()).toBe(false);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });

  it('surfaces a stopped nonzero setup and leaves the exact owned builder removable', async () => {
    const native = fixture({ setupExitCode: 17 });
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    try {
      await expect(kit.invokeAction('prepare-build', input, { surface: 'plugin' }))
        .rejects.toMatchObject({ code: 'boat_setup_failed' });
      expect(native.calls.some(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/saved-snapshots'))).toBe(false);
      const retained = await kit.invokeAction('prepare-inspect', { operationId, launch }, { surface: 'plugin' });
      expect(retained).toMatchObject({ kind: 'failed', code: 'boat_builder_cleanup_required' });
      if (retained.kind !== 'failed') throw new Error('Expected the original builder to be recoverable');
      expect(await kit.invokeAction('prepare-destroy', { nativeOperation: retained.nativeOperationRef }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
      expect(native.calls.filter(call => call.method === 'DELETE').map(call => new URL(call.url).pathname))
        .toEqual([expect.stringMatching(/[/]sandboxes[/]bx_23456789$/)]);
      expect(native.hasGuest()).toBe(false);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });

  it('refuses to bake a live fork source before creating any paid guest', async () => {
    const native = fixture();
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    try {
      const result = await kit.invokeAction('prepare-build', { ...input, input: { ...input.input,
        launch: { ...input.input.launch, choices: { size: 'small', source: { kind: 'fork', sandboxId: 'bx_abcdefgh' } } },
      } }, { surface: 'plugin' });
      expect(result).toMatchObject({ kind: 'refused', code: 'boat_preparation_source_unsupported' });
      expect(native.calls.filter(call => call.method === 'POST')).toEqual([]);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });

  it.each(['create', 'command', 'save'] as const)('recovers a lost %s reply without replaying an effect and cleans retained resources', async lost => {
    const native = fixture({ lost });
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    try {
      const result = await kit.invokeAction('prepare-build', input, { surface: 'plugin' });
      expect(result).toMatchObject({ kind: 'unknown', nativeOperationRef: { value: { name } } });
      if (lost === 'save') {
        expect(await kit.invokeAction('prepare-inspect', { operationId, launch }, { surface: 'plugin' })).toMatchObject({ kind: 'pending' });
        native.setReady();
      }
      const recovered = await kit.invokeAction('prepare-inspect', { operationId, launch }, { surface: 'plugin' });
      expect(recovered).toMatchObject({ kind: 'failed', code: 'boat_builder_cleanup_required',
        nativeOperationRef: { value: { sandboxId: 'bx_23456789' } } });
      const writes = native.calls.filter(call => call.method !== 'GET').length;
      await kit.invokeAction('prepare-inspect', { operationId, launch }, { surface: 'plugin' });
      expect(native.calls.filter(call => call.method !== 'GET')).toHaveLength(writes);
      if (lost === 'save') {
        expect(native.hasGuest()).toBe(true);
        expect(native.calls.filter(call => call.method === 'DELETE')).toEqual([]);
        expect(native.calls.filter(call => call.method === 'POST' && new URL(call.url).pathname.endsWith('/saved-snapshots'))).toHaveLength(1);
      }
      if (recovered.kind !== 'failed') throw new Error('Expected retained builder cleanup');
      expect(await kit.invokeAction('prepare-destroy', { nativeOperation: recovered.nativeOperationRef }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
      expect(native.hasGuest()).toBe(false); expect(native.hasSnapshot()).toBe(false);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });

  it('observes an active build as pending before it submits the snapshot', async () => {
    const entered = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const native = fixture({ beforeCommand: async () => { entered.resolve(); await release.promise; } });
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    const building = kit.invokeAction('prepare-build', input, { surface: 'plugin' });
    try {
      await Promise.race([entered.promise, building]);
      expect(native.hasGuest()).toBe(true);
      expect(native.hasSnapshot()).toBe(false);
      expect(await kit.invokeAction('prepare-inspect', { operationId, launch }, { surface: 'plugin' }))
        .toMatchObject({ kind: 'pending' });
      release.resolve();
      expect(await building).toMatchObject({ kind: 'ready' });
      expect(native.hasGuest()).toBe(false);
    } finally { release.resolve(); await building.catch(() => {}); upload.mockRestore(); await kit.dispose(); }
  });

  it.each([
    { firstDeleteReadUnavailable: false, firstKind: 'pending', operationReads: 2 },
    { firstDeleteReadUnavailable: true, firstKind: 'unknown', operationReads: 1 },
  ])('continues an accepted builder deletion after reactivation from $firstKind without another DELETE',
    async ({ firstDeleteReadUnavailable, firstKind, operationReads }) => {
    const native = fixture({ lost: 'create', deletePending: true, firstDeleteReadUnavailable });
    const activate = () => createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    const firstKit = await activate();
    const deletes = () => native.calls.filter(call => call.method === 'DELETE');
    let retained: unknown;
    try {
      const build = await firstKit.invokeAction('prepare-build', input, { surface: 'plugin' });
      if (build.kind !== 'unknown') throw new Error('Expected the lost create to retain its operation');
      const first = await firstKit.invokeAction('prepare-destroy', { nativeOperation: build.nativeOperationRef }, { surface: 'plugin' });
      expect(first).toMatchObject({ kind: firstKind, ...(firstDeleteReadUnavailable ? { code: 'native_service_unavailable' } : {}),
        nativeOperationRef: { value: { deletion: { sandboxId: 'bx_23456789', operationId: 'bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa' } } } });
      if (first.kind !== 'pending' && first.kind !== 'unknown') throw new Error('Expected retained builder cleanup');
      expect(deletes()).toHaveLength(1);
      retained = JSON.parse(JSON.stringify(first.nativeOperationRef));
    } finally { await firstKit.dispose(); }

    const restarted = await activate();
    try {
      const second = await restarted.invokeAction('prepare-destroy', { nativeOperation: retained }, { surface: 'plugin' });
      expect(deletes()).toHaveLength(1);
      if (second.kind !== 'pending') throw new Error('Expected the visible builder to remain pending');
      expect(native.calls.filter(call => new URL(call.url).pathname.endsWith('/deletion-operations/bdop_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'))).toHaveLength(operationReads);
      native.finishDeletion();
      expect(await restarted.invokeAction('prepare-destroy', { nativeOperation: second.nativeOperationRef }, { surface: 'plugin' })).toEqual({ kind: 'confirmed' });
      expect(deletes()).toHaveLength(1);
    } finally { await restarted.dispose(); }
  });

  it('Archives a blocked build cleanup by submitting a fresh builder deletion', async () => {
    const native = fixture({ deleteBlocked: true });
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    const custody = { mode: 'plain' } as const;
    let row: Awaited<ReturnType<ManagedMachinePresetPreparationStorageV1['read']>> = {
      id: 'preset', homeId: 'home', revision: 1, owner: { kind: 'account', accountId: 'owner' },
      contentEncryptionMode: 'plain', recipients: [],
      content: { t: 'plain', v: { v: 1, name: 'Boat preset', preparation: { enabled: true },
        launch: { ...input.input.launch, name: 'Guest' } } },
    };
    const storage: ManagedMachinePresetPreparationStorageV1 = {
      read: async () => row,
      compareAndSwap: async replacement => {
        if (replacement.expectedRevision !== row.revision) return { kind: 'conflict', currentRevision: row.revision };
        row = { ...row, revision: row.revision + 1, content: replacement.content, recipients: replacement.recipients };
        return { kind: 'saved', preset: row };
      },
    };
    try {
      const build = await advanceManagedMachinePresetPreparationOperationV1({ operationId, machineId: 'fixture-host',
        expectedRevision: row.revision, credentialConfigurations: [], storage, custody, composeBuild: async () => ({ input: input.input }),
        native: {
          build: async body => MachineProvisionerPreparationBuildResultV1Schema.parse(await kit.invokeAction('prepare-build', body, { surface: 'plugin' })),
          inspect: async body => MachineProvisionerPreparationInspectResultV1Schema.parse(await kit.invokeAction('prepare-inspect', body, { surface: 'plugin' })),
          destroy: async body => MachineProvisionerPreparationDestroyResultV1Schema.parse(await kit.invokeAction('prepare-destroy', body, { surface: 'plugin' })),
        } });
      expect(build).toMatchObject({ kind: 'failed', prepared: { status: 'failed', code: 'native_delete_blocked',
        nativeOperationRef: { value: { sandboxId: 'bx_23456789' } } } });
      expect(native.hasGuest()).toBe(true);
      const remove = () => archiveManagedMachinePreset({ expectedRevision: row.revision, storage,
        withCustody: (_preset, run) => run(custody),
        withShareWithdrawal: (_preset, run) => run(),
        resolveCleanup: async () => ({ invoke: (role, body) => role === 'preparationDestroy'
          ? kit.invokeAction('prepare-destroy', MachineProvisionerPreparationDestroyInputV1Schema.parse(body), { surface: 'plugin' })
          : kit.invokeAction('prepare-inspect', MachineProvisionerPreparationInspectInputV1Schema.parse(body), { surface: 'plugin' }) }),
        archive: async revision => ({ archived: revision === row.revision }),
      });
      const deletes = () => native.calls.filter(call => call.method === 'DELETE'
        && new URL(call.url).pathname.endsWith('/sandboxes/bx_23456789')).length;
      const beforeArchive = deletes();
      await expect(remove()).rejects.toMatchObject({ code: 'native_delete_blocked' });
      expect(deletes()).toBe(beforeArchive + 1);
      expect(native.hasGuest()).toBe(true);
      native.allowFreshDeletion();
      await expect(remove()).resolves.toEqual({ archived: true });
      expect(deletes()).toBe(beforeArchive + 2);
      expect(native.hasGuest()).toBe(false);
      expect(native.hasSnapshot()).toBe(false);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });

  it('keeps the builder without a blocked deletion handle when Archive cleanup is refused by Boat', async () => {
    const native = fixture({ lost: 'save', deleteBlocked: true });
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    try {
      const built = await kit.invokeAction('prepare-build', input, { surface: 'plugin' });
      if (built.kind !== 'unknown') throw new Error('Expected retained builder');
      native.setReady();
      const blocked = await kit.invokeAction('prepare-destroy', { nativeOperation: built.nativeOperationRef }, { surface: 'plugin' });
      expect(blocked).toMatchObject({ kind: 'unknown', code: 'native_delete_blocked',
        nativeOperationRef: { value: { sandboxId: 'bx_23456789' } } });
      expect(blocked.kind === 'unknown' && blocked.nativeOperationRef.value).not.toHaveProperty('deletion');
      expect(native.hasGuest()).toBe(true);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });

  it.each(['foreign', 'refused', 'failed', 'cancelled', 'deletePending', 'deleteBlocked'] as const)('retains safe cleanup identity for %s without false success', async key => {
    const native = fixture({ [key]: true });
    const upload = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry.PLUGIN, services: native.services });
    try {
      const result = await kit.invokeAction('prepare-build', input, { surface: 'plugin' });
      expect(result.kind).toBe(key === 'refused' ? 'refused' : key === 'deletePending' ? 'ready' : 'unknown');
      if (key === 'foreign') {
        if (result.kind !== 'unknown') throw new Error('Expected identity retained');
        expect(await kit.invokeAction('prepare-destroy', { nativeOperation: result.nativeOperationRef }, { surface: 'plugin' })).toMatchObject({ kind: 'refused', code: 'boat_snapshot_identity_mismatch' });
        expect(native.calls.filter(call => call.method === 'DELETE')).toEqual([]);
      }
      if (key === 'deleteBlocked') { expect(result).toMatchObject({ code: 'native_delete_blocked', nativeOperationRef: { value: { sandboxId: 'bx_23456789' } } }); expect(native.hasGuest()).toBe(true); }
      if (key === 'deletePending') { expect(native.hasGuest()).toBe(false); expect(native.waits()).toBe(2); }
      if (key === 'failed') expect(native.calls.some(call => new URL(call.url).pathname.endsWith('/commands'))).toBe(false);
    } finally { upload.mockRestore(); await kit.dispose(); }
  });
});
