import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod/v4';

import { ArtifactRevisionV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../plugins/design/src/actions/designActionIds';
import {
  DESIGN_REPO_DIRECTORY, DESIGN_REPO_MANIFEST, DesignRepoListResultSchema, DesignRepoRefSchema, DesignRepoSaveResultSchema,
} from '../../../plugins/design/src/actions/designRepoContracts';
import { importDesignHtml } from '../../../plugins/design/src/artifacts/designMarkup';
import { emptyWork } from '../../../plugins/design/src/artifacts/designWorkCreation';
import { designLayerLockFor, DesignWorkV1Schema } from '../../../plugins/design/src/artifacts/designWorkV1';
import { seedCliAuthForTestAccount } from '../../src/testkit/cliAuth';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { connectStdioMcp, parseMcpActionExecuteResult } from '../../src/testkit/externalMcp';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'design-checkout-mcp' });
const createdWork = z.object({ artifactId: z.string() });
const homeWork = createdWork.extend({ revision: ArtifactRevisionV1Schema });
const workRead = z.object({ title: z.string(), ref: DesignRepoRefSchema, work: DesignWorkV1Schema });
const savedWork = DesignRepoSaveResultSchema.extend({ ref: DesignRepoRefSchema });
const designAction = (localId: string) => formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });

it('reads an admitted Design checkout through signed stdio and recovers it to Home', async ({ onTestFinished }) => {
  const testDir = run.testDir('design-checkout-mcp');
  const home = await startProjectDaemonFixture({
    testDir, dbProvider: 'sqlite', daemonAuthentication: 'existing-terminal',
    serverEnv: {
      HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
      HAPPIER_FEATURE_ENCRYPTION__DEFAULT_ACCOUNT_MODE: 'plain',
    },
  });
  onTestFinished(() => home.stop());
  const baseUrl = home.server.baseUrl;
  const [owner, outsider] = await Promise.all([
    home.createAccount('repo-design-owner', { encryptionMode: 'plain' }),
    home.createAccount('repo-design-outsider', { encryptionMode: 'plain' }),
  ]);
  const env = sanitizeCliTestEnv({ ...process.env, CI: '1', HAPPIER_VARIANT: 'dev',
    HAPPIER_E2E_PROVIDER_SKIP_CLI_SHARED_DEPS_BUILD: '1' });
  const launch = await resolveCliTestLaunchSpec({ testDir, env }, { preferSourceEntrypoint: true });
  onTestFinished(async () => { await launch.cleanup?.(); });
  const machine = await home.enrollDaemon(owner, { cliLaunchSpec: launch });
  execFileSync('git', ['init', '--quiet', machine.workspaceDir]);
  console.info('[design-checkout-mcp] SQLite daemon enrolled and Git initialized');

  const invoke = async (actionId: string, input: unknown, label: string) => {
    const result = await runCliJson({
      testDir, cliHomeDir: machine.homeDir, serverUrl: baseUrl, webappUrl: baseUrl, label,
      env, cliLaunchSpec: launch, args: ['actions', 'invoke', actionId, '--server-id', machine.cliServerId,
        '--input-json', JSON.stringify(input), '--yes', '--json'],
    });
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, kind: 'actions_invoke' });
    return result.data;
  };
  const project = OpenProjectResultV1Schema.parse(await invoke('projects.open', { ...machine.target,
    source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' },
  }, 'open-checkout'));
  if (project.kind !== 'opened') throw new Error(`The checkout was not attached (${project.kind})`);
  expect(project.workspace).toMatchObject(machine.target);
  console.info('[design-checkout-mcp] signed CLI attached the Project');
  const checkout = { workspaceId: project.workspace.workspaceId, machineId: machine.target.machineId };
  const runDesign = (localId: string, input: unknown, label = localId.replaceAll('/', '-')) => invoke(designAction(localId), input, label);

  const marker = 'Design Work created in Home and read from the attached checkout';
  const caption = 'The checkout preserves the caption and its brand paint';
  const brandPaint = '#804020';
  const frameId = 'poster';
  const work = DesignWorkV1Schema.parse({ ...emptyWork, roots: [frameId],
    nodes: { [frameId]: { kind: 'frame', title: 'Poster', children: [] } },
    themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-qa-brand': brandPaint } }],
    frames: { [frameId]: { frameId, frameRevision: 1, styles: {}, stylesheet: '',
      layerTree: importDesignHtml(`<h1>${marker}</h1><p data-design-lock="full" style="color:var(--sc-qa-brand)">${caption}</p>`) } } });
  const { artifactId } = createdWork.parse(await runDesign(DESIGN_ACTION_IDS.create, { title: 'Home original', work }));
  const artifactRef = { serverId: home.serverId, artifactId };
  const target = DesignRepoRefSchema.parse({ kind: 'repo', ...checkout,
    path: `${DESIGN_REPO_DIRECTORY}/poster/${DESIGN_REPO_MANIFEST}` });
  const title = 'Saved checkout Design';
  const saved = savedWork.parse(await runDesign(DESIGN_ACTION_IDS.copyToRepo, { ref: artifactRef, target, title }));
  expect(saved.ref).toEqual(target);
  const file = await readFile(join(machine.workspaceDir, saved.ref.path));
  expect(saved.workspaceFileWrite).toEqual({ workspaceId: checkout.workspaceId, path: saved.ref.path,
    hash: createHash('sha256').update(file).digest('hex') });
  const input = { ref: saved.ref };
  const cliRead = workRead.parse(await runDesign(DESIGN_ACTION_IDS.read, input));
  const cliList = DesignRepoListResultSchema.parse(await runDesign(DESIGN_ACTION_IDS.listRepo, checkout));
  expect(cliRead).toMatchObject({ ref: saved.ref, title });
  expect(JSON.stringify(cliRead.work)).toContain(marker);
  expect(cliList.works).toContainEqual({ ref: saved.ref, title });
  console.info('[design-checkout-mcp] copied Home Work to Git, verified the digest and read/list through CLI');
  async function connect(homeDir: string) {
    const { client } = await connectStdioMcp({ command: launch.command, args: [...launch.args, 'mcp', 'serve'],
      ...(launch.cwd ? { cwd: launch.cwd } : {}), env: { ...env, ...launch.env,
        HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: baseUrl, HAPPIER_WEBAPP_URL: baseUrl } });
    onTestFinished(() => client.close());
    return async (localId: string, value: unknown) => parseMcpActionExecuteResult(await client.callTool({
      name: 'action_execute', arguments: { actionId: designAction(localId), input: value },
    }));
  }
  const mcp = await connect(machine.homeDir);
  const homeRead = await mcp(DESIGN_ACTION_IDS.read, { ref: artifactRef });
  expect(homeRead, JSON.stringify(homeRead)).toMatchObject({ ok: true, result: { artifactId } });
  console.info('[design-checkout-mcp] signed stdio read the Home Artifact');
  const outsiderHome = join(testDir, 'outsider-cli');
  await seedCliAuthForTestAccount({ cliHome: outsiderHome, serverUrl: baseUrl, auth: outsider.terminal,
    mode: 'tokenOnly', expectedHomeServerIdentityId: home.serverId });
  const foreignMcp = await connect(outsiderHome);
  const read = await mcp(DESIGN_ACTION_IDS.read, input);
  const list = await mcp(DESIGN_ACTION_IDS.listRepo, checkout);
  console.info('[design-checkout-mcp] signed owner stdio Repo replies', {
    read: read.ok ? 'ok' : read.errorCode, list: list.ok ? 'ok' : list.errorCode,
  });
  const foreignRead = await foreignMcp(DESIGN_ACTION_IDS.read, input);
  const foreignList = await foreignMcp(DESIGN_ACTION_IDS.listRepo, checkout);
  console.info('[design-checkout-mcp] signed outsider stdio Repo replies received');

  const copyTitle = 'Recovered checkout Design';
  const copied = homeWork.extend({ ref: z.object({ serverId: z.string(), artifactId: z.string() }) }).parse(
    await runDesign(DESIGN_ACTION_IDS.copyToAccount, { ...input, title: copyTitle }),
  );
  expect(copied.artifactId).not.toBe(artifactId);
  expect(copied.ref).toEqual({ serverId: home.serverId, artifactId: copied.artifactId });
  const reopened = homeWork.extend({ work: DesignWorkV1Schema, header: z.object({ title: z.string() }) }).parse(
    await runDesign(DESIGN_ACTION_IDS.read, { ref: copied.ref }, 'read-recovered-home-work'),
  );
  expect(reopened).toMatchObject({ artifactId: copied.artifactId, header: { title: copyTitle },
    revision: { headerVersion: 1, bodyVersion: 1 } });
  expect(reopened.work.themeModes).toEqual(work.themeModes);
  const reopenedLayers = reopened.work.frames[frameId]?.layerTree;
  if (!reopenedLayers) throw new Error('The recovered Work has no poster frame');
  expect(JSON.stringify(reopenedLayers)).toContain(marker);
  const captionLayer = Object.entries(reopenedLayers.nodes).find(([, layer]) => layer.kind === 'text' && layer.text === caption);
  if (!captionLayer) throw new Error('The recovered Work has no authored caption');
  const [captionId] = captionLayer;
  expect(designLayerLockFor(reopenedLayers, captionId)).toBe('full');
  expect(Object.values(reopenedLayers.nodes)).toContainEqual(expect.objectContaining({
    kind: 'element', children: expect.arrayContaining([captionId]), styles: expect.objectContaining({ color: 'var(--sc-qa-brand)' }),
  }));

  console.info('[design-checkout-mcp] signed CLI copied back and reopened the Home Artifact');
  expect.soft({ read, list }, JSON.stringify({ read, list })).toMatchObject({ read: { ok: true }, list: { ok: true } });
  if (read.ok) expect(workRead.parse(read.result)).toEqual(cliRead);
  if (list.ok) expect(DesignRepoListResultSchema.parse(list.result)).toEqual(cliList);
  for (const result of [foreignRead, foreignList]) {
    expect(result).toMatchObject({ ok: false });
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(JSON.stringify(result)).not.toContain(caption);
    expect(JSON.stringify(result)).not.toContain(title);
  }
}, 0);
