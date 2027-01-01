import { createHash, randomBytes, randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol';
import { bindContextualActionToolInput } from '@happier-dev/protocol/actions/actionToolContext';
import { REVIEW_COMMENT_ACTION_VOICE_EXAMPLES } from '@happier-dev/protocol/actions/specs/reviewComments';
import { admitAccountWritePolicy, createAccountScopedCryptoMaterialSnapshotV1 } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { stringifyReviewCommentPrincipalCanonicalJsonV1, type ReviewCommentPrincipalHeaderV1 } from '@happier-dev/protocol/reviews/comments/actions';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerAccountEncryptionRoutes } from '@/app/api/routes/account/registerAccountEncryptionRoutes';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createTrustedMachineInstallation } from '@/testkit/pluginInstallationPublisherTestkit';
import { createAccountServerActionDeps } from '../../../../../cli/src/api/accountServerActionDeps';
import { createCliReviewCommentActionExecutorFromCredentials } from '../../../../../cli/src/agent/reviews/comments/executor';
import { runWithServerHttpBaseUrl } from '../../../../../cli/src/api/client/serverHttpBaseUrl';
import { registerReviewCommentRoutes } from './routes';

let harness: LightSqliteHarness;
beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-review-agent-draft-', initAuth: true, initEncrypt: true }); }, 120_000);
afterAll(async () => { await harness?.close(); });

const refusal = { code: 'review_comment_permission_denied' };

async function createComputer(accountId: string) {
    const computer = { machineId: randomUUID(), installationId: randomUUID(), keyPair: tweetnacl.sign.keyPair() };
    await createTrustedMachineInstallation({ accountId, ...computer });
    return computer;
}
type Computer = Awaited<ReturnType<typeof createComputer>>;

/** The placement row the Home writes when the Session's Machine registers it. */
async function createSession(accountId: string, mode: 'plain' | 'e2ee', host: Computer | null, projectKey: string | null = null) {
    const id = randomUUID();
    await db.session.create({ data: { id, accountId, tag: id, metadata: '{}', encryptionMode: mode, projectKey,
        ...(host ? { runtimeMachineTarget: { homeId: await getOrCreateServerIdentityId(), accountId, sessionId: id,
            machineId: host.machineId, installationId: host.installationId } } : {}) } });
    if (host) await db.accessKey.create({ data: { accountId, machineId: host.machineId, sessionId: id, data: '{}' } });
    return id;
}

/** HTTP, sign-in, signature, access and storage are real; only the key file of each computer is a stand-in. */
async function withHome(mode: 'plain' | 'e2ee', test: (home: Readonly<{
    accountId: string;
    as: (accountId: string, computer: Computer) => Promise<ReturnType<typeof createCliReviewCommentActionExecutorFromCredentials>>;
    agentTool: (input: unknown, sessionId: string, computer: Computer) => Promise<unknown>;
}>) => Promise<void>) {
    const keys = tweetnacl.box.keyPair();
    const account = await db.account.create({ data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding(keys.publicKey)
        : { publicKey: randomUUID() }), encryptionMode: mode } });
    const material = mode === 'plain' ? null : createAccountScopedCryptoMaterialSnapshotV1({ accountEncryptionMode: 'e2ee',
        material: { type: 'dataKey', machineKey: keys.secretKey, contentRoot: deriveAccountContentRootV2(keys.secretKey) },
        dataKeyPublicKey: keys.publicKey });
    await withAuthenticatedTestApp(app => { registerReviewCommentRoutes(app); registerAccountEncryptionRoutes(app); }, async app => {
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const as = async (accountId: string, computer: Computer) => {
            const token = await createAccountTokenForTests(accountId, { kind: 'account', authority: 'present_user' });
            const execute = createCliReviewCommentActionExecutorFromCredentials({ credentials: { token, encryption: null },
                resolveAccountId: () => accountId,
                resolveAccountStorage: async () => ({ mode, material: material?.material ?? null, admittedWritePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) }),
                resolvePrincipalSigningContext: async () => ({ machineId: computer.machineId, installationId: computer.installationId,
                    privateKeyBase64Url: Buffer.from(computer.keyPair.secretKey).toString('base64url') }) });
            return ((...args: Parameters<typeof execute>) => runWithServerHttpBaseUrl(origin, () => execute(...args))) as typeof execute;
        };
        await test({ accountId: account.id, as, agentTool: async (input, sessionId, computer) => {
            const comments = await as(account.id, computer);
            const token = await createAccountTokenForTests(account.id, { kind: 'account', authority: 'present_user' });
            const executor = createActionExecutor({ ...createAccountServerActionDeps({ token, serverId: origin, serverHttpBaseUrl: origin }),
                reviewCommentAction: ({ actionId, input: sent, reviewCommentPrincipal, signal }) =>
                    comments(actionId, sent, { ...(reviewCommentPrincipal ? { principal: reviewCommentPrincipal } : {}), signal }) });
            const context = { surface: 'agent' as const, defaultSessionId: sessionId,
                reviewCommentPrincipal: { actor: { kind: 'agent' as const, agentId: 'claude', sessionId } } };
            return await executor.execute('reviews.comments.create',
                bindContextualActionToolInput({ actionId: 'reviews.comments.create', input, context }), context);
        } });
    }, { authentication: 'real' });
}

const draft = (sessionId: string, computer: Computer) => ({ sessionId, workspace: { machineId: computer.machineId, path: '/repo' },
    anchor: { kind: 'line' as const, filePath: 'src/main.ts', line: 4 }, snapshot: { kind: 'none' as const, capturedAt: 1 },
    body: 'Fixed in the last commit.', clientMutationId: randomUUID() });
const agent = (sessionId: string): { principal: ReviewCommentPrincipalHeaderV1 } => ({ principal: { actor: { kind: 'agent', agentId: 'claude', sessionId } } });

it.each([
    ['plain', 'own'], ['e2ee', 'own'], ['plain', 'shared'],
] as const)('lets a Session\'s Agent draft an answer with the Action\'s own example input: %s Account, %s Machine', async (mode, machine) => {
    await withHome(mode, async ({ accountId, agentTool }) => {
        const machineOwner = machine === 'own' ? accountId : (await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } })).id;
        const computer = await createComputer(machineOwner);
        const sessionId = await createSession(accountId, mode, computer, 'project-a');
        const example = JSON.parse(REVIEW_COMMENT_ACTION_VOICE_EXAMPLES['reviews.comments.create']);
        const workspace = { machineId: computer.machineId, path: '/repo' };
        const created = await agentTool({ ...example, workspace, projectId: 'project-a' }, sessionId, computer);
        expect(created, JSON.stringify(created)).toMatchObject({ ok: true, result: { comment: { state: 'proposed', sessionId, body: 'Check the failure path.',
            author: { kind: 'agent', agentId: 'claude', sessionId } } } });
        expect(await db.reviewComment.findMany({ where: { accountId } })).toMatchObject([
            { sessionId, state: 'proposed', reviewId: null, findingIdentity: null, runId: null }]);
    });
});

it.each(['plain', 'e2ee'] as const)('refuses an Agent everything but a draft: %s Account', async mode => {
    await withHome(mode, async ({ accountId, as }) => {
        const computer = await createComputer(accountId);
        const sessionId = await createSession(accountId, mode, computer, 'project-a');
        const execute = await as(accountId, computer);
        const base = draft(sessionId, computer);
        const findingIdentity = 'a'.repeat(64);
        const attempts: Record<string, Record<string, unknown>> = {
            'open': { authorIntent: 'open' },
            'a finding identity': { findingIdentity },
            'a finding id': { findingId: 'finding-1' },
            'a finding severity': { findingSeverity: 'high' },
            'a reviewed fingerprint': { reviewedFingerprint: 'fingerprint' },
            'a Run': { runId: 'run-1' },
            'a reviewer': { engineId: 'claude' },
            'another Project': { projectId: 'project-b' },
            'another computer': { workspace: { machineId: randomUUID(), path: '/repo' } },
            'no Session': { sessionId: undefined },
            // An encrypted Account seals this one, so its Home can't see it; without an identity it is no finding anywhere.
            ...(mode === 'plain' ? { 'a finding scope': { scopeAttribution: 'unknown' } } : {}),
        };
        for (const [name, change] of Object.entries(attempts)) {
            await expect.soft(execute('reviews.comments.create', { ...base, ...change, clientMutationId: randomUUID() }, agent(sessionId)), name)
                .rejects.toMatchObject(refusal);
        }
        // A Review finding needs its Run's intent for these exact bytes; an intent for other bytes opens nothing.
        const signedFinding = { ...base, findingIdentity, runId: 'run-1', engineId: 'claude' };
        const otherFinding = { ...signedFinding, body: 'Another finding.' };
        const sent = mode === 'plain' ? otherFinding : { ...otherFinding, runId: 'run-2' };
        await expect.soft(execute('reviews.comments.create', sent, { principal: { ...agent(sessionId).principal, currentIntent: { v: 1,
            kind: 'review_findings_materialization', actionId: 'reviews.comments.create', sessionId, runId: 'run-1', callId: 'call-1', agentId: 'claude', workspace: base.workspace,
            effectBodySha256Base64Url: createHash('sha256').update(stringifyReviewCommentPrincipalCanonicalJsonV1(signedFinding)).digest('base64url') } } }), 'a wrong intent')
            .rejects.toMatchObject(refusal);
        expect(await db.reviewComment.count({ where: { accountId } })).toBe(0);
    });
});

it('refuses an Agent a comment in a Review and its round', async () => {
    await withHome('plain', async ({ accountId, as }) => {
        const computer = await createComputer(accountId);
        const sessionId = await createSession(accountId, 'plain', computer);
        const reviewId = randomUUID();
        await db.artifact.create({ data: { id: reviewId, accountId, header: randomBytes(4), body: randomBytes(4), dataEncryptionKey: randomBytes(4),
            reviewMetadata: { create: { subjectKind: 'repository', sourceKind: 'direct', state: 'running', currentRoundOrdinal: 1, startedAt: new Date(1) } } } });
        const execute = await as(accountId, computer);
        for (const change of [{ reviewId }, { reviewId, roundOrdinal: 1 }]) {
            await expect.soft(execute('reviews.comments.create', { ...draft(sessionId, computer), ...change }, agent(sessionId))).rejects.toThrow();
        }
        expect(await db.reviewComment.count({ where: { accountId } })).toBe(0);
    });
});

it('refuses a Session the signing computer doesn\'t host, whoever names it', async () => {
    await withHome('plain', async ({ accountId, as }) => {
        const [host, otherComputer] = [await createComputer(accountId), await createComputer(accountId)];
        const own = await createSession(accountId, 'plain', host);
        const other = await createSession(accountId, 'plain', otherComputer);
        const unplaced = await createSession(accountId, 'plain', null);
        const hostAgent = await as(accountId, host);
        const create = (execute: typeof hostAgent, sessionId: string, actorSessionId: string, computer: Computer) =>
            execute('reviews.comments.create', draft(sessionId, computer), agent(actorSessionId));
        // Its own name on another Session, another Session's name, and a Session no computer registered.
        await expect.soft(create(hostAgent, other, own, host)).rejects.toMatchObject(refusal);
        await expect.soft(create(hostAgent, other, other, host)).rejects.toMatchObject(refusal);
        await expect.soft(create(await as(accountId, otherComputer), own, own, otherComputer)).rejects.toMatchObject(refusal);
        await expect.soft(create(hostAgent, unplaced, unplaced, host)).rejects.toMatchObject(refusal);

        // A guest who may write in the Session still can't speak as its Agent, and a stranger even less.
        for (const invited of [true, false]) {
            const person = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
            if (invited) await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: own, accountId: person.id,
                createdByAccountId: accountId, accessLevel: 'edit' } });
            const computer = await createComputer(person.id);
            await expect.soft(create(await as(person.id, computer), own, own, computer)).rejects.toMatchObject(refusal);
            await expect.soft(create(await as(person.id, host), own, own, host)).rejects.toMatchObject(refusal);
        }
        expect(await db.reviewComment.count()).toBe(await db.reviewComment.count({ where: { sessionId: { notIn: [own, other, unplaced] } } }));

        // The same computer and Session pass once nothing is claimed for somebody else.
        await expect(create(hostAgent, own, own, host)).resolves.toMatchObject({ comment: { state: 'proposed' } });
    });
});

it('leaves opening an Agent\'s draft to a person and hides the draft from other Accounts', async () => {
    await withHome('plain', async ({ accountId, as }) => {
        const computer = await createComputer(accountId);
        const sessionId = await createSession(accountId, 'plain', computer);
        const execute = await as(accountId, computer);
        const { comment } = await execute('reviews.comments.create', draft(sessionId, computer), agent(sessionId)) as { comment: { id: string } };
        const open = { commentId: comment.id, workspace: { machineId: computer.machineId, path: '/repo' }, expectedState: 'proposed', toState: 'open',
            expectedServerRevision: 1, clientMutationId: randomUUID() };
        await expect(execute('reviews.comments.transition', open, agent(sessionId))).rejects.toMatchObject(refusal);
        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await expect((await as(stranger.id, computer))('reviews.comments.get', { commentId: comment.id })).rejects.toMatchObject({ code: 'review_comment_not_found' });
        await expect(execute('reviews.comments.transition', open)).resolves.toMatchObject({ comment: { state: 'open' } });
    });
});
