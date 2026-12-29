import '../../../../ui/sources/dev/vitestSetup';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import { Server } from 'socket.io';
import tweetnacl from 'tweetnacl';
import { afterEach, describe, expect, it, onTestFailed, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1, computeAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol';
import {
  ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1,
  ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1,
  AccountApiTokensCreateHttpInputV1Schema,
  AccountApiTokensRevokeActionInputV1Schema,
  parseAccountApiTokenCredentialV1,
} from '@happier-dev/protocol/auth/accountApiTokens';
import { ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountSignIns';
import type { AuthTokenProvenanceAny } from '@happier-dev/protocol/auth/authToken';
import { ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { deriveArtifactStoredKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { admitAccountWritePolicy, deriveAccountMachineKeyFromRecoverySecret, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { openApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { PRIVATE_LABEL_RECIPIENT_CENSUS_PATH } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';

import { createAccountTokenForTests } from '../../../../ui/sources/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '../../../../ui/sources/dev/testkit/fixtures/featureFixtures';
import { allowRealServerSocketBoundary, restoreServerAccountForTest } from '../../../../ui/sources/dev/testkit/harness/serverAccountConnectionHarness';
import { reloadConfiguration } from '@/configuration';
import { registerAccountArtifactRoutes, registerActionHttpBodyBoundary } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { writeCredentialsDataKey, writeCredentialsTokenOnly } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import './auth/apiTokens';

// Load the real App graph after the UI test setup, before starting a command's lifetime.
await import('../../../../ui/sources/sync/syncEngine');
const { getStorage } = await import('../../../../ui/sources/sync/domains/state/storage');
const { createDefaultActionExecutor } = await import('../../../../ui/sources/sync/ops/actions/defaultActionExecutor');

const REVOKE_ACTION = 'account.apiTokens.revoke';
const TOKEN_ID = '12345678-1234-4234-8234-123456789abc';
const ACCOUNT_ID = 'token-approval-account';

function makeSignInFixture(sid: string, provenance: AuthTokenProvenanceAny): string {
  return `fixture.${Buffer.from(JSON.stringify({ sub: ACCOUNT_ID, sid, tokenEpoch: 1, provenance })).toString('base64url')}.signature`;
}

describe('original CLI API-token approval', () => {
  afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); });

  it.each([
    { command: 'create', mode: 'plain', profile: 'direct', machineAccess: 'full' },
    { command: 'create', mode: 'plain', profile: 'required', machineAccess: 'full' },
    { command: 'create', mode: 'plain', profile: 'approve', machineAccess: undefined },
    { command: 'create', mode: 'plain', profile: 'approve', machineAccess: 'restricted' },
    { command: 'create', mode: 'plain', profile: 'reject', machineAccess: undefined },
    { command: 'create', mode: 'plain', profile: 'cancel', machineAccess: undefined },
    { command: 'create', mode: 'plain', profile: 'interrupt', machineAccess: undefined },
    { command: 'create', mode: 'plain', profile: 'waived', machineAccess: undefined },
    { command: 'create', mode: 'e2ee', profile: 'approve', machineAccess: undefined },
    { command: 'revoke', mode: 'plain', profile: 'approve', machineAccess: undefined },
    { command: 'revoke', mode: 'plain', profile: 'waived', machineAccess: undefined },
  ] as const)('settles $command with $mode, $profile and $machineAccess', async ({ command, mode, profile, machineAccess }) => {
    if (profile === 'interrupt' && process.platform === 'win32') return;
    const home = await createTempDir('happier-token-approval-');
    const homeId = `srv_token_approval_${command}_${mode}_${profile}_${machineAccess ?? "unbound"}`;
    const env = createEnvKeyScope([
      'HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL',
      'HAPPIER_WEBAPP_URL', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_TOKEN', 'HAPPIER_ACCOUNT_SETTINGS_MODE',
    ]);
    const app = Fastify();
    const sockets = new Server(app.server, { path: '/v1/updates' });
    let appSocket: ReturnType<typeof allowRealServerSocketBoundary> | undefined;
    const cancellation = new AbortController();
    onTestFailed(() => cancellation.abort());
    const requester = makeSignInFixture('terminal-sign-in', { v: 2, kind: 'terminal', authority: 'account_automation',
      evidence: [{ kind: 'home_method', methodId: 'email_password' }] });
    const approver = createAccountTokenForTests(ACCOUNT_ID, { currentAccount: true, signInId: 'app-sign-in' });
    const actionId = command === 'create' ? ACCOUNT_API_TOKENS_CREATE_ACTION_ID_V1 : REVOKE_ACTION;
    const encrypted = mode === 'e2ee';
    const recoverySecret = new Uint8Array(32).fill(17);
    const contentRoot = deriveAccountContentRootV2(recoverySecret);
    const machineKey = deriveAccountMachineKeyFromRecoverySecret(recoverySecret);
    const publicKey = tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey;
    const encryption = encrypted ? { type: 'dataKey' as const, publicKey, machineKey, contentRoot } : null;
    const enrollment = encrypted ? await createFirstAccountPqEnrollmentFromRecoverySecretV1({
      homeId, accountId: ACCOUNT_ID, recoverySecret, randomBytes,
    }) : null;
    const effects: Array<{ command: string; tokenId: string; access?: unknown }> = [];
    const responses: string[] = [];
    const settings = { actionsSettingsV1: { v: 1,
      actions: profile === 'required' ? { [actionId]: { approvalRequiredSurfaces: ['cli'] } } : {},
      ...(profile === 'waived' ? { approvalWaivedSurfaces: { [actionId]: ['cli'] } } : {}) } };
    const children = new Set<ReturnType<typeof startAuth>>();
    function startAuth(argv: readonly string[]) {
      const processHandle = spawn(process.execPath, [
        '--conditions=happier-source',
        '--import', resolve(import.meta.dirname, '../../../../../packages/cli-common/registerSourceRuntime.mjs'),
        resolve(import.meta.dirname, '../../index.ts'), 'auth', ...argv,
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          ...process.env,
          HAPPIER_TOKEN: undefined,
        },
      });
      let stdout = '';
      processHandle.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
      const notice = new Promise<string>(resolveNotice => {
        let buffered = '';
        processHandle.stderr.setEncoding('utf8').on('data', chunk => {
          buffered += chunk;
          const lines = buffered.split('\n');
          buffered = lines.pop() ?? '';
          for (const line of lines) if (line.includes('approval_request_created')) resolveNotice(line);
        });
      });
      const closed = once(processHandle, 'close').then(([code, signal]) => ({
        code, signal, data: stdout.trim().startsWith('{') ? JSON.parse(stdout) : null,
      }));
      return { processHandle, notice, closed };
    }
    function runAuth(argv: readonly string[]) {
      const child = startAuth(argv);
      children.add(child);
      return child;
    }
    let restoredApp: Awaited<ReturnType<typeof restoreServerAccountForTest>> | undefined;
    let registeredOriginSocketId: string | undefined;
    let approval: { artifactId: string; openHeaderVersion: number; published: boolean; readByRequester: boolean } | undefined;
    try {
      // Home confirms the original CLI registration. The restored App decides through the shared Artifact.
      sockets.on('connection', socket => {
        socket.on(SOCKET_RPC_EVENTS.REGISTER, (packet: { method: string }) => {
          if (socket.handshake.auth.token !== requester) return;
          registeredOriginSocketId = socket.id;
          socket.emit(SOCKET_RPC_EVENTS.REGISTERED, packet);
        });
      });
      sockets.on('connection', socket => {
        if (socket.handshake.auth.token !== approver) return;
        socket.on(SOCKET_RPC_EVENTS.CALL, async (packet: { method: string; params: unknown; requestId?: string },
          acknowledge: (result: unknown) => void) => {
          const origin = registeredOriginSocketId ? sockets.sockets.sockets.get(registeredOriginSocketId) : undefined;
          try {
            if (!origin) throw new Error('Requester origin is offline');
            const result = await origin.timeout(10_000).emitWithAck(SOCKET_RPC_EVENTS.REQUEST, {
              ...packet, callerAuthority: 'present_user',
            });
            acknowledge({ ok: true, result });
          } catch {
            acknowledge({ ok: false, error: 'approval_origin_unavailable' });
          }
        });
      });
      app.addHook('onSend', async (request, reply, payload) => {
        if (!approval || request.routeOptions.url !== '/v1/artifacts/:id' || reply.statusCode !== 200
          || (request.params as { id?: string }).id !== approval.artifactId || typeof payload !== 'string') return payload;
        const version = (JSON.parse(payload) as { headerVersion?: number }).headerVersion;
        if (typeof version !== 'number' || version <= approval.openHeaderVersion) return payload;
        if (request.method === 'GET' && request.headers.authorization === `Bearer ${requester}`) {
          approval.readByRequester = true;
        }
        if (request.method !== 'POST' || request.headers.authorization !== `Bearer ${approver}` || approval.published) return payload;
        // Home's successful Artifact mutation publishes this scoped v3 commit hint.
        const wake = UpdateContainerSchema.parse({ id: 'approval-decision', seq: 2, createdAt: 2, body: {
          t: 'account-change', changeKinds: ['artifact'], entityIds: [approval.artifactId],
          artifactKinds: [deriveArtifactStoredKindV1({ kind: APPROVAL_ARTIFACT_KINDS_V1.builtIn })],
        } });
        const requesterSockets = [...sockets.sockets.sockets.values()].filter(
          socket => socket.handshake.auth.token === requester
            && socket.handshake.auth.clientType === 'user-scoped',
        );
        approval.published = requesterSockets.length > 0;
        for (const socket of requesterSockets) socket.emit('update', wake);
        return payload;
      });
      app.addHook('onResponse', async (request, reply) => {
        responses.push(`${request.method} ${request.routeOptions.url} ${reply.statusCode}`);
      });
      registerActionHttpBodyBoundary(app);
      const artifacts = registerAccountArtifactRoutes(app, ACCOUNT_ID, { encryptionMode: mode });
      const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId: homeId } } });
      app.get('/v1/features', async () => features);
      app.get('/v1/features/authenticated', async () => features);
      app.get('/v1/account/profile', async () => ({ id: ACCOUNT_ID }));
      app.post<{ Querystring: { includeCurrentSignInMachineAccess?: string } }>(ACCOUNT_SIGN_INS_LIST_HTTP_PATH_V1, async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${requester}`) return reply.code(403).send({ error: 'present_user_required' });
        return {
          signIns: [], legacySignIns: 'none',
          ...(request.query.includeCurrentSignInMachineAccess === '1' && machineAccess
            ? { currentSignInMachineAccess: machineAccess } : {}),
        };
      });
      app.get('/v2/cursor', async () => ({ cursor: '0' }));
      const fingerprints = {
        signingKeyFingerprint: enrollment ? computeAccountEncryptionMigrateKeyFingerprintV1(
          decodeBase64(enrollment.binding.ed25519Pk, 'base64url')) : null,
        contentKeyFingerprint: encrypted ? computeAccountEncryptionMigrateKeyFingerprintV1(publicKey) : null,
      };
      const publicCurrentness = { mode, version: 1, updatedAt: 1, settingsVersion: 1, ...fingerprints,
        ...(enrollment ? { accountScopedWriteV2At: 1, recipientEnvelopeReadiness: { status: 'available' } }
          : { recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' } }) };
      const currentness = { ...publicCurrentness,
        ...(enrollment ? { signedXWingRecipient: enrollment,
          recipientEd25519Pk: enrollment.binding.ed25519Pk } : {}) };
      sockets.on('connection', socket => {
        if (socket.handshake.auth.token === approver && socket.handshake.auth.clientPurpose === 'sync') {
          socket.emit('update', { id: 'initial-account-currentness', seq: 1, createdAt: 1,
            body: { t: 'update-account', id: ACCOUNT_ID, encryptionCurrentness: publicCurrentness } });
        }
      });
      app.get('/v1/account/encryption', async () => ({ mode, updatedAt: 1 }));
      app.get('/v1/account/encryption/currentness', async () => currentness);
      app.get('/v2/account/settings', async () => ({ version: 1, content: encryption ? {
        t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }),
          kind: 'account_settings', material: encryption, payload: settings, randomBytes }),
      } : { t: 'plain', v: settings } }));
      app.patch('/v1/account/encryption', async request => {
        expect(request.body).toEqual({ operation: 'prepare_pq_enrollment' });
        return { status: 'enrolled', enrollment };
      });
      app.post(PRIVATE_LABEL_RECIPIENT_CENSUS_PATH, async () => ({ contentEncryptionMode: mode,
        recipients: enrollment ? [{ account: { kind: 'account', accountId: ACCOUNT_ID, firstName: null, lastName: null,
          username: null, avatarUrl: null }, readiness: { status: 'available', contentPublicKey: encodeBase64(publicKey),
          contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(publicKey) }, envelopeStatus: 'missing',
          signedXWingRecipient: enrollment, recipientEd25519Pk: enrollment.binding.ed25519Pk }] : [],
      }));
      app.post(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, async (request, reply) => {
        if (request.headers.authorization !== `Bearer ${requester}`) return reply.code(403).send({ error: 'present_user_required' });
        const body = AccountApiTokensCreateHttpInputV1Schema.parse(request.body);
        effects.push({ command: 'create', tokenId: body.tokenId, access: body.encryption?.access });
        return { token: `hap_v1_${body.tokenId}_${'A'.repeat(43)}`, apiToken: {
          tokenId: body.tokenId, label: { content: body.label.content, recipientEnvelope: body.label.recipients[0]?.envelope ?? null },
          displayPrefix: `hap_v1_${body.tokenId.slice(0, 8)}`, createdAt: '2026-09-05T00:00:00Z', lastUsedAt: null,
          expiresAt: null, hasEncryptionAccess: Boolean(body.encryption), hasUnattendedTeamAccess: false,
          grant: API_TOKEN_FULL_GRANT_V1, parentTokenId: null, activeChildCount: 0, embedConfig: null,
        } };
      });
      let tokenLookups = 0;
      app.post(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, async () => {
        tokenLookups++;
        return { tokens: [] };
      });
      app.post(ACCOUNT_API_TOKENS_REVOKE_ALL_HTTP_PATH_V1, async () => ({ revokedCount: 0 }));
      app.post(ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, async (request, reply) => {
        const executor = profile === 'waived' ? requester : approver;
        if (request.headers.authorization !== `Bearer ${executor}`) return reply.code(403).send({ error: 'present_user_required' });
        effects.push({ command: 'revoke', tokenId: AccountApiTokensRevokeActionInputV1Schema.parse(request.body).tokenId });
        return { revoked: true };
      });
      const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
      appSocket = allowRealServerSocketBoundary(endpoint);
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_SERVER_URL: endpoint, HAPPIER_LOCAL_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint, HAPPIER_ACTIVE_SERVER_ID: undefined,
        HAPPIER_TOKEN: undefined, HAPPIER_ACCOUNT_SETTINGS_MODE: 'blocking' });
      reloadConfiguration();
      if (encryption) await writeCredentialsDataKey({ token: requester, publicKey, machineKey, contentRoot });
      else await writeCredentialsTokenOnly({ token: requester });

      const operands = command === 'create'
        ? ['create', '--label', 'fixture-build', ...(encrypted ? ['--encryption'] : [])]
        : ['revoke', TOKEN_ID];
      const cli = runAuth(['api-tokens', ...operands, '--json', ...(profile === 'waived' ? [] : ['--yes'])]);
      const first = await Promise.race([cli.notice.then(notice => ({ notice })), cli.closed.then(exit => ({ exit }))]);
      const asksForCreate = command === 'create' && profile !== 'direct' && profile !== 'waived';
      const asksForRevoke = command === 'revoke' && profile !== 'waived';
      if (asksForCreate || asksForRevoke) {
        expect(effects.length, responses.join('\n')).toBe(0);
        const diagnostic = 'exit' in first ? first.exit.data?.error?.code ?? first.exit.code : 'still waiting';
        if (asksForCreate) {
          expect('notice' in first, String(diagnostic)).toBe(true);
        } else {
          expect('exit' in first, 'Revoke must exit before the App answers').toBe(true);
          if ('exit' in first) expect(first.exit.code, String(diagnostic)).toBe(0);
        }
        const request = 'notice' in first ? JSON.parse(first.notice) : first.exit.data;
        expect(request).toMatchObject({ data: { kind: 'approval_request_created', actionId } });
        if (asksForCreate) expect(request.data.message).toMatch(/keep this command open/i);
        if (profile === 'interrupt') {
          cli.processHandle.kill('SIGINT');
          const exit = await cli.closed;
          expect(exit).toMatchObject({ code: 1, signal: null, data: { ok: false, error: { code: 'cancelled' } } });
          expect(effects).toHaveLength(0);
          return;
        }
        const artifactId = request.data.artifactId;
        const offeredArtifact = artifacts.read(artifactId);
        if (!offeredArtifact) throw new Error('Expected the original CLI to publish its approval request');
        approval = { artifactId, openHeaderVersion: offeredArtifact.headerVersion, published: false, readByRequester: false };
        restoredApp = await restoreServerAccountForTest({
          serverUrl: endpoint,
          serverIdentityId: homeId,
          accountId: ACCOUNT_ID,
          credentials: encryption ? { token: approver, encryption: {
            publicKey: encodeBase64(publicKey), machineKey: encodeBase64(machineKey), contentRoot: encodeBase64(contentRoot),
          } } : { token: approver },
          request: async (url, init) => {
            const { pathname, search } = new URL(String(url));
            const response = await fetch(new URL(pathname + search, endpoint), init);
            return response;
          },
        });
        const storage = getStorage().getState();
        storage.applySettingsForScope({ serverId: restoredApp.serverId, accountId: ACCOUNT_ID }, storage.settings, 0);
        if (asksForCreate && encrypted) {
          const { captureLazyActionAccountContext } = await import('../../../../ui/sources/sync/ops/actions/actionAccountContext');
          const { ApprovalReviewFacts } = await import('../../../../ui/sources/components/approvals/ApprovalReviewFacts');
          const { renderScreen } = await import('../../../../ui/sources/dev/testkit');
          const { preloadTranslations, setPreferredLanguageFromSettings } = await import('../../../../ui/sources/text');
          const { createElement } = await import('react');
          const account = await captureLazyActionAccountContext(restoredApp.serverId);
          try {
            const artifact = await account.fetchArtifact(artifactId, { fresh: true, prepareRecipientKeys: false });
            const approval = typeof artifact?.body === 'string'
              ? approvalArtifactBodyMatchesHeaderV1(artifact.header, artifact.body) : null;
            if (approval?.family !== 'built_in') throw new Error('The App could not open the CLI approval');
            const { request } = approval;
            const { resolveApprovalPresentationInput } = await import('@happier-dev/protocol/actions/actionApprovalPresentation');
            const previewInput = resolveApprovalPresentationInput(request);
            expect(!!previewInput && typeof previewInput === 'object' && !('encryption' in previewInput)).toBe(true);
            for (const language of ['en', 'de'] as const) {
              await preloadTranslations(language);
              setPreferredLanguageFromSettings(language);
              const screen = await renderScreen(createElement(ApprovalReviewFacts, {
                actionId: request.actionId, actionArgs: request.actionArgs, preview: request.preview,
                status: request.status, serverId: restoredApp.serverId, testID: 'encrypted-api-token-review',
              }));
              try {
                await vi.waitFor(() => expect(screen.getTextContent().includes('fixture-build'), language).toBe(true));
                const reviewText = screen.getTextContent();
                expect(reviewText.includes('hap_v1_')).toBe(false);
                expect(reviewText.includes(encodeBase64(publicKey))).toBe(false);
              } finally {
                await screen.unmount();
              }
            }
            expect(tokenLookups).toBe(0);
          } finally {
            setPreferredLanguageFromSettings('en');
            account.dispose();
          }
        }
        const decision = createDefaultActionExecutor({ resolveServerIdForSessionId: () => null });
        const answer = profile === 'reject' ? 'reject' : profile === 'cancel' ? 'cancel' : 'approve';
        const result = await decision.execute('approval.request.decide', { artifactId, decision: answer },
          { surface: 'ui', serverId: restoredApp.serverId, signal: cancellation.signal });
        expect(result.ok, result.ok ? undefined : result.errorCode).toBe(true);
        expect(/hap_v1_[\da-f-]{36}_[\w-]{43}|hapc_[\w-]{40,}/u.test(JSON.stringify(result))).toBe(false);
        const status = answer === 'reject' ? 'rejected' : answer === 'cancel' ? 'canceled'
          : command === 'revoke' ? 'executed' : 'approved';
        expect(result).toMatchObject({ ok: true, result: { status } });
        expect(artifacts.read(artifactId)?.headerVersion).toBeGreaterThan(offeredArtifact.headerVersion);
      }

      const { code, signal, data: result } = await cli.closed;
      if (approval && (profile === 'reject' || profile === 'cancel')) expect(approval.readByRequester, `CLI outcome: ${result?.error?.code ?? code}`).toBe(true);
      if (profile === 'reject' || profile === 'cancel') {
        expect({ code, signal, ok: result?.ok, error: result?.error?.code }).toEqual({
          code: 1, signal: null, ok: false, error: profile === 'reject' ? 'approval_rejected' : 'approval_canceled',
        });
        expect(effects).toHaveLength(0);
        return;
      }
      expect({ code, signal, ok: result?.ok, kind: result?.kind, error: result?.error?.code }, responses.join('\n')).toEqual({
        code: 0, signal: null, ok: true, kind: `auth_api_tokens_${command}`, error: undefined,
      });
      expect(effects).toHaveLength(1);
      if (command === 'revoke') {
        expect(effects[0]).toEqual({ command: 'revoke', tokenId: TOKEN_ID });
        if (profile === 'waived') {
          expect(result.data).toEqual({ revoked: true });
          const neighbors = [
            [['api-tokens', 'list'], { tokens: [] }],
            [['api-tokens', 'revoke-all', '--yes'], { revokedCount: 0 }],
            [['devices', 'sign-out', 'other-sign-in', '--yes'], { kind: 'approval_request_created' }],
          ] as const;
          await Promise.all(neighbors.map(async ([argv, data]) => {
            const exit = await runAuth([...argv, '--json']).closed;
            expect(exit).toMatchObject({ code: 0, signal: null, data: { ok: true, data } });
          }));
        } else expect(result.data).toMatchObject({ kind: 'approval_request_created', actionId });
      } else {
        expect(result.data.apiToken.hasEncryptionAccess).toBe(encrypted);
        expect(result.data.apiToken.tokenId).toBe(effects[0]?.tokenId);
        if (enrollment) {
          const credential = parseAccountApiTokenCredentialV1(result.data.token);
          expect(credential !== null).toBe(true);
          if (!credential) return;
          const wrappingSecret = decodeBase64(credential.wrappingSecret, 'base64url');
          const opened = await openApiTokenEncryptionAccessV2({ wrappingSecret, encryptionAccess: effects[0]?.access,
            context: { accountId: ACCOUNT_ID, serverIdentityId: homeId, tokenId: effects[0]!.tokenId,
              contentPublicKey: encodeBase64(publicKey), accountXWingPublicKey: enrollment.binding.xWingDraft11Pk } });
          expect(Boolean(opened && tweetnacl.verify(opened.contentRoot, contentRoot) && tweetnacl.verify(opened.contentPrivateKey, machineKey))).toBe(true);
          wrappingSecret.fill(0);
          opened?.contentPrivateKey.fill(0);
          opened?.contentRoot.fill(0);
        } else {
          expect(typeof result.data.token === 'string' && result.data.token.startsWith('hap_v1_')).toBe(true);
        }
      }
    } finally {
      cancellation.abort();
      for (const child of children) {
        if (child.processHandle.exitCode === null && child.processHandle.signalCode === null) child.processHandle.kill('SIGKILL');
        await child.closed;
      }
      await restoredApp?.dispose();
      appSocket?.dispose();
      sockets.disconnectSockets(true);
      sockets.engine.close();
      // App background reads can leave the fixture HTTP connection open during disposal.
      app.server.closeAllConnections();
      await app.close();
      env.restore();
      reloadConfiguration();
      await removeTempDir(home);
    }
  }, 60_000);
});
