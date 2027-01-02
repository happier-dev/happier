import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { SESSION_TRANSCRIPT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 } from '@happier-dev/protocol/connect/configurationActionIdsV1';
import { CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION, buildAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';

import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { auth } from '@/app/auth/auth';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { preparePlainAccountApiTokenLabel } from '@/testkit/privateLabelFixture';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { registerSessionTurnMutationRoute } from './registerSessionTurnMutationRoute';

const connectedService = { serviceId: 'happier.agent.codex/openai-codex', profileId: 'private-profile', groupId: 'private-pool' };
const issue = {
    v: 1, scope: 'primary_session', status: 'failed', code: 'usage_limit', source: 'usage_limit', occurredAt: 200,
    usageLimit: { v: 1, resetAtMs: 1000, retryAfterMs: null, quotaScope: 'account', recoverability: 'manual', connectedService },
};
const turnId = 'failed-turn';

async function createFixture() {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}',
        encryptionMode: 'plain', seq: 4, latestTurnId: turnId, latestTurnStatus: 'failed' } });
    await db.sessionTurn.create({ data: {
        sessionId: session.id, turnId, status: 'failed', startedAt: 100n, updatedAt: 200n, terminalAt: 200n,
        lastRuntimeIssueJson: JSON.stringify(issue),
        transcriptAnchorsJson: JSON.stringify({ userMessageSeqs: [4], startSeqInclusive: 4, endSeqInclusive: 4 }),
        transcriptAnchorProjectionVersion: 1, transcriptAnchorMinSeq: 4, transcriptAnchorMaxSeq: 4,
    } });
    await db.sessionMessage.create({ data: {
        sessionId: session.id, seq: 4, messageRole: 'user', localId: 'original-input', turnStartWitnessId: turnId,
        content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Question' } } },
        inputAdmissionReceipt: { v: 1, issuer: 'authenticatedMachine' },
    } });
    return { accountId: account.id, sessionId: session.id };
}

async function tokenParameters(accountId: string) {
    return { accountId, tokenId: randomUUID(), label: await preparePlainAccountApiTokenLabel(accountId, 'Turn reader') };
}

function createApp() {
    const app = Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerSessionTurnMutationRoute(app);
    registerSessionMessageRoutes(app);
    return app;
}

function headers(token: string) {
    return {
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
        authorization: `Bearer ${token}`,
    };
}

describe('connected-account visibility on authenticated Turn reads', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-turn-account-visibility-', initAuth: true, initEncrypt: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
        });
    }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    it('shows the same failure on the Embed visitor Turn list and transcript snapshot', async () => {
        const { accountId, sessionId } = await createFixture();
        const grant = { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_TRANSCRIPT_GET_ACTION_ID_V1] },
            targets: { sessions: [sessionId], machines: [] } };
        const parent = await auth.createApiToken({ ...await tokenParameters(accountId), grant, embedConfig: {
            v: 1, ui: { attachments: false }, newChat: null, organization: { folderId: null, tagIds: [] }, style: null,
        } });
        const visitor = await auth.createApiToken({ ...await tokenParameters(accountId), grant,
            parentTokenId: parent.tokenId, expiresAt: new Date(Date.now() + 600_000) });
        const app = createApp();
        try {
            const base = `/v1/sessions/${sessionId}`;
            const requestHeaders = headers(visitor.token);
            const list = await app.inject({ method: 'GET', url: `${base}/turns`, headers: requestHeaders });
            const snapshot = await app.inject({ method: 'GET', url: `${base}/messages?afterSeq=0&projection=externalShareableV1`, headers: requestHeaders });
            expect(list.statusCode, list.body).toBe(200);
            expect(snapshot.statusCode, snapshot.body).toBe(200);
            const turns = list.json<{ turns: SessionTurnV1[] }>().turns;
            expect(turns).toMatchObject([{ turnId, turnNumber: 1, status: 'failed',
                lastRuntimeIssue: { code: 'answer_failed_for_now', occurredAt: issue.occurredAt } }]);
            expect(snapshot.json().externalShareableSnapshot.turns).toEqual(turns.map(({ turnNumber: _number, ...turn }) => turn));
            expect(list.body).not.toContain(connectedService.profileId);
            expect(list.body).not.toContain(connectedService.groupId);
            expect(snapshot.body).not.toContain(connectedService.profileId);
            expect(snapshot.body).not.toContain(connectedService.groupId);
        } finally { await app.close(); }
    });

    it('keeps owner transcript access with or without a grant to read connected accounts', async () => {
        const { accountId, sessionId } = await createFixture();
        const transcript = await auth.createApiToken({ ...await tokenParameters(accountId),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [SESSION_TRANSCRIPT_GET_ACTION_ID_V1] },
                targets: { sessions: [sessionId], machines: [] } } });
        const full = await auth.createApiToken({ ...await tokenParameters(accountId), grant: API_TOKEN_FULL_GRANT_V1 });
        const accountReader = await auth.createApiToken({ ...await tokenParameters(accountId),
            grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [],
                ids: [SESSION_TRANSCRIPT_GET_ACTION_ID_V1, CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1] } } });
        const app = createApp();
        try {
            const readTurn = async (token: string) => {
                const response = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/turns`, headers: headers(token) });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ sessionId, latestTurnId: turnId, turns: [{ turnId, status: 'failed',
                    lastRuntimeIssue: { code: issue.code, occurredAt: issue.occurredAt } }] });
                return response.json().turns[0].lastRuntimeIssue.usageLimit.connectedService;
            };
            expect(await readTurn(full.token)).toEqual(connectedService);
            expect(await readTurn(accountReader.token)).toEqual(connectedService);
            const reduced = { serviceId: connectedService.serviceId, profileId: null, groupId: null };
            expect(await readTurn(transcript.token)).toEqual(reduced);
            const message = await app.inject({ method: 'GET', url: `/v2/sessions/${sessionId}/messages/by-local-id/original-input`,
                headers: headers(transcript.token) });
            expect(message.statusCode, message.body).toBe(200);
            expect(message.json().message.turn).toMatchObject({ turnId, status: 'failed',
                lastRuntimeIssue: { code: issue.code, occurredAt: issue.occurredAt, usageLimit: { connectedService: reduced } } });
            const snapshot = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/messages?afterSeq=0&projection=externalShareableV1`,
                headers: headers(transcript.token) });
            expect(snapshot.statusCode, snapshot.body).toBe(200);
            expect(snapshot.json().externalShareableSnapshot.turns).toMatchObject([{ turnId, status: 'failed',
                lastRuntimeIssue: { code: issue.code, occurredAt: issue.occurredAt, usageLimit: { connectedService: reduced } } }]);
        } finally { await app.close(); }
    });
});
