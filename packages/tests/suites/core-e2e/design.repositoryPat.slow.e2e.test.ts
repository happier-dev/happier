import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { z } from 'zod/v4';

import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1, ExternalActionResponseEnvelopeV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
  AccountApiTokensCreateActionOutputV1Schema, AccountApiTokensCreateHttpInputV1Schema,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { OpenProjectResultV1Schema } from '@happier-dev/protocol/projects/openProjectV1';
import { DESIGN_ACTION_IDS, DESIGN_PLUGIN_ID } from '../../../plugins/design/src/actions/designActionIds';
import {
  DESIGN_REPO_DIRECTORY, DESIGN_REPO_MANIFEST, DesignRepoListResultSchema, DesignRepoRefSchema, DesignRepoSaveResultSchema,
} from '../../../plugins/design/src/actions/designRepoContracts';
import { importDesignHtml } from '../../../plugins/design/src/artifacts/designMarkup';
import { emptyWork } from '../../../plugins/design/src/artifacts/designWorkCreation';
import { DesignBlockV1Schema } from '../../../plugins/design/src/artifacts/designSystemV1';
import { DesignWorkV1Schema } from '../../../plugins/design/src/artifacts/designWorkV1';
import { startProjectDaemonFixture } from '../../src/testkit/daemon/projectDaemon';
import { fetchJson } from '../../src/testkit/http';
import { resolveCliTestLaunchSpec } from '../../src/testkit/process/cliLaunchSpec';
import { sanitizeCliTestEnv } from '../../src/testkit/process/cliTestEnv';
import { startDatabaseWorkbenchPostgres } from '../../src/testkit/process/databaseWorkbenchPostgres';
import { createRunDirs } from '../../src/testkit/runDir';
import { runCliJson } from '../../src/testkit/uiE2e/cliJson';

const run = createRunDirs({ runLabel: 'design-checkout-pat' });
const createdWork = z.object({ artifactId: z.string() });
const workRead = z.object({ title: z.string(), ref: DesignRepoRefSchema, work: DesignWorkV1Schema });
const artifactRead = z.object({ work: DesignWorkV1Schema });
const codeExport = z.object({ code: z.string() });
const libraryList = z.object({ blocks: z.array(DesignBlockV1Schema) });
const savedWork = DesignRepoSaveResultSchema.extend({ ref: DesignRepoRefSchema });
const actionDiscovery = z.object({ actionSpec: z.object({ id: z.string(), surfaces: z.object({ api: z.boolean() }) }) });
const httpRefusal = z.object({ code: z.string().optional(), error: z.string().optional() });
const designAction = (localId: string) => formatQualifiedPluginActionId({ pluginId: DESIGN_PLUGIN_ID, localId });

it('admits five contributed Design reads through an Actions-only PAT and refuses restricted callers', async ({ onTestFinished }) => {
  const testDir = run.testDir('design-checkout-pat');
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

  const enrolledActions = await owner.actionsFromEnrolledCli(machine);
  const opened = await enrolledActions.executeReviewed('projects.open', { ...machine.target,
    source: { kind: 'folder', path: machine.workspaceDir }, materialization: { kind: 'attach' } });
  expect(opened, JSON.stringify(opened)).toMatchObject({ ok: true, result: { kind: 'opened' } });
  if (!opened.ok) throw new Error(opened.errorCode);
  const project = OpenProjectResultV1Schema.parse(opened.result);
  if (project.kind !== 'opened') throw new Error('The checkout was not attached');
  const { workspace } = project;
  const checkout = { workspaceId: workspace.workspaceId, machineId: machine.target.machineId };
  const runActions = (args: string[], label: string) => runCliJson({
    testDir, cliHomeDir: machine.homeDir, serverUrl: baseUrl, webappUrl: baseUrl, label,
    env, cliLaunchSpec: launch, acceptedExitCodes: [1],
    args: ['actions', ...args, '--server-id', machine.cliServerId, '--json'],
  });
  const runDesign = async (localId: string, input: unknown, label = localId.replaceAll('/', '-')) => {
    const result = await runActions(['invoke', designAction(localId), '--input-json', JSON.stringify(input), '--yes'], label);
    const failure = z.object({ code: z.string().regex(/^[a-z][a-z0-9_]*$/i) }).safeParse(result.error);
    const outcome = result.ok ? 'success' : failure.success ? failure.data.code : 'untyped CLI failure';
    expect(result.ok, `Design ${label}: ${outcome}`).toBe(true);
    expect(result.kind).toBe('actions_invoke');
    return result.data;
  };

  const marker = 'Design Work created in Home and read from the attached checkout';
  const caption = 'The checkout preserves the caption and its brand paint';
  const brandPaint = '#804020';
  const frameId = 'poster';
  const work = DesignWorkV1Schema.parse({ ...emptyWork, roots: [frameId],
    nodes: { [frameId]: { kind: 'frame', title: 'Poster', children: [] } },
    themeModes: [{ id: 'light', name: 'Light', kind: 'light', tokens: { '--sc-qa-brand': brandPaint } }],
    frames: { [frameId]: { frameId, frameRevision: 1, styles: {}, stylesheet: '',
      layerTree: importDesignHtml(`<h1>${marker}</h1><p style="color:var(--sc-qa-brand)">${caption}</p>`) } } });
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
  const artifactInput = { ref: artifactRef };
  const exportInput = { ref: artifactRef, frameId, format: 'html-css' };
  const artifactWork = artifactRead.parse(await runDesign(DESIGN_ACTION_IDS.read, artifactInput, 'artifact-read'));
  expect(JSON.stringify(artifactWork.work)).toContain(marker);
  const exported = codeExport.parse(await runDesign(DESIGN_ACTION_IDS.exportCode, exportInput));
  expect(exported.code).toContain(marker);
  const createdBlock = createdWork.parse(await runDesign(DESIGN_ACTION_IDS.blockPut, {
    blockId: 'poster', title: 'Poster', createSystem: { title: 'Test Design Library' },
    fromWork: { ref: artifactRef, frameId, nodeId: work.frames[frameId]!.layerTree.roots[0] },
  }));
  const libraryInput = { ref: { serverId: artifactRef.serverId, artifactId: createdBlock.artifactId } };
  const library = libraryList.parse(await runDesign(DESIGN_ACTION_IDS.blockList, libraryInput));
  expect(library.blocks).toMatchObject([{ id: 'poster', title: 'Poster' }]);
  const reads = [
    { localId: DESIGN_ACTION_IDS.read, input, schema: workRead, expected: cliRead },
    { localId: DESIGN_ACTION_IDS.listRepo, input: checkout, schema: DesignRepoListResultSchema, expected: cliList },
    { localId: DESIGN_ACTION_IDS.read, input: artifactInput, schema: artifactRead, expected: artifactWork },
    { localId: DESIGN_ACTION_IDS.exportCode, input: exportInput, schema: codeExport, expected: exported },
    { localId: DESIGN_ACTION_IDS.blockList, input: libraryInput, schema: libraryList, expected: library },
  ] as const;
  const discoveredReads = await Promise.all(reads.map(async action => {
    const id = designAction(action.localId);
    const discovery = await runActions(['get', id], `get-${action.localId.replaceAll('/', '-')}`);
    expect(discovery).toMatchObject({ ok: true, kind: 'actions_get' });
    const { actionSpec } = actionDiscovery.parse(discovery.data);
    expect(actionSpec.id).toBe(id);
    expect(actionSpec.surfaces.api).toBe(true);
    return action;
  }));

  const post = (path: string, token: string, body: unknown) => fetchJson<unknown>(new URL(path, baseUrl).href, {
    method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const mintReader = async (personToken: string, scope: { includeWrapper?: boolean; machineId?: string } = {}) => {
    const tokenId = randomUUID();
    const request = AccountApiTokensCreateHttpInputV1Schema.parse({
      tokenId, label: { content: { t: 'plain', v: 'Checkout Design reads' }, recipients: [] },
      grant: { v: 1, actions: { families: [], ids: [...(scope.includeWrapper ? [ACTION_INVOKE_ACTION_ID_V1] : []), ...new Set(reads.map(({ localId }) => designAction(localId)))] },
        targets: scope.machineId ? { sessions: [], machines: [scope.machineId] } : null, approve: false, origins: [],
        models: null, permissionModes: null, create: null },
    });
    const created = await post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, personToken, request);
    expect(created.status).toBe(200);
    onTestFinished(async () => {
      expect((await post(ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, personToken, { tokenId })).status).toBe(200);
    });
    return AccountApiTokensCreateActionOutputV1Schema.parse(created.data).token;
  };
  const [wrappedPat, qualifiedPat, outsiderPat, machineRestrictedPat] = await Promise.all([
    mintReader(owner.auth.token, { includeWrapper: true }), mintReader(owner.auth.token),
    mintReader(outsider.auth.token), mintReader(owner.auth.token, { machineId: checkout.machineId }),
  ]);
  const executeHttp = async (token: string, actionId: string, value: unknown) => {
    const requestId = randomUUID();
    const response = await post(`${EXTERNAL_ACTION_HTTP_PATH_PREFIX_V1}${encodeURIComponent(actionId)}`, token, {
      v: 1, requestId, target: { kind: 'machine', machineId: checkout.machineId }, input: value,
    });
    const parsed = ExternalActionResponseEnvelopeV1Schema.safeParse(response.data);
    const refusal = httpRefusal.safeParse(response.data);
    const execution = parsed.success ? parsed.data.execution : undefined;
    return { status: response.status, execution, response: response.data,
      code: execution?.ok === false ? execution.errorCode : refusal.success ? refusal.data.code ?? refusal.data.error : undefined };
  };
  const invokeDesignHttp = (token: string, localId: string, value: unknown) => executeHttp(token, ACTION_INVOKE_ACTION_ID_V1, {
    action: { pluginId: DESIGN_PLUGIN_ID, localId }, input: value,
  });

  const deniedPath = `${DESIGN_REPO_DIRECTORY}/independent-write/${DESIGN_REPO_MANIFEST}`;
  const independentWrite = await invokeDesignHttp(qualifiedPat, DESIGN_ACTION_IDS.copyToRepo, {
    ref: artifactRef, target: { ...target, path: deniedPath }, title: 'Independent write',
  });
  expect.soft(independentWrite.code).toBe('credential_scope_denied');
  await expect(readFile(join(machine.workspaceDir, deniedPath))).rejects.toMatchObject({ code: 'ENOENT' });

  const http = await Promise.all(discoveredReads.map(async action => {
    const [wrapped, qualified, refused, restricted] = await Promise.all([
      invokeDesignHttp(wrappedPat, action.localId, action.input),
      invokeDesignHttp(qualifiedPat, action.localId, action.input),
      invokeDesignHttp(outsiderPat, action.localId, action.input),
      invokeDesignHttp(machineRestrictedPat, action.localId, action.input),
    ]);
    return { action, wrapped, qualified, refused, restricted };
  }));

  for (const { action, wrapped, qualified, refused, restricted } of http) {
    expect.soft(refused, action.localId)
      .toMatchObject({ status: 200, execution: { ok: false }, code: 'target_not_local' });
    expect(JSON.stringify(refused.response)).not.toContain(marker);
    expect(JSON.stringify(refused.response)).not.toContain(title);
    expect.soft(restricted.code, action.localId).toBe('credential_scope_denied');
    expect.soft(restricted.status === 403 || (restricted.status === 200 && restricted.execution?.ok === false), action.localId).toBe(true);
    expect(JSON.stringify(restricted.response)).not.toContain(marker);
    expect(JSON.stringify(restricted.response)).not.toContain(title);
    for (const [label, result] of [['wrapper in scope', wrapped], ['qualified IDs only', qualified]] as const) {
      expect.soft({ status: result.status, execution: result.execution, code: result.code }, `${action.localId} (${label})`)
        .toMatchObject({ status: 200, execution: { ok: true } });
      if (result.execution?.ok) expect(action.schema.parse(result.execution.result)).toEqual(action.expected);
    }
  }
});
