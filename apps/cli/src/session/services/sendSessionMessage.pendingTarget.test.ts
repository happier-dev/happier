import fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import { normalizeServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { resolveAccountSettingsCachePath, writeAccountSettingsCacheAtomic } from '@/settings/accountSettings/accountSettingsCache';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createAccountEncryptionCurrentnessRequestFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { deriveSessionGitIdentityKeyV1, openSessionGitIdentityV1 } from '@happier-dev/protocol/scm/sessionGitIdentityV1';
import { sendSessionMessage } from './sendSessionMessage';

describe('ordinary Session Send selected pending target', () => {
  it('derives the exact Machine from requester-owned metadata and freezes it into ordinary admission', async () => {
    const app = fastify();
    const sessionId = 'c123456789012345678901234';
    const origin = 'http://requester-send.test';
    const requests: Array<{ targetMachineId?: string; localId?: string }> = [];
    app.addHook('onRequest', async request => {
      expect(request.headers.authorization).toBe('Bearer bob-ordinary');
    });
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null,
      metadata: JSON.stringify({ machineId: 'selected-alice-machine', path: '/workspace', flavor: 'codex' }),
    }) }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { targetMachineId?: string; localId?: string; requestedAction: unknown };
      requests.push(body);
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    try {
      expect(await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials: { token: 'bob-ordinary', encryption: null },
        idOrPrefix: sessionId, message: 'hello', localId: 'selected-input', wait: false, timeoutMs: 1000,
      }))).toMatchObject({ ok: true, localId: 'selected-input' });
      expect(requests).toEqual([expect.objectContaining({ targetMachineId: 'selected-alice-machine', localId: 'selected-input' })]);
      requests.length = 0;
      expect(await runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials: { token: 'bob-ordinary', encryption: null },
        idOrPrefix: sessionId, message: 'hello', targetMachineId: 'wrong-machine',
        localId: 'wrong-input', wait: false, timeoutMs: 1000,
      }))).toMatchObject({ ok: false, admissionResult: { status: 'rejected', code: 'session_input_target_unavailable' } });
      expect(requests).toEqual([]);
    } finally {
      restore();
      await app.close();
    }
  });

  it('brings the sender\u2019s commit name into somebody else\u2019s Session, sealed to its computer, and none into their own', async () => {
    const app = fastify();
    const sessionId = 'c123456789012345678901235';
    const origin = 'http://requester-name.test';
    const host = { installationPrivateKey: new Uint8Array(64).fill(7), homeId: 'home', sessionId };
    const sent: Array<{ sealed?: string; body: string }> = [];
    let share: { accessLevel: 'edit'; canApprovePermissions: boolean } | null = { accessLevel: 'edit', canApprovePermissions: false };
    app.get('/v1/account/encryption/currentness', async () => ({ mode: 'plain', version: 1,
      signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 }));
    app.get('/v2/account/settings', async () => ({ version: 1,
      content: { t: 'plain', v: { scmGitIdentity: { name: 'Bob Guest', email: 'bob@example.test' } } } }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null, share,
      metadata: JSON.stringify({ machineId: 'machine', path: '/workspace', flavor: 'codex', gitIdentityKeyV1: deriveSessionGitIdentityKeyV1(host) }),
    }) }));
    const waiting: Array<{ localId?: string; content: unknown }> = [];
    app.get(`/v2/sessions/${sessionId}/pending`, async () => ({ pending: waiting }));
    app.get(`/v2/sessions/${sessionId}/messages/by-local-id/:localId`, async (_request, reply) => reply.code(404).send({ error: 'Message not found' }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { localId?: string; requestedAction: unknown; content: { v: { meta: { sealedGitIdentityV1?: string } } } };
      waiting.push({ localId: body.localId, content: body.content });
      sent.push({ sealed: body.content.v.meta.sealedGitIdentityV1, body: JSON.stringify(body) });
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const send = (localId: string) => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({
      credentials: { token: `x.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.y`, encryption: null }, idOrPrefix: sessionId, message: 'commit this', localId,
      explicitMessageSend: true, executionAuthority: 'present_user', wait: false, timeoutMs: 1000 }));
    try {
      expect(await send('guest-input')).toMatchObject({ ok: true });
      waiting.splice(1);
      expect(await send('guest-input')).toMatchObject({ ok: true });
      expect(sent[1]!.sealed).toBe(sent[0]!.sealed);
      waiting.length = 0;
      expect(await send('guest-input')).toMatchObject({ ok: true });
      expect(sent[2]!.sealed).not.toBe(sent[0]!.sealed);
      share = null;
      expect(await send('own-input')).toMatchObject({ ok: true });
      expect(openSessionGitIdentityV1({ ...host, accountId: 'bob', messageId: 'guest-input', sealed: sent[0]!.sealed! }))
        .toEqual({ name: 'Bob Guest', email: 'bob@example.test' });
      expect(sent[0]!.body).not.toContain('bob@example.test');
      expect(sent[3]!.sealed).toBeUndefined();
    } finally {
      restore();
      await app.close();
    }
  });

  it('brings no commit name that its person has removed, though this computer still has saved Settings with it', async () => {
    const app = fastify();
    const sessionId = 'c123456789012345678901236';
    const origin = normalizeServerHttpBaseUrl(configuration.apiServerUrl);
    const token = `x.${Buffer.from(JSON.stringify({ sub: 'bob' })).toString('base64url')}.y`;
    const secret = new Uint8Array(32).fill(1);
    const credentials = { token, encryption: { type: 'legacy' as const, secret } };
    const seal = (payload: Record<string, unknown>) => ({ t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
      writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
      material: { type: 'legacy', secret }, payload, randomBytes: length => new Uint8Array(length).fill(1) }) });
    const named = { scmGitIdentity: { name: 'Bob Guest', email: 'bob@example.test' } };
    let homeSettings: Record<string, unknown> = named;
    const sent: Array<string | undefined> = [];
    const currentness = createAccountEncryptionCurrentnessRequestFixture(credentials);
    app.get('/v1/account/encryption/currentness', async () => (await currentness()).data);
    app.get('/v2/account/settings', async () => ({ version: 2, content: seal(homeSettings) }));
    app.get(`/v2/sessions/${sessionId}`, async () => ({ session: createSessionRecordFixture({
      id: sessionId, active: true, encryptionMode: 'plain', dataEncryptionKey: null, share: { accessLevel: 'edit', canApprovePermissions: false },
      metadata: JSON.stringify({ machineId: 'machine', path: '/workspace', flavor: 'codex',
        gitIdentityKeyV1: deriveSessionGitIdentityKeyV1({ installationPrivateKey: new Uint8Array(64).fill(7), homeId: 'home', sessionId }) }),
    }) }));
    app.post(`/v2/sessions/${sessionId}/pending`, async request => {
      const body = request.body as { localId?: string; requestedAction: unknown; content: { v: { meta: { sealedGitIdentityV1?: string } } } };
      sent.push(body.content.v.meta.sealedGitIdentityV1);
      return { didWrite: true, pending: { localId: body.localId }, requestedAction: body.requestedAction };
    });
    await app.ready();
    const restore = installAxiosFastifyAdapter({ app, origin });
    const send = () => runWithServerHttpBaseUrl(origin, () => sendSessionMessage({ credentials, idOrPrefix: sessionId, message: 'commit this',
      explicitMessageSend: true, executionAuthority: 'present_user', wait: false, timeoutMs: 1000 }));
    try {
      await writeAccountSettingsCacheAtomic(resolveAccountSettingsCachePath(credentials),
        { version: 2, cachedAt: Date.now(), settingsContent: seal(named), settingsVersion: 1 });
      expect(await send()).toMatchObject({ ok: true });
      homeSettings = {};
      expect(await send()).toMatchObject({ ok: true });
      expect(sent).toEqual([expect.any(String), undefined]);
    } finally {
      restore();
      await app.close();
    }
  });
});
