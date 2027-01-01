import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { DeploymentTargetRoleResultV1ProtocolSchema } from '@happier-dev/plugin-sdk';
import * as entry from '../index.js';

const account = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'connected-project-pat' };
const manifestFingerprint = 'sha256:' + 'a'.repeat(64);
const input = { v: 1, serverId: 'home', environmentId: 'environment', expectedRevision: 1, credentialRef: account,
  credentialPrincipal: { kind: 'account', accountId: 'owner', purpose: { consumer: { pluginId: 'happier.deploy.vercel',
    localId: 'deploy-upload-v1' }, purpose: 'deploy.manage' }, target: { kind: 'account', account } },
  providerIdentity: { providerAccountId: 'team_exact', providerResourceId: 'prj_exact', providerEnvironment: 'production' },
  providerEnvironment: { kind: 'native', selection: { kind: 'production' } }, repositoryAccess: { status: 'needsGitAccess',
    repository: { kind: 'gitlab', deployment: 'https://gitlab.com', repository: 'example/app' } },
  preparedNative: { projectName: 'example' }, targetLinkId: 'link', expectedTargetLinkRevision: 1,
  deploymentId: 'receipt', expectedDeploymentRevision: 1, actionOperationId: 'operation', sourceMethod: 'upload',
  sourceIntent: { kind: 'repository', projectSourceId: 'source', sourceRevision: 1, sha: 'a'.repeat(40),
    compose: { path: 'compose.yaml', profiles: [], services: [] } } };

async function fixture(effect?: (request: HttpRequest, controller: AbortController) => void | Promise<void>,
  deployments: readonly unknown[] = [{ uid: 'dpl_first', target: 'production' }],
  answer?: (request: HttpRequest) => unknown) {
  const root = await mkdtemp(join(tmpdir(), 'vercel-upload-'));
  const sourceRoot = join(root, 'approved');
  await mkdir(join(sourceRoot, 'public'), { recursive: true });
  await writeFile(join(sourceRoot, 'package.json'), '{"scripts":{"build":"remote-only"}}');
  await writeFile(join(sourceRoot, 'public', 'binary.bin'), Uint8Array.from([0, 255, 128, 13, 10]));
  await writeFile(join(sourceRoot, 'build.sh'), '#!/bin/sh\necho approved\n');
  await chmod(join(sourceRoot, 'build.sh'), 0o755);
  await mkdir(join(root, 'caller-worktree'));
  await writeFile(join(root, 'caller-worktree', 'package.json'), 'dirty caller bytes');
  const controller = new AbortController();
  const requests: HttpRequest[] = [];
  const commit = vi.fn(async () => undefined);
  const abort = vi.fn(async () => undefined);
  const materialize = vi.fn(async () => ({ environmentId: input.environmentId, environmentInstanceId: 'instance',
    deploymentId: input.deploymentId, machineId: 'controller', installationId: 'installation',
    rootPath: sourceRoot, manifestFingerprint: manifestFingerprint, assertCurrent: async () => undefined, commit, abort }));
  const http = createPluginHttpFixture({ async request(request, options) {
    expect(options?.signal).toBeInstanceOf(AbortSignal);
    requests.push(request);
    await effect?.(request, controller);
    const path = new URL(request.url).pathname;
    return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(
      answer?.(request) ?? (path === '/v7/deployments' ? { deployments }
        : path === '/v9/projects/prj_exact' ? { id: 'prj_exact', accountId: 'team_exact',
          targets: { production: { id: 'dpl_exact', aliasAssigned: true } } }
        : request.method === 'GET' ? { id: 'dpl_exact', readyState: 'READY' }
          : path === '/v2/files' ? {}
          : { id: 'dpl_exact', projectId: 'prj_exact', readyState: 'BUILDING' }))) };
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry,
    services: { http, deploymentSource: { materialize } } });
  return { root, sourceRoot, requests, materialize, commit, abort, controller, kit,
    invoke: (extra = {}) => kit.invokeAction('deploy-upload-v1', { ...input, ...extra }, { signal: controller.signal }),
    async dispose() { await kit.dispose(); await rm(root, { recursive: true, force: true }); } };
}

describe('Vercel activated controller upload', () => {
  it('settles a ready production upload when automatic domain assignment is disabled', async () => {
    const h = await fixture(undefined, undefined, request => {
      const { pathname } = new URL(request.url);
      if (pathname === '/v9/projects/prj_exact') return {
        id: 'prj_exact', accountId: 'team_exact', autoAssignCustomDomains: false,
        targets: { production: { id: 'dpl_prior', aliasAssigned: true, alias: ['example.vercel.app'] } },
      };
      if (pathname === '/v13/deployments') return {
        id: 'dpl_exact', projectId: 'prj_exact', target: 'production', readyState: 'READY', aliasAssigned: false,
      };
    });
    try {
      const result = DeploymentTargetRoleResultV1ProtocolSchema.parse(await h.invoke());
      expect(result).toMatchObject({ state: 'failed', providerDeploymentId: 'dpl_exact',
        failureCause: { errorCode: 'vercel_auto_assign_custom_domains_disabled' } });
      expect(result.urls).toBeUndefined();
      expect(result.builtInUrls).toBeUndefined();
      expect(h.requests.filter(request => request.method === 'GET').map(request => {
        const url = new URL(request.url);
        return [url.pathname, url.searchParams.get('rollbackInfo')];
      })).toEqual([['/v9/projects/prj_exact', 'true'], ['/v9/projects/prj_exact', 'true']]);
      expect(h.requests.some(request => request.method === 'POST' && request.url.includes('/promote/'))).toBe(false);
    } finally { await h.dispose(); }
  });

  it.each(['upload', 'gitIntegration'] as const)('moves the production address after rollback for %s', async method => {
    let building = false;
    let promotionRequested = false;
    let productionId = 'dpl_rollback';
    const native = { id: 'dpl_exact', projectId: 'prj_exact', target: 'production', readyState: 'READY' };
    const h = await fixture(undefined, undefined, request => {
      const url = new URL(request.url);
      if (url.pathname === '/v9/projects/prj_exact') return {
        id: 'prj_exact', accountId: 'team_exact', autoAssignCustomDomains: false,
        lastAliasRequest: url.searchParams.get('rollbackInfo') !== 'true' ? null
          : promotionRequested ? { type: 'promote', toDeploymentId: 'dpl_exact', jobStatus: 'in-progress' }
            : { type: 'rollback', toDeploymentId: 'dpl_rollback', jobStatus: 'succeeded' },
        targets: { production: { id: productionId, aliasAssigned: true, alias: ['example.vercel.app'] } },
      };
      if (url.pathname === '/v10/projects/prj_exact/promote/dpl_exact') {
        expect(request.method).toBe('POST');
        expect(building).toBe(false);
        promotionRequested = true;
        return {};
      }
      if (url.pathname === '/v13/deployments' && request.method === 'POST') {
        building = true;
        return { ...native, readyState: 'BUILDING' };
      }
      if (url.pathname === '/v13/deployments/dpl_exact') {
        building = false;
        return native;
      }
    });
    try {
      const { sourceMethod, sourceIntent, ...selection } = input;
      const observe = () => h.kit.invokeAction('observe', { ...selection, providerDeploymentId: 'dpl_exact' });
      await expect(observe()).resolves.toMatchObject({ state: 'running' });
      expect(promotionRequested).toBe(false);
      const outcome = await (method === sourceMethod ? h.invoke() : h.kit.invokeAction('deploy', {
        ...selection, sourceIntent, sourceMethod: method, repositoryAccess: { ...input.repositoryAccess, status: 'ready' },
        preparedNative: { ...input.preparedNative, gitSource: { type: 'github', repoId: '123' } },
      }));
      expect(promotionRequested).toBe(true);
      expect(outcome).toMatchObject({ state: 'running', providerDeploymentId: 'dpl_exact' });
      productionId = 'dpl_exact';
      await expect(observe()).resolves.toMatchObject({ state: 'succeeded', providerDeploymentId: 'dpl_exact' });
      expect(h.requests.filter(request => request.method === 'POST' && request.url.includes('/promote/'))).toHaveLength(1);
    } finally { await h.dispose(); }
  });

  it('inspects a folder upload without a repository or provider Git access and links its exact project', async () => {
    const requests: HttpRequest[] = [];
    const http = createPluginHttpFixture({ async request(request) {
      requests.push(request);
      return { status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify({
        id: 'prj_exact', accountId: 'team_exact', name: 'example',
        link: { type: 'github', org: 'other', repo: 'repository', repoId: 123 },
      })) };
    } });
    const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http } });
    try {
      const { sourceIntent, deploymentId, expectedDeploymentRevision, actionOperationId, targetLinkId,
        expectedTargetLinkRevision, ...selection } = input;
      const prepared = await kit.invokeAction('targets-inspect-v1', {
        ...selection,
      });
      expect(prepared).toMatchObject({ sourceMethod: 'upload', providerIdentity: input.providerIdentity, preparedNative: { projectName: 'example', reviewNotice: expect.stringContaining('Vercel builds uploaded source remotely') } });
      expect(prepared).not.toHaveProperty('repositoryAccess');
      if (!prepared || typeof prepared !== 'object' || Array.isArray(prepared)) throw new Error('Expected prepared project');
      const { sourceMethod, ...linkInput } = selection;
      const { repositoryAccess, ...withoutGitObservation } = linkInput;
      expect(await kit.invokeAction('project-link', { ...withoutGitObservation, ...prepared })).toEqual(prepared);
      expect(requests.map(request => [request.method, new URL(request.url).pathname])).toEqual([['GET', '/v9/projects/prj_exact']]);
    } finally { await kit.dispose(); }
  });

  it('publishes the admitted folder files without Git metadata', async () => {
    const h = await fixture();
    try {
      const result = await h.invoke({ sourceIntent: { kind: 'folder', workspaceId: 'ws',
        manifestFingerprint: manifestFingerprint, fileCount: 3, totalBytes: 78, excludedPaths: [] } });
      expect(result).toMatchObject({ providerDeploymentId: 'dpl_exact',
        uploadProvenance: { sourceManifestFingerprint: manifestFingerprint } });
      const request = h.requests.find(request => new URL(request.url).pathname === '/v13/deployments')!;
      const body = JSON.parse(new TextDecoder().decode(request.body));
      expect(body.files.map((file: { file: string }) => file.file)).toEqual(['build.sh', 'package.json', 'public/binary.bin']);
      expect(body).not.toHaveProperty('gitMetadata');
    } finally { await h.dispose(); }
  });

  it('uploads the admitted exact source bytes without a Git grant or controller build and returns remote build progress', async () => {
    const h = await fixture();
    try {
      expect(entry.manifest.contributes.deploymentTargets?.[0]).toMatchObject({ actions: { uploadDeploy: 'deploy-upload-v1' } });
      const declaration = entry.manifest.contributes.actions?.find(action => action.id === 'deploy-upload-v1');
      expect(declaration?.execution).toMatchObject({ target: 'daemon' });
      await writeFile(join(h.sourceRoot, 'public', 'build-copy.sh'), await readFile(join(h.sourceRoot, 'build.sh')));
      await chmod(join(h.sourceRoot, 'public', 'build-copy.sh'), 0o644);
      const outcome = await h.invoke();
      expect(DeploymentTargetRoleResultV1ProtocolSchema.parse(outcome)).toMatchObject({ state: 'running', providerDeploymentId: 'dpl_exact',
        uploadProvenance: { sourceManifestFingerprint: manifestFingerprint, build: { location: 'provider' } } });
      expect(h.materialize).toHaveBeenCalledExactlyOnceWith({ environmentId: 'environment', deploymentId: 'receipt' }, { signal: expect.any(AbortSignal) });
      const creation = h.requests.find(request => new URL(request.url).pathname === '/v13/deployments');
      expect(creation).toBeDefined();
      const payload = JSON.parse(new TextDecoder().decode(creation?.body));
      expect(payload).toMatchObject({ name: 'example', project: 'prj_exact', target: 'production',
        gitMetadata: { commitSha: input.sourceIntent.sha }, meta: { happierDeploymentOperationId: input.actionOperationId } });
      expect(payload).not.toHaveProperty('gitSource');
      expect(payload.files.map((file: { file: string }) => file.file).sort()).toEqual(['build.sh', 'package.json', 'public/binary.bin', 'public/build-copy.sh']);
      for (const file of payload.files) {
        const bytes = await readFile(join(h.sourceRoot, file.file));
        expect(file.sha).toBe(createHash('sha1').update(bytes).digest('hex'));
        const uploaded = h.requests.find(request => request.headers?.['x-vercel-digest'] === file.sha);
        expect(uploaded?.body).toEqual(new Uint8Array(bytes));
        expect(uploaded?.headers?.['content-length']).toBe(String(bytes.length));
      }
      expect(payload.files.find((file: { file: string }) => file.file === 'build.sh').mode & 0o111).toBe(0o111);
      const script = payload.files.find((file: { file: string }) => file.file === 'build.sh');
      const copy = payload.files.find((file: { file: string }) => file.file === 'public/build-copy.sh');
      expect(copy).toMatchObject({ sha: script.sha, size: script.size });
      expect(copy.mode & 0o111).toBe(0);
      expect(h.requests.filter(request => request.headers?.['x-vercel-digest'] === script.sha)).toHaveLength(1);
      expect(h.requests).toHaveLength(5); // Three file bodies, one project read, and one deployment create.
      expect(h.requests.every(request => request.credentialBinding?.kind === 'connectedAccountPurpose'
        && request.credentialBinding.purpose === 'deploy.manage' && request.credentialBinding.origin === 'https://api.vercel.com'
        && request.credentialBinding.method === request.method && new URL(request.url).searchParams.get('teamId') === 'team_exact')).toBe(true);
      expect(h.commit).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it('recovers an existing provider deployment without materializing source or replaying upload', async () => {
    const h = await fixture();
    try {
      expect(await h.invoke({ providerDeploymentId: 'dpl_exact' })).toMatchObject({ state: 'succeeded', providerDeploymentId: 'dpl_exact' });
      expect(h.requests.map(request => request.method)).toEqual(['GET', 'GET']);
      expect(h.materialize).not.toHaveBeenCalled();
      expect(h.commit).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it('overlaps unique file uploads within Vercel’s 50-request window before creating the deployment', async () => {
    let releaseUploads!: () => void;
    const holdUploads = new Promise<void>(resolve => { releaseUploads = resolve; });
    let active = 0;
    let peak = 0;
    let completed = 0;
    const h = await fixture(async request => {
      if (request.method === 'GET') return;
      if (new URL(request.url).pathname === '/v13/deployments') {
        expect(completed).toBe(53);
        return;
      }
      peak = Math.max(peak, ++active);
      await holdUploads;
      active--;
      completed++;
    });
    try {
      await Promise.all(Array.from({ length: 50 }, (_, index) =>
        writeFile(join(h.sourceRoot, 'public', `page-${index}.txt`), `page ${index}`)));
      const deployment = h.invoke();
      try {
        await vi.waitFor(() => expect(peak).toBe(50));
        expect(h.requests).toHaveLength(50);
      } finally {
        releaseUploads();
        await deployment;
      }
      expect(peak).toBe(50);
      expect(h.requests).toHaveLength(55);
    } finally { await h.dispose(); }
  });

  it('uploads symlink text and mode rather than dereferencing source links', async () => {
    const h = await fixture();
    try {
      await symlink('../build.sh', join(h.sourceRoot, 'public', 'build-link'));
      await h.invoke();
      const creation = h.requests.find(request => new URL(request.url).pathname === '/v13/deployments');
      const payload = JSON.parse(new TextDecoder().decode(creation?.body));
      const file = payload.files.find((file: { file: string }) => file.file === 'public/build-link');
      expect(file.mode & 0o170000).toBe(0o120000);
      expect(h.requests.find(request => request.headers?.['x-vercel-digest'] === file.sha)?.body)
        .toEqual(new TextEncoder().encode('../build.sh'));
    } finally { await h.dispose(); }
  });

  it('refuses a first Preview before materializing or uploading the approved source', async () => {
    const h = await fixture(undefined, []);
    try {
      await expect(h.invoke({ providerIdentity: { ...input.providerIdentity, providerEnvironment: 'preview:"feature/exact"' },
        providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feature/exact' } } }))
        .rejects.toMatchObject({ code: 'unsupported_action', retryable: false, details: { reason: 'preview_requires_first_production' } });
      expect(h.requests.map(r => [r.method, new URL(r.url).pathname])).toEqual([['GET', '/v7/deployments']]);
      expect(h.materialize).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it('preserves the admitted branch when uploading a branch-specific preview', async () => {
    const h = await fixture();
    try {
      await h.invoke({ providerIdentity: { ...input.providerIdentity, providerEnvironment: 'preview:feature/exact' },
        providerEnvironment: { kind: 'native', selection: { kind: 'preview', gitBranch: 'feature/exact' } } });
      const creation = h.requests.find(request => new URL(request.url).pathname === '/v13/deployments');
      const payload = JSON.parse(new TextDecoder().decode(creation?.body));
      expect(payload.gitMetadata).toEqual({ commitSha: input.sourceIntent.sha, commitRef: 'feature/exact' });
      expect(payload).not.toHaveProperty('gitSource');
      expect(payload).not.toHaveProperty('target');
    } finally { await h.dispose(); }
  });

  it.each(['file', 'create', 'cancel'] as const)('never commits scratch or replays an uncertain %s request', async phase => {
    const h = await fixture((request, controller) => {
      const creating = new URL(request.url).pathname === '/v13/deployments';
      if (phase === 'cancel' && !creating) { controller.abort(); throw controller.signal.reason; }
      if (phase === 'file' && !creating || phase === 'create' && creating) throw new Error('private transport detail');
    });
    try {
      await expect(h.invoke()).rejects.toMatchObject({ code: phase === 'create' ? 'outcome_unknown'
        : phase === 'cancel' ? 'plugin_action_aborted' : 'provider_request_failed' });
      expect(h.requests.filter(request => new URL(request.url).pathname === '/v13/deployments')).toHaveLength(phase === 'create' ? 1 : 0);
      expect(h.commit).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });

  it('excludes committed local credential files while retaining application build configuration', async () => {
    const h = await fixture();
    try {
      await writeFile(join(h.sourceRoot, '.env'), 'DATABASE_PASSWORD=private-source-secret');
      await writeFile(join(h.sourceRoot, '.npmrc'), '//registry.npmjs.org/:_authToken=private-registry-token');
      await mkdir(join(h.sourceRoot, '.vercel'));
      await writeFile(join(h.sourceRoot, '.vercel', 'auth.json'), '{"token":"private-vercel-token"}');
      await writeFile(join(h.sourceRoot, 'vercel.json'), '{"buildCommand":"npm run build"}');
      await writeFile(join(h.sourceRoot, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}');
      await h.invoke();
      const bodies = h.requests.map(request => new TextDecoder().decode(request.body)).join('\n');
      expect(bodies).not.toContain('private-source-secret');
      expect(bodies).not.toContain('private-registry-token');
      expect(bodies).not.toContain('private-vercel-token');
      const creation = h.requests.find(request => new URL(request.url).pathname === '/v13/deployments');
      const payload = JSON.parse(new TextDecoder().decode(creation?.body));
      expect(payload.files.map((file: { file: string }) => file.file)).toEqual(expect.arrayContaining(['vercel.json', 'tsconfig.json', 'package.json']));
      expect(payload.files.map((file: { file: string }) => file.file)).not.toEqual(expect.arrayContaining(['.env', '.npmrc', '.vercel/auth.json']));
      expect(h.commit).not.toHaveBeenCalled();
    } finally { await h.dispose(); }
  });
});
