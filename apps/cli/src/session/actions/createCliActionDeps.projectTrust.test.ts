import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { createCliActionExecutorHarness } from './createCliActionExecutorHarness';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { configuration } from '@/configuration';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';

afterEach(() => vi.restoreAllMocks());
const project = { serverId: 'home', projectId: 'project' };
const value = { project, reviewedEffectDigest: 'reviewed', approvedAtMs: 1 };
const token = `header.${Buffer.from(JSON.stringify({ sub: 'requester' })).toString('base64url')}.signature`;
const context = { surface: 'agent' as const, authority: 'account_automation' as const,
  actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { 'projects.trust.revoke': ['agent'] } }) };
/** A Home without Workflows has no Automations to check. */
const resolveServerFeaturesSnapshot = async () => ({ status: 'ready' as const, provenance: 'authenticated' as const,
  features: FeaturesResponseSchema.parse({ features: {}, capabilities: {} }) });
function executor(credentials = true) {
  return createCliActionExecutorHarness({ token, sessionId: 'cli-global', mode: 'plain', ctx: null,
    serverId: 'home', serverHttpBaseUrl: 'https://home.test', resolveServerFeaturesSnapshot, ...(credentials ? { credentials: { token, encryption: null } } : {}) }).executor;
}
const accountCurrentness = { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 };
function networkBoundary() {
  vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(url).toBe('https://home.test/v1/account/encryption/currentness');
    return { status: 200, data: accountCurrentness };
  });
  return vi.spyOn(axios, 'post').mockImplementation(async (url, body, options) => {
    expect(options?.headers?.Authorization).toBe(`Bearer ${token}`);
    if (url.endsWith('/list?purpose=all')) return { status: 200, data: { rows: [{ project, revision: 3, content: { t: 'plain', v: value } }] } };
    if (url.endsWith('/read')) return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: value } } };
    expect(body).toEqual({ project, expectedRevision: 3, content: null });
    return { status: 200, data: { status: 'updated', revision: 4, cursor: 4 } };
  });
}
describe('Project Trust Actions through requester CLI composition', () => {
  it('lists and forgets portable Trust rows through a different local Home profile while refusing a foreign Home', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-trust-home-'));
    const previous = { settingsFile: configuration.settingsFile, serversDir: configuration.serversDir };
    try {
      Object.assign(configuration, { settingsFile: join(root, 'settings.json'), serversDir: join(root, 'servers') });
      const profile = await addServerProfile({ name: 'local-trust', serverUrl: 'https://home.test', webappUrl: 'https://home.test' });
      const homeId = 'srv_trust_home';
      await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact', descriptor: {
        v: 1, homeServerIdentityId: homeId, canonicalServerUrl: profile.serverUrl, revision: 1,
        endpoints: [{ kind: 'https', url: profile.serverUrl }],
      } });
      const portableProject = { ...project, serverId: homeId };
      const portableValue = { ...value, project: portableProject };
      vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: accountCurrentness });
      const post = vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
        if (url.endsWith('/list?purpose=all')) return { status: 200, data: { rows: [{ project: portableProject, revision: 3, content: { t: 'plain', v: portableValue } }] } };
        if (url.endsWith('/read')) return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: portableValue } } };
        expect(body).toEqual({ project: portableProject, expectedRevision: 3, content: null });
        return { status: 200, data: { status: 'updated', revision: 4, cursor: 4 } };
      });
      const owner = createCliActionExecutorHarness({ token, credentials: { token, encryption: null },
        sessionId: 'cli-global', mode: 'plain', ctx: null, serverId: profile.id,
        serverIdentityId: homeId, serverHttpBaseUrl: profile.serverUrl, resolveServerFeaturesSnapshot }).executor;
      expect(await owner.execute('projects.trust.list', {}, context)).toMatchObject({ ok: true,
        result: { trust: [{ project: portableProject, revision: 3 }] } });
      expect(await owner.execute('projects.trust.revoke', { project: portableProject, expectedRevision: 3, expectedEffectDigest: 'reviewed' }, context))
        .toEqual({ ok: true, result: { project: portableProject, status: 'removed' } });
      post.mockClear();
      expect(await owner.execute('projects.trust.list', { project: { ...portableProject, serverId: 'srv_foreign' } }, context))
        .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
      expect(post).not.toHaveBeenCalled();
    } finally {
      Object.assign(configuration, previous);
      await rm(root, { recursive: true, force: true });
    }
  });
  it('lists the reviewed revision and revokes exactly that effect through the canonical mode-aware client', async () => {
    const post = networkBoundary();
    const owner = executor();
    expect(await owner.execute('projects.trust.list', {}, context)).toEqual({ ok: true, result: { trust: [{ project, revision: 3, value }] } });
    expect(await owner.execute('projects.trust.revoke', { project, expectedRevision: 2, expectedEffectDigest: 'reviewed' }, context))
      .toEqual({ ok: true, result: { project, status: 'conflict' } });
    expect(post.mock.calls.some(([url]) => url.endsWith('/mutate'))).toBe(false);
    expect(await owner.execute('projects.trust.revoke', { project, expectedRevision: 3, expectedEffectDigest: 'reviewed' }, context))
      .toEqual({ ok: true, result: { project, status: 'removed' } });
  });
  it('lists and withdraws a Project with only Workflow approvals using its qualified ID', async () => {
    const post = networkBoundary();
    const workflow = { project, purpose: 'workflows', revision: 3, content: { t: 'plain', v: {
      project, digestsByPath: { '.happier/workflows/suite.yaml': 'a'.repeat(64) },
    } } };
    post.mockImplementation(async (url, body) => {
      if (url.endsWith('/list?purpose=all')) return { status: 200, data: { rows: [workflow] } };
      if (url.endsWith('/read')) return { status: 200, data: { status: 'absent' } };
      expect(body).toEqual({ project, expectedRevision: 'absent', content: null });
      return { status: 200, data: { status: 'updated', revision: 4, cursor: 4 } };
    });
    const owner = executor();
    expect(await owner.execute('projects.trust.list', {}, context)).toEqual({ ok: true, result: { trust: [
      { project, purpose: 'workflows', revision: 3 },
    ] } });
    expect(await owner.execute('projects.trust.revoke', { project }, context))
      .toEqual({ ok: true, result: { project, status: 'removed' } });
  });

  it('refuses missing requester credentials and another Home without reading Trust', async () => {
    const post = networkBoundary();
    expect(await executor(false).execute('projects.trust.list', {}, context)).toMatchObject({ ok: false, errorCode: 'project_trust_access_denied' });
    expect(await executor().execute('projects.trust.list', { project: { ...project, serverId: 'other' } }, context))
      .toMatchObject({ ok: false, errorCode: 'server_scope_mismatch' });
    expect(post).not.toHaveBeenCalled();
  });
  it('reports cancellation after a read without misclassifying it as Trust storage failure', async () => {
    const controller = new AbortController();
    const post = networkBoundary();
    post.mockImplementationOnce(async () => {
      controller.abort();
      return { status: 200, data: { rows: [{ project, revision: 3, content: { t: 'plain', v: value } }] } };
    });
    expect(await executor().execute('projects.trust.list', {}, { ...context, signal: controller.signal }))
      .toMatchObject({ ok: false, errorCode: 'cancelled' });
  });
  it('aborts the in-flight Trust HTTP request when the invocation is cancelled', async () => {
    const controller = new AbortController();
    const post = networkBoundary();
    let requestSignal: AbortSignal | undefined;
    post.mockImplementationOnce(async (_url, _body, options) => {
      requestSignal = options?.signal as AbortSignal | undefined;
      controller.abort();
      if (requestSignal?.aborted) throw Object.assign(new Error('canceled'), { code: 'ERR_CANCELED' });
      return { status: 200, data: { rows: [] } };
    });
    expect(await executor().execute('projects.trust.list', {}, { ...context, signal: controller.signal }))
      .toMatchObject({ ok: false, errorCode: 'cancelled' });
    expect(requestSignal?.aborted).toBe(true);
  });
  it('preserves a confirmed Forget CAS receipt when cancellation arrives after the Account mutation', async () => {
    const controller = new AbortController();
    const post = networkBoundary();
    post.mockImplementation(async (url, body) => {
      if (url.endsWith('/read')) return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: value } } };
      expect(url).toBe('https://home.test/v1/account/project-trust/mutate');
      expect(body).toEqual({ project, expectedRevision: 3, content: null });
      controller.abort();
      return { status: 200, data: { status: 'updated', revision: 4, cursor: 4 } };
    });
    expect(await executor().execute('projects.trust.revoke', { project, expectedRevision: 3, expectedEffectDigest: 'reviewed' }, { ...context, signal: controller.signal }))
      .toEqual({ ok: true, result: { project, status: 'removed' } });
    expect(post.mock.calls.filter(([url]) => url.endsWith('/mutate'))).toHaveLength(1);
  });
  it('keeps a lost Forget receipt unknown after cancellation rather than declaring that no mutation happened', async () => {
    const controller = new AbortController();
    const post = networkBoundary();
    post.mockImplementation(async (url, body) => {
      if (url.endsWith('/read')) return { status: 200, data: { status: 'present', revision: 3, content: { t: 'plain', v: value } } };
      expect(url).toBe('https://home.test/v1/account/project-trust/mutate');
      expect(body).toEqual({ project, expectedRevision: 3, content: null });
      controller.abort();
      throw Object.assign(new Error('Native transport receipt lost'), { config: { headers: { Authorization: 'Bearer private-transport-token' } } });
    });
    const result = await executor().execute('projects.trust.revoke', { project, expectedRevision: 3, expectedEffectDigest: 'reviewed' }, { ...context, signal: controller.signal });
    expect(result).toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
    expect(JSON.stringify(result)).not.toContain('private-transport-token');
    expect(post.mock.calls.filter(([url]) => url.endsWith('/mutate'))).toHaveLength(1);
  });
});
