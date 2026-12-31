import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '@happier-dev/plugins-design';
import type { ProjectAccountSnapshotV1 } from '@happier-dev/protocol/projects/projectAccountSnapshotV1';
import { readProjectRequestRowsScopeV1, saveProjectRequestRowsV1, selectProjectRequestRowsV1 } from '@happier-dev/protocol/projects/projectRequestRowsV1';
import { DesignRepoReadResultSchema } from '../../../../../packages/plugins/design/src/actions/designRepoContracts';
import { PluginAvailabilityActionHttpPathsV1, PluginAvailabilityIntentReadActionOutputV1Schema,
  PluginAvailabilityIntentsListActionInputV1Schema, PluginAvailabilityIntentsListActionOutputV1Schema } from '@happier-dev/protocol/plugins/availability';
import { resetServerFeaturesClientForTests } from '@/features/serverFeaturesClient';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { copyDesignWorkToRepo, openDesignRepoWork } from '../../../../../packages/plugins/design/src/actions/designRepoWork';
import { manifest } from '../../../../../packages/plugins/design/src/manifest';
import { DesignWorkV1Schema } from '../../../../../packages/plugins/design/src/artifacts/designWorkV1';
import { prepareSourceCliPluginUiArtifacts } from '../../../scripts/prepareSourcePluginUiArtifacts.mjs';
import { custodianId, homeId, machineId, onAnotherPersonsMachine } from './anotherPersonsMachine.testkit';

beforeAll(async () => {
  expect(await prepareSourceCliPluginUiArtifacts({ repoRoot: resolve(import.meta.dirname, '../../../../..'),
    workspaceNames: ['plugins-design'] })).toMatchObject({ pluginFailures: [] });
}, 180_000);
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()!(); vi.restoreAllMocks(); resetServerFeaturesClientForTests(); });

it('lists, opens and saves the repository Designs of an encrypted person\'s own Project on a computer they manage', async () => {
  const root = await mkdtemp(join(tmpdir(), 'guest-repository-designs-'));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const workspaceId = 'guest-checkout';
  const folder = join(root, 'project');
  await mkdir(folder);
  await promisify(execFile)('git', ['init', '--quiet', folder]);
  const checkout = await openLocalWorktreeCheckout({ rootPath: folder, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
  if (!checkout) throw new Error('Temporary checkout unavailable');
  const ref = { kind: 'repo', machineId, workspaceId, path: '.happier/designs/launch/work.json' } as const;
  await copyDesignWorkToRepo(checkout, { ref, title: 'Shared launch', work: DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['frame'], nodes: { frame: { kind: 'frame', title: 'Launch', children: [] } },
    frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
      layerTree: { roots: ['title'], nodes: { title: { kind: 'text', text: 'Before' } } } } },
    viewports: [], themeModes: [], assets: [],
  }) });
  const bundled = PluginAvailabilityIntentReadActionOutputV1Schema.parse({ availabilityCursor: 1,
    hostingCapability: { enabled: false }, intent: null, release: null, uiArtifacts: [], packageAssets: [] });
  const openedRoots: string[] = [];
  await onAnotherPersonsMachine({ mode: 'e2ee', ask: async () => ({ request: {}, header: {} }), signedActionIds: ['action.invoke'],
    bundledPlugins: { pluginIds: [DESIGN_PLUGIN_ID], openWorktreeCheckout: ({ rootPath, signal }) => {
      openedRoots.push(rootPath);
      return openLocalWorktreeCheckout({ rootPath, signal, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
    } },
    homeRoutes(app) {
      app.get(`/v1/machines/${machineId}`, async () => ({ machine: { id: machineId, kind: 'persistent', active: true,
        installationId: 'installation', revokedAt: null, replacedByMachineId: null, dataEncryptionKey: 'c2VhbGVkLWZvci10aGUtcmVxdWVzdGVy',
        access: { custodian: { accountId: custodianId, displayName: 'Owner' }, role: 'manage', resourceMode: 'e2ee', accessState: 'ready' } } }));
      app.get(`/v1/account/plugin-storage/${encodeURIComponent(DESIGN_PLUGIN_ID)}`, async () => ({ status: 'absent' }));
      app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intent.read'], async () => bundled);
      app.post(PluginAvailabilityActionHttpPathsV1['account.plugins.availability.intents.list'], async request => {
        const input = PluginAvailabilityIntentsListActionInputV1Schema.parse(request.body);
        return PluginAvailabilityIntentsListActionOutputV1Schema.parse({ availabilityCursor: 1, pluginIds: [], failedPluginIds: [],
          intentReads: (input.pluginIds ?? input.knownPluginIds ?? [DESIGN_PLUGIN_ID]).map(pluginId => ({ pluginId, response: bundled })) });
      });
    },
  }, async machine => {
    // Project Open here names the folder, and the person's own device saves it.
    let theirs: ProjectAccountSnapshotV1 = { workspaceRefs: [], relationships: [] };
    await saveProjectRequestRowsV1({ ok: true, result: { kind: 'opened', directory: folder, setup: 'notRequired',
      workspace: { serverId: homeId, machineId, workspaceId, rootPath: folder },
      accountRows: [{ id: workspaceId, serverId: homeId, machineId, rootPath: folder, createdAtMs: 1 }] } },
      { actionId: 'projects.open', machineId, async write(change) { theirs = change(theirs); }, async list() {} });
    const inTheirApp = { pluginId: DESIGN_PLUGIN_ID, pluginVersion: manifest.version, occurrenceId: 'design-in-their-app',
      sourceCustody: { kind: 'bundled_first_party', packagedRuntime: { kind: 'source_declaration', packageName: '@happier-dev/plugins-design' } } } as const;
    // The App sends either the page's Action, or the step that Action takes here when the App runs it itself.
    const ask = async (localId: string, input: Record<string, unknown>, runningAction?: string) => {
      const request = { action: { pluginId: DESIGN_PLUGIN_ID, localId }, input };
      const scope = readProjectRequestRowsScopeV1('action.invoke', request, machineId);
      if (scope?.kind !== 'checkouts') throw new Error('Expected the request to name its checkout');
      const answer = await machine.deliver(await machine.sealAction('action.invoke', request, 'manage', {
        projectRows: selectProjectRequestRowsV1({ ...theirs, organizations: [] }, machineId, scope.workspaceIds),
        pluginInvocation: runningAction ? { kind: 'clientPluginAction', clientActionBinding: { ...inTheirApp, contributionLocalId: runningAction } }
          : { kind: 'mountedPluginSurface', mountedBinding: { ...inTheirApp, contributionLocalId: 'project-design' } } }));
      expect(answer, JSON.stringify([answer, machine.requests.slice(-25)])).toMatchObject({ ok: true });
      return (answer as { result: unknown }).result;
    };
    const listed = { works: [expect.objectContaining({ ref, title: 'Shared launch' })] };
    expect(await ask(DESIGN_ACTION_IDS.listRepo, { machineId, workspaceId })).toMatchObject(listed);
    expect(await ask(DESIGN_ACTION_IDS.repoList, { machineId, workspaceId }, DESIGN_ACTION_IDS.listRepo)).toMatchObject(listed);
    const open = async () => DesignRepoReadResultSchema.parse(await ask(DESIGN_ACTION_IDS.repoRead, { ref, includeAssets: 'scene' }, DESIGN_ACTION_IDS.read));
    const opened = await open();
    const before = opened.work.frames.frame!;
    await ask(DESIGN_ACTION_IDS.repoSave, { ref, before: opened.work, repoSaveBasis: opened.repoSaveBasis, work: { ...opened.work, frames: { frame: { ...before,
      frameRevision: before.frameRevision + 1, layerTree: { ...before.layerTree!, nodes: { title: { kind: 'text', text: 'After' } } } } } } }, DESIGN_ACTION_IDS.update);
    expect((await open()).work.frames.frame!.layerTree?.nodes.title).toMatchObject({ text: 'After' });
    // The computer's owner opens the same file.
    const { work } = await openDesignRepoWork(checkout, ref, { includeAssets: false });
    expect(work.frames.frame!.layerTree?.nodes.title).toMatchObject({ text: 'After' });
    expect(new Set(openedRoots)).toEqual(new Set([folder]));
  });
}, 180_000);
