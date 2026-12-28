import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';

import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import { DESIGN_ACTION_IDS as ids, DESIGN_PLUGIN_ID } from '../../../plugins/design/src/actions/designActionIds';
import { DesignWorkV1Schema } from '../../../plugins/design/src/artifacts/designWorkV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { repoRootDir } from '../../src/testkit/paths';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'design-fresh-home' });
const qualified = (localId: string) => formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });

it('saves disjoint edits independently, rejects a frame collision and restores the private snapshot', async ({ onTestFinished }) => {
  // The source CLI needs the compiled Account runtime on a cold worker.
  const { prepareSourceCliPluginUiArtifacts } = await import('../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs');
  expect(await prepareSourceCliPluginUiArtifacts({
    repoRoot: repoRootDir(), workspaceNames: ['plugins-design'],
  })).toMatchObject({ pluginFailures: [] });

  const testDir = run.testDir('design-fresh-home');
  const suppliedDatabaseUrl = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
  const database = suppliedDatabaseUrl ? undefined : await startDatabaseWorkbenchPostgres({ preloadStatistics: false });
  if (database) onTestFinished(() => database.stop());
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'postgres', daemonAuthentication: 'existing-terminal', personActionSurface: 'coreAction',
    serverEnv: {
      DATABASE_URL: suppliedDatabaseUrl ?? database!.homeDatabaseUrl,
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => home.stop());
  const owner = await home.createAccount('fresh-design-owner', { encryptionMode: 'plain' });
  const machine = await home.enrollDaemon(owner);
  const enrolled = await owner.actionsFromEnrolledCli(machine);
  const { serverId } = home;

  const opened = await enrolled.executeReviewed('projects.open', {
    ...machine.target, source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
  });
  if (!opened.ok) throw new Error(opened.errorCode);
  const project = OpenProjectResultV1Schema.parse(opened.result);
  if (project.kind !== 'opened' || !project.facts?.projectKey) throw new Error('Expected the attached Project');
  const { projectKey } = project.facts;

  async function createProject(breakpoints: number[]) {
    const created = await owner.executeAsPerson('projects.sources.create', {
      serverId, name: 'Design breakpoints', requestKey: randomUUID(),
    });
    if (!created.ok) throw new Error(created.errorCode);
    const source = ProjectSourcesReadOutputV1Schema.parse(created.result);
    if (!source.ok) throw new Error(source.error);
    const updated = await owner.executeAsPerson('projects.sources.update', {
      serverId, sourceId: source.source.id, expectedRevision: source.source.revision, patch: { designBreakpoints: breakpoints },
    });
    if (!updated.ok) throw new Error(updated.errorCode);
    const saved = ProjectSourcesReadOutputV1Schema.parse(updated.result);
    if (!saved.ok) throw new Error(saved.error);
    return saved.source.id;
  }

  async function call(localId: string, input: unknown) {
    const result = await enrolled.executeReviewed(ACTION_INVOKE_ACTION_ID_V1, {
      action: { pluginId: DESIGN_PLUGIN_ID, localId }, input,
    }, {
      externalActionTarget: { kind: 'machine', machineId: machine.target.machineId },
      presentUserConfirmation: { actionId: ACTION_INVOKE_ACTION_ID_V1 },
    });
    if (!result.ok) {
      throw Object.assign(new Error(`Design Action ${localId} failed: ${result.errorCode}`), { code: result.errorCode });
    }
    return result.result;
  }

  const work = DesignWorkV1Schema.parse({
    v: 1, kind: 'design_work.v1', roots: ['screen'],
    nodes: {
        screen: { kind: 'screen', title: 'Screen', children: ['variant'] },
        variant: { kind: 'variant', title: 'Variant', children: ['state'] },
        state: { kind: 'state', title: 'State', children: ['desktop', 'mobile'] },
        desktop: { kind: 'frame', title: 'Desktop', children: [] },
        mobile: { kind: 'frame', title: 'Mobile', children: [] },
    },
    frames: Object.fromEntries(['desktop', 'mobile'].map(id => [id, {
        frameId: id, frameRevision: 1, stylesheet: '.card { display: flex }', styles: {},
        layerTree: { roots: ['card'], nodes: {
            card: { kind: 'element', namespace: 'html', tag: 'div', children: ['copy'], attributes: { class: 'card' }, styles: {} },
            copy: { kind: 'text', text: 'Original' },
        } },
    }])),
    viewports: [], themeModes: [], assets: [],
  });
  expect(await call(ids.list, { projectKey })).toMatchObject({ items: [] });
  const initial = await call(ids.create, { title: 'Pricing', projectKey, work }) as {
    artifactId: string; revision: { headerVersion: number; bodyVersion: number };
  };
  expect(initial).toMatchObject({ artifactId: expect.any(String), revision: { bodyVersion: 1 } });
  const ref = { serverId, artifactId: initial.artifactId };
  expect(await call(ids.read, { ref })).toMatchObject({ breakpoints: [1440, 390] });
  expect(await call(ids.updateSettings, { breakpoints: [1072, 448] })).toMatchObject({ preferences: { breakpoints: [1072, 448] } });
  expect(await call(ids.read, { ref })).toMatchObject({ breakpoints: [1072, 448] });
  const projectSourceId = await createProject([1024, 420]);
  const projectWork = await call(ids.create, { title: 'Project work', projectKey, projectSourceId, work: { ...work, breakpoints: [960, 400] } }) as typeof initial;
  const projectRef = { serverId, artifactId: projectWork.artifactId };
  expect(await call(ids.read, { ref: projectRef })).toMatchObject({ breakpoints: [960, 400] });
  await call(ids.update, { ref: projectRef, expectedRevision: projectWork.revision, breakpoints: null });
  expect(await call(ids.read, { ref: projectRef })).toMatchObject({ breakpoints: [1024, 420] });
  const edit = (frameId: string, text: string) => call(ids.edit, {
    ref, expectedRevision: initial.revision, frameId, expectedFrameRevision: 1,
    mutationId: `${frameId}-${text}`, operations: [{ op: 'set_text', nodeId: 'copy', text }],
  });
  await expect(edit('desktop', 'Desktop updated')).resolves.toMatchObject({ frameRevision: 2, rebased: false, verdict: 'committed' });
  const mobile = await edit('mobile', 'Mobile updated') as typeof initial;
  expect(mobile).toMatchObject({ frameRevision: 3, rebased: true, verdict: 'committed' });
  await expect(edit('desktop', 'Collision')).rejects.toMatchObject({ code: 'version_mismatch' });
  expect(await call(ids.code, { ref, frameId: 'desktop', format: 'react-tailwind' })).toMatchObject({
    code: expect.stringMatching(/className=\{"card flex"\}.*Desktop updated/su),
  });
  await call(ids.restore, { ref, expectedRevision: mobile.revision, bodyVersion: 1 });
  expect(await call(ids.layers, { ref, frameId: 'desktop' })).toMatchObject({
    revision: { bodyVersion: 4 }, frame: { frameRevision: 4, layerTree: { nodes: { copy: { text: 'Original' } } } },
  });
  expect(await call(ids.guide, {})).toMatchObject({ guide: expect.stringContaining(qualified(ids.panelStart)) });
});
