import { installationKeyPairFixture } from '../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { verifyExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes } from 'node:crypto';
import fastify, { type FastifyRequest } from 'fastify';
import {
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
    ExternalActionExecutionAuthorizationV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import {
  decodeExternalActionHttpBodyV1,
  EXTERNAL_ACTION_HTTP_BODY_HEADER_V1,
  EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { createRequesterEncryptionResolver, requesterActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import { describe, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions';
import { convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1 } from '@happier-dev/protocol/account/encryptionKeyFingerprintV1';
import { createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { createUsageHistoryConversionFixture } from '@happier-dev/protocol/testing/usageHistoryConversionFixture';
import { USAGE_HISTORY_ACTION_IDS } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { UsageAnalyticsQueryBatchRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageSessionEvidenceRequestSchema, USAGE_SESSION_EVIDENCE_PATH } from '@happier-dev/protocol/usage/usageSessionEvidence';
import { SessionSystemRecordStoredUpsertRequestSchema } from '@happier-dev/protocol/sessions/system/records/sessionSystemRecordRoutes';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SessionOwnerMetadataEnvelopeV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { UsageSessionFactRecordV1Schema } from '@happier-dev/protocol/usage/usageWorkEvidence';
import { openSessionStoredContent, resolveCredentialSessionContentCrypto } from '@/session/transport/encryption/sessionEncryptionContext';
import { encodeBase64, encryptLegacy } from '@/api/encryption';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import { createAccountServerActionDeps } from './accountServerActionDeps';

describe('headless Usage History Account transport', () => {
    it.each([
        { placement: 'direct', accountMode: 'plain', sessionMode: 'plain', includeComparison: false },
        { placement: 'session-signed', accountMode: 'plain', sessionMode: 'plain', includeComparison: true },
        { placement: 'session-signed', accountMode: 'e2ee', sessionMode: 'plain', includeComparison: false },
        { placement: 'session-signed', accountMode: 'e2ee', sessionMode: 'e2ee', includeComparison: false },
        { placement: 'direct', accountMode: 'plain', sessionMode: 'plain', includeComparison: false, interruption: 'incomplete transcript' },
        { placement: 'direct', accountMode: 'plain', sessionMode: 'plain', includeComparison: false, interruption: 'bodyless 503' },
        { placement: 'direct', accountMode: 'e2ee', sessionMode: 'e2ee', includeComparison: false, interruption: 'later-page 404' },
    ] as const)('uses $placement requester custody with a $accountMode Account and $sessionMode Session ($interruption)', async testCase => {
        const { placement, accountMode, sessionMode, includeComparison } = testCase;
        const interruption = 'interruption' in testCase ? testCase.interruption : undefined;
        let interrupted = interruption !== undefined;
        const app = fastify();
        const origin = 'http://usage-history-home.test';
        const fixture = createUsageHistoryConversionFixture();
        const requestErrors: unknown[] = [];
        app.setErrorHandler((error, _request, reply) => {
            requestErrors.push(error);
            return reply.code(500).send({ error: 'fixture_request_failed' });
        });
        const token = (sub: string) => `fixture.${Buffer.from(JSON.stringify({ sub })).toString('base64url')}.fixture`;
        const privateMaterial = accountMode === 'e2ee' ? { type: 'legacy' as const, secret: new Uint8Array(32).fill(7) } : null;
        const requester = { token: token('requester'), encryption: privateMaterial };
        const ownerMetadata = SessionOwnerMetadataEnvelopeV1Schema.parse(fixture.session.ownerMetadata);
        if (ownerMetadata.t !== 'plain') throw new Error('Expected plain owner metadata in the shared fixture');
        const session = {
            ...fixture.session,
            encryptionMode: sessionMode,
            ...(privateMaterial ? {
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                    material: privateMaterial,
                    ownerMetadata: ownerMetadata.v,
                    randomBytes,
                }),
                ...(sessionMode === 'e2ee' ? {
                    metadata: encodeBase64(encryptLegacy(JSON.parse(fixture.session.metadata), privateMaterial.secret)),
                } : {}),
            } : {}),
        };
        const contentKeyFingerprint = privateMaterial
            ? convertContentPublicKeyFingerprintToAccountEncryptionMigrateKeyFingerprintV1(createAccountScopedCryptoMaterialSnapshotV1({
                accountEncryptionMode: 'e2ee', material: privateMaterial,
            }).contentPublicKeyFingerprint) : null;
        const installed = { token: token('machine-custodian'), encryption: null };
        const signed = placement === 'session-signed';
        const keys = installationKeyPairFixture();
        const target = { kind: 'machine' as const, machineId: 'machine' };
        const root = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-history', binding: {
            accountId: 'requester', custodianAccountId: 'machine-custodian',
            authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode: accountMode,
            serverIdentityId: 'home', machineId: target.machineId, installationId: 'installation',
            actionId: USAGE_HISTORY_ACTION_IDS.read, requestId: 'history-request',
            requestEnvelopeDigest: 'a'.repeat(43), target,
        } });
        const isCurrent = async () => true;
        // Usage History is admitted through the signed root's requester transport facet alone;
        // it must never reach the projection's Project-row or artifact ports.
        const unconsumed = (): never => { throw new Error('Usage History consumed a requester port it does not own'); };
        const projection = { accountId: 'requester', serverId: 'home', accountEncryptionMode: accountMode, isCurrent,
            projectAccountRowCipher: { seal: unconsumed, open: unconsumed }, readArtifact: async () => unconsumed() };
        Object.defineProperty(projection, requesterActionContext, { value: {
            authorization: root, credentials: requester, serverHttpBaseUrl: origin, isCurrent,
            resolveEncryption: createRequesterEncryptionResolver(requester, 'home', isCurrent),
        } });
        const authority = { ...root, requesterAccountProjection: projection };
        const checkRequester = (request: FastifyRequest) => {
            if (!signed) {
                expect(request.headers.authorization).toBe(`Bearer ${requester.token}`);
                return request.body;
            }
            expect(request.headers.authorization).toBeUndefined();
            const frame = decodeExternalActionHttpBodyV1(request.body);
            if (!frame) throw new Error('Expected the credential transport to frame the proof');
            const method = request.headers[EXTERNAL_ACTION_HTTP_BODY_HEADER_V1] === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1
                ? 'GET' : request.method;
            expect(frame.headers[EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]).toBe(root.token);
            expect(verifyExternalActionMachineRequestV1({
                authorizationToken: root.token, effectActionId: USAGE_HISTORY_ACTION_IDS.read,
                target, installationId: root.binding.installationId, requestId: root.binding.requestId,
                method, path: request.url, body: frame.body,
                signature: String(frame.headers[EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]), publicKey: keys.publicKey,
            })).toBe(true);
            return frame.body;
        };
        const writes: string[] = [];
        let currentnessReads = 0;
        app.route({ method: ['GET', 'POST'], url: '/v1/account/encryption/currentness', handler: async request => {
            checkRequester(request);
            currentnessReads++;
            return createAccountEncryptionCurrentnessFixture({ mode: accountMode, contentKeyFingerprint });
        } });
        let scalarReads = 0;
        let batchReads = 0;
        app.post('/v2/usage/query', async request => {
            scalarReads++;
            checkRequester(request);
            return fixture.accounting;
        });
        app.post('/v2/usage/query-batch', async request => {
            batchReads++;
            const body = UsageAnalyticsQueryBatchRequestSchema.parse(checkRequester(request));
            expect(body.includeContributions).toBe(false);
            expect(body.contributionQueries).toEqual([]);
            expect(body.sessionQueries).toEqual(body.queries);
            return { v: 1, results: body.queries.map(query => ({ query, value: fixture.accounting })) };
        });
        app.get('/v1/sessions/:sessionId/messages', async (request, reply) => {
            checkRequester(request);
            expect(request.query).toMatchObject({ beforeSeq: '1' });
            return reply.code(404).send({ error: 'Session not found' });
        });
        app.post(USAGE_SESSION_EVIDENCE_PATH, async (request, reply) => {
            const input = UsageSessionEvidenceRequestSchema.parse(checkRequester(request));
            if (interrupted && interruption === 'bodyless 503') return reply.code(503).send();
            const response = fixture.evidence(input);
            return { ...response, results: response.results.map(row => row.detail?.status === 200 ? {
                ...row,
                detail: { status: 200, body: { session } },
                ...(interrupted && interruption === 'incomplete transcript' && row.messageEvidence
                    ? { messagesComplete: false } : {}),
                ...(sessionMode === 'e2ee' && row.messagesComplete === true ? {
                    messages: { status: 200, body: interrupted && interruption === 'later-page 404' && privateMaterial
                        ? { messages: [{ id: 'opaque', seq: 1, localId: null, createdAt: 150,
                            content: { t: 'encrypted', c: encodeBase64(encryptLegacy({
                                role: 'user', content: { type: 'text', text: 'fixture' },
                            }, privateMaterial.secret)) } }], hasMore: true, nextBeforeSeq: 1 }
                        : { messages: [], hasMore: false } },
                } : {}),
            } : row) };
        });
        app.put('/v2/sessions/:sessionId/system-records', async request => {
            expect(request.params).toEqual({ sessionId: session.id });
            const value = SessionSystemRecordStoredUpsertRequestSchema.parse(checkRequester(request));
            expect(value.content.t).toBe(sessionMode === 'e2ee' ? 'encrypted' : 'plain');
            if (sessionMode === 'e2ee') {
                expect(value.content).toEqual({ t: 'encrypted', c: expect.any(String) });
                expect(resolveCredentialSessionContentCrypto(installed, session).crypto).toBeNull();
                const { crypto } = resolveCredentialSessionContentCrypto(requester, session);
                if (!crypto) throw new Error('Requester Session crypto unavailable');
                const opened = openSessionStoredContent({ ...crypto, content: value.content });
                const fact = UsageSessionFactRecordV1Schema.parse(opened);
                expect(fact).toMatchObject({ kind: value.address.localId, seq: session.seq });
            }
            writes.push(value.address.localId);
            return { record: { id: 'r', revision: 'ssr1.AAAAAXIAAAAB',
                address: value.address, content: value.content, createdAt: new Date(180).toISOString(),
                updatedAt: new Date(180).toISOString() } };
        });
        const release = installAxiosFastifyAdapter({ app, origin });
        const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(),
            actionAutomations: { select: async () => ({ status: 'ready', subjects: [], before: [], after: [] }), settle: async () => {} },
            ...createAccountServerActionDeps({
            token: (signed ? installed : requester).token, credentials: signed ? installed : requester,
            serverId: 'home', serverIdentityId: 'home', serverHttpBaseUrl: origin,
            externalActionMachineRequestPrivateKey: keys.secretKey, externalActionMachineInstallationId: 'installation',
        }), clientActionExecute: async () => ({ ok: false, errorCode: 'unavailable', error: 'noClient' }) });
        const execute = (sessionId: string) => executor.execute(USAGE_HISTORY_ACTION_IDS.read, {
            query: { ...fixture.query(sessionId), includeComparison,
                ...(interruption === 'incomplete transcript' ? { period: { relative: '7days' } } : {}) },
        }, { surface: interruption === 'incomplete transcript' ? 'cli' : 'agent', serverId: 'home', authority: 'account_automation', bypassApprovals: true,
            ...(signed ? { externalActionExecutionAuthorization: authority, externalActionTarget: target } : {}) });
        try {
            if (interruption === 'incomplete transcript') {
                expect(await execute(session.id)).toEqual({ ok: true, result: { status: 'partial',
                    progress: { selected: 1, notRead: 1, completed: 0, failed: 0 },
                } });
                expect(writes).toEqual([]);
                interrupted = false;
            } else if (interruption) {
                expect(await execute(session.id)).toMatchObject({ ok: true, result: { status: 'partial',
                    errorCode: interruption === 'bodyless 503' ? 'server_error' : 'usage_session_evidence_read_failed',
                    progress: { completed: 0, failed: interruption === 'bodyless 503' ? 0 : 1 },
                } });
                expect(writes).toEqual([]);
                if (interruption === 'bodyless 503') expect(currentnessReads).toBe(0);
                interrupted = false;
            }
            const beforeAdmitted = currentnessReads;
            const result = await execute(session.id);
            expect(batchReads).toBe(interruption ? 2 : 1);
            expect(scalarReads).toBe(0);
            expect(requestErrors).toEqual([]);
            expect(result).toEqual({ ok: true, result: fixture.complete });
            expect(writes).toEqual(fixture.writes);
            expect(currentnessReads).toBe(beforeAdmitted + 1);
            expect(await execute('another-person-session')).toMatchObject({
                ok: true, result: { status: 'partial', errorCode: 'session_access_denied' },
            });
            expect(requestErrors).toEqual([]);
            expect(writes).toEqual(fixture.writes);
            expect(currentnessReads).toBe(beforeAdmitted + 1);
        } finally {
            release();
            await app.close();
        }
    });
});
