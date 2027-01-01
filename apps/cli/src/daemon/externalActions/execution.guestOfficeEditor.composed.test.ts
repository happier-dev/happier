import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { OFFICE_EDITOR_OPEN, OFFICE_EDITOR_RECOVERY_ACTIONS } from '@happier-dev/plugins-office-editor';
import { ExternalActionHttpErrorSchema, projectExternalActionHttpError, projectExternalActionHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionHttpError';
import { RESTRICTED_MACHINE_REASON } from '@happier-dev/protocol/sessions/creation/requesterCustodyAccessV1';
import { readProjectRequestRowsScopeV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { createUnavailablePluginServices } from '@happier-dev/agent-session-host/pluginServices';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { revisionFromWorkspaceStat } from '@happier-dev/plugin-sdk/protocol';
import { afterEach, expect, it, onTestFinished, vi } from 'vitest';

import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { admitWorkspaceOfficeDocument } from '../../../../../packages/plugins/office-editor/src/workspaceDocument';
import { custodianId, homeId, machineId, onAnotherPersonsMachine, requesterId } from './anotherPersonsMachine.testkit';

afterEach(() => vi.restoreAllMocks());

const actions = [OFFICE_EDITOR_OPEN, ...Object.values(OFFICE_EDITOR_RECOVERY_ACTIONS)];

it('refuses signed Restricted guest Office Actions before discovery, a port or a draft', async () => {
  const checkout = vi.fn(async () => { throw new Error('Restricted Office must have no checkout'); });
  const publishDocumentListener = vi.fn(async () => { throw new Error('Restricted Office must have no route'); });
  await onAnotherPersonsMachine({
    mode: 'plain', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [OFFICE_EDITOR_OPEN.pluginId], openWorktreeCheckout: checkout, publishDocumentListener },
  }, async machine => {
    const source = { kind: 'workspaceFile', machineId, workspaceId: 'office', path: 'report.docx' };
    const beforeFiles = (await readdir(machine.pluginHome!, { recursive: true })).sort();
    for (const action of actions) {
      const sealed = await machine.sealAction('action.invoke', { action, input: { source } }, 'use', { restrictedTarget: true });
      const before = machine.requests.length;
      const failureCause = { phase: 'execution_authorization', errorClass: 'RpcError',
        errorCode: 'access_denied', nativeErrorReason: RESTRICTED_MACHINE_REASON, httpStatus: null } as const;
      expect(await machine.deliver(sealed)).toMatchObject({ ok: false, errorCode: 'access_denied', failureCause });
      const parsed = ExternalActionHttpErrorSchema.parse({
        error: 'invalid_request', code: 'access_denied', requestId: sealed.envelope.requestId, failureCause,
      });
      if (parsed.error !== 'invalid_request') throw new Error('Expected the invalid request projection');
      const relay = projectExternalActionHttpError(parsed.code, sealed.envelope.requestId, undefined, undefined, undefined, undefined, failureCause, 'daemon');
      expect(relay.statusCode).toBe(400);
      expect(projectExternalActionHttpFailureV1(relay.payload)).toEqual({
        ok: false, errorCode: 'access_denied', error: 'access_denied', effectAttempted: false,
        requestId: sealed.envelope.requestId, failureCause,
      });
      // The computer accepts a contributed Action only through action.invoke, never by its own id.
      const direct = await machine.sealAction(formatQualifiedPluginActionId(action), { source }, 'manage', { restrictedTarget: true });
      expect(await machine.deliver(direct)).toMatchObject({ ok: false, errorCode: 'invalid_action' });
      expect(machine.requests.slice(before)).toEqual([]);
      expect(checkout).not.toHaveBeenCalled();
      expect(publishDocumentListener).not.toHaveBeenCalled();
      expect((await readdir(machine.pluginHome!, { recursive: true })).sort()).toEqual(beforeFiles);
    }
  });
});

it('takes the normal Office Action path for the owner of their Restricted computer', async () => {
  await onAnotherPersonsMachine({
    mode: 'plain', signerId: custodianId, ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [OFFICE_EDITOR_OPEN.pluginId], openWorktreeCheckout: async () => undefined },
  }, async machine => {
    for (const action of actions) {
      const unsignedOperand = { action, input: {} };
      const full = await machine.deliver(await machine.sealAction('action.invoke', unsignedOperand, 'manage'));
      const restricted = await machine.deliver(await machine.sealAction('action.invoke', unsignedOperand, 'manage', { restrictedTarget: true }));
      expect(full).toMatchObject({ ok: false });
      expect(restricted).toEqual(full);
      expect(restricted).not.toMatchObject({ failureCause: { nativeErrorReason: RESTRICTED_MACHINE_REASON } });
    }
  });
});


it('reads and discards a real refused draft through a signed encrypted Full Use guest request', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'guest-office-'));
  onTestFinished(() => rm(folder, { recursive: true, force: true }));
  const workspaceId = 'office-guest-workspace';
  const source = { kind: 'workspaceFile', machineId, workspaceId, path: 'report.docx' } as const;
  const path = join(folder, source.path);
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
  const first = Buffer.from('opened edition');
  const saved = Buffer.from('accepted edit');
  const competitor = Buffer.from('new edition from another editor');
  const draft = Buffer.from('refused edit');
  await writeFile(path, first);
  const openFilesystem = (rootPath: string, signal?: AbortSignal) =>
    openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  const checkout = await openFilesystem(folder);
  if (!checkout) throw new Error('Temporary checkout unavailable');

  await onAnotherPersonsMachine({
    mode: 'e2ee', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [OFFICE_EDITOR_OPEN.pluginId], openWorktreeCheckout: ({ rootPath, signal }) => openFilesystem(rootPath, signal) },
  }, async machine => {
    // Produce the draft with the Office document writer against a real checkout and a competing write.
    const pluginData = resolvePluginStorePaths({ happyHomeDir: machine.pluginHome }).storageDir;
    const unavailable = createUnavailablePluginServices();
    const services = createUnavailablePluginServices({ bindings: {
      fs: { ...unavailable.fs, getPluginDataDirectory: async () => join(pluginData, OFFICE_EDITOR_OPEN.pluginId, 'fs', 'office') },
      worktreeEnvironment: {
        admitCheckout: async () => checkout,
        readDotenv: async () => { throw new Error('Unexpected worktree dotenv read'); },
        listDotenv: async () => { throw new Error('Unexpected worktree dotenv listing'); },
      },
      logger: { ...unavailable.logger, warn() {} },
    } });
    const context: PluginInvocationContext = {
      plugin: { id: OFFICE_EDITOR_OPEN.pluginId, version: '0.0.0-test' },
      contribution: { id: OFFICE_EDITOR_OPEN.localId, qualifiedId: formatQualifiedPluginActionId(OFFICE_EDITOR_OPEN) },
      surface: 'ui', invokedAtMs: Date.now(),
      requesterAccount: { accountId: requesterId }, services, signal: new AbortController().signal,
    };
    const document = await admitWorkspaceOfficeDocument(context, source, digest(first));
    const accepted = await document.write(saved, document.opened.head);
    if (!accepted.ok) throw new Error('Expected the first save to succeed');
    expect(await readFile(path)).toEqual(saved);
    await writeFile(path, competitor);
    const refused = await document.write(draft, accepted.head);
    if (refused.ok || !refused.recovery) throw new Error('Expected the competing write to leave an Office draft');
    const { id } = refused.recovery;

    const invoke = async (action: typeof OFFICE_EDITOR_RECOVERY_ACTIONS[keyof typeof OFFICE_EDITOR_RECOVERY_ACTIONS], operand: Record<string, unknown>) => {
      const observedSha256 = digest(competitor);
      const request = { action, input: { source, observedSha256,
        observedRevision: revisionFromWorkspaceStat(competitor.byteLength, observedSha256), ...operand } };
      const scope = readProjectRequestRowsScopeV1('action.invoke', request, machineId);
      if (scope?.kind !== 'checkouts') throw new Error('Office did not carry its encrypted requester checkout');
      const projectRows = selectProjectRequestRowsV1({
        workspaceRefs: [{ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 }],
        organizations: [],
      }, machineId, scope.workspaceIds);
      return await machine.deliver(await machine.sealAction('action.invoke', request, 'use', {
        projectRows, ...(action === OFFICE_EDITOR_RECOVERY_ACTIONS.discard ? { confirmed: true } : {}),
      }));
    };
    expect(await invoke(OFFICE_EDITOR_RECOVERY_ACTIONS.inspect, { recovery: { id } })).toMatchObject({
      ok: true, result: { kind: 'connected_recovery', recovery: { id, bytesBase64: draft.toString('base64') } },
    });
    const discarded = await invoke(OFFICE_EDITOR_RECOVERY_ACTIONS.discard, { discardRecovery: { id } });
    expect(discarded, JSON.stringify(discarded)).toMatchObject({
      ok: true, result: { kind: 'connected_recovery_discarded' },
    });
    expect(await invoke(OFFICE_EDITOR_RECOVERY_ACTIONS.inspect, { recovery: { id } })).toMatchObject({
      ok: true, result: { kind: 'no_connected_recovery' },
    });
    expect(await readFile(path)).toEqual(competitor);
  });
});
