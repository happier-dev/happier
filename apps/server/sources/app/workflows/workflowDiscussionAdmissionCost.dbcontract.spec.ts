import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { buildDiscussionMutationRequestBodyV1 } from '@happier-dev/protocol/discussions/api';
import {
    sealWorkflowAcceptedSnapshotStoredEnvelopeV1,
    serializeWorkflowStoredContentEnvelopeV1,
} from '@happier-dev/protocol/workflows';

import { inviteDiscussionParticipant } from '@/app/discussions/accessService';
import { createDiscussion, postDiscussionMessage } from '@/app/discussions/mutations';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { admitWorkflowRun, WorkflowRunServiceError } from './workflowRunService';

const authentication = createPresentUserSessionAccessAuthentication();
const createSession = (accountId: string) => db.session.create({ data: {
    accountId, tag: randomUUID(), encryptionMode: 'plain', metadata: '{}',
} });

async function fixture(quoted: boolean, laterFrontier = false) {
    const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
    const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
    const machine = await db.machine.create({ data: {
        id: randomUUID(), accountId: owner.id, installationId: randomUUID(), metadataVersion: 1,
        metadata: encodePlainMachineStoredContent({ host: 'workflow-test', platform: 'linux', happyCliVersion: 'test',
            homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
        dataEncryptionKey: new Uint8Array(privacyKit.decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER)),
    } });
    const source = quoted ? await createSession(owner.id) : null;
    const quote = source ? await db.sessionMessage.create({ data: {
        sessionId: source.id, seq: 1, messageRole: 'agent', content: { t: 'plain', v: { text: 'Private answer' } },
    } }) : null;
    const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Compare these answers' }] };
    const created = await createDiscussion({ actorAccountId: owner.id, authentication,
        request: buildDiscussionMutationRequestBodyV1({ kind: 'create', creationLocalId: randomUUID(),
            ...(source && quote ? { anchor: { kind: 'session' as const, sessionId: source.id, messageId: quote.id } } : {}),
            titleContent: { t: 'plain', v: { v: 1, title: 'Workflow Discussion origin' } },
            firstMessage: { localId: randomUUID(), content: { t: 'plain', v: content }, authoredContent: content,
                mentionedAccountIds: [] } }) });
    if (!created.ok) throw new Error(created.error);
    const discussionId = created.value.discussion.id;
    let frontier = created.value.firstMessage;
    if (laterFrontier) {
        const posted = await postDiscussionMessage({ actorAccountId: owner.id, authentication, discussionId,
            request: buildDiscussionMutationRequestBodyV1({ kind: 'post', localId: randomUUID(),
                content: { t: 'plain', v: content }, authoredContent: content, mentionedAccountIds: [] }) });
        if (!posted.ok) throw new Error(posted.error);
        frontier = posted.value.message;
    }
    const origin = { kind: 'direct' as const, discussion: { discussion: { serverId: 'home', discussionId },
        messageId: frontier.id, throughSeq: frontier.seq } };
    const acceptedSnapshot = await materializeWorkflowAcceptedSnapshotFixture({
        definition: { version: 1, inputs: [], defaults: {}, blocks: [
            { kind: 'wait', id: 'answer', document: { text: 'Answer', references: [], attachments: [] }, result: { kind: 'text' } },
        ] },
        context: { source: { kind: 'inline' }, inputs: {}, machineId: machine.id, executionTarget: { kind: 'session' },
            workspaceTarget: { project: { machineId: machine.id, directory: '/repo', checkoutRootPath: '/repo' } },
            origin, authorization: { principal: { kind: 'host' } } },
    });
    const invite = async (sessionId: string) => {
        expect(await inviteDiscussionParticipant({ actorAccountId: owner.id, authentication, discussionId,
            request: { participant: { kind: 'session', sessionId } } })).toMatchObject({ ok: true });
        return sessionId;
    };
    const targets = [];
    for (let index = 0; index < 8; index++) targets.push(await invite((await createSession(owner.id)).id));
    const grantDiscussionView = () => db.discussionGrant.create({ data: {
        principalKind: 'account', discussionId, accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id,
    } });
    const measure = async (label: string, sessionIds: string[], expected: string) => {
        const runId = randomUUID();
        const messagesBefore = await db.sessionMessage.count({ where: { sessionId: { in: sessionIds } } });
        const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
            mode: 'plain', binding: { v: 1, purpose: 'accepted_snapshot', accountId: owner.id, runId }, acceptedSnapshot,
        }));
        const { result, summary } = await captureSqlTelemetry(async () => {
            try {
                return (await admitWorkflowRun({ accountId: owner.id, runId, machineId: machine.id, acceptedEnvelope,
                    origin: label === 'frontier' ? { ...origin, discussion: { ...origin.discussion,
                        throughSeq: origin.discussion.throughSeq + 1 } } : origin,
                    requireOwnedAdmission: true, discussionTargetSessionIds: sessionIds,
                    resultDelivery: { kind: 'originating_discussion' },
                    accountCurrentness: { mode: 'plain', version: owner.seq, contentKeyFingerprint: null },
                    discussionAuthentication: authentication, authentication: { authenticationAuthority: 'present_user' },
                })).kind;
            } catch (error) {
                if (!(error instanceof WorkflowRunServiceError)) throw error;
                return error.code;
            }
        });
        const selects = (summary?.sqlFingerprints ?? []).filter(({ verb }) => verb === 'SELECT');
        const selectCount = (table: string) => selects.filter(select => select.table === table).reduce((total, { count }) => total + count, 0);
        const cost = { statements: summary?.sqlCount, selects: selects.reduce((total, { count }) => total + count, 0),
            quoteSelects: selectCount('SessionMessage'), publicShareSelects: selectCount('PublicSessionShare') };
        console.info('WORKFLOW_DISCUSSION_ADMISSION_SQL', { label, result, ...cost });
        expect(result).toBe(expected);
        expect(summary?.txCount).toBe(1);
        expect(cost.selects).toBeGreaterThan(0);
        expect(await db.automationRun.count({ where: { id: runId } })).toBe(expected === 'created' ? 1 : 0);
        if (expected !== 'created') {
            const writes = (summary?.sqlFingerprints ?? []).filter(({ verb }) =>
                ['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'MERGE', 'UPSERT'].includes(verb));
            expect(writes).toEqual([]);
            expect(await db.sessionMessage.count({ where: { sessionId: { in: sessionIds } } })).toBe(messagesBefore);
        }
        return cost;
    };
    return { owner, viewer, source, quote, discussionId, invite, targets, grantDiscussionView, measure };
}

describe('Workflow Discussion initial admission', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'workflow-discussion-admission-', initEncrypt: true,
            env: { HAPPIER_SQL_TELEMETRY: '1', HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each(['unquoted', 'quoted'])('shares current SQL reads across eight distinct %s destinations', async kind => {
        const quoted = kind === 'quoted';
        const f = await fixture(quoted);
        const one = await f.measure(`${kind}-one`, f.targets.slice(0, 1), 'created');
        const eight = await f.measure(`${kind}-eight`, f.targets, 'created');
        const duplicate = await f.measure(`${kind}-duplicate`, f.targets.map(() => f.targets[0]!), 'created');
        expect(duplicate).toEqual(one);
        expect(eight).toEqual(one);
        // Both authorized sources share the destination publication lookup for this one chunk.
        expect(one.publicShareSelects).toBeLessThanOrEqual(1);
    });

    it('admits a Run without Session destinations', async () => {
        const f = await fixture(false);
        await f.measure('zero', [], 'created');
    });

    it('admits a quoted Session as its own destination', async () => {
        const f = await fixture(true);
        await f.measure('quote-self', [await f.invite(f.source!.id)], 'created');
    });

    it('requires the current quoted source even at a later unquoted frontier', async () => {
        const f = await fixture(true, true);
        await f.measure('quote-present', f.targets.slice(0, 1), 'created');
        await db.sessionMessage.delete({ where: { id: f.quote!.id } });
        await f.measure('quote-removed', f.targets, 'run_access_denied');
    });

    it.each(['foreign', 'read-only', 'frontier', 'audience-first', 'audience-last', 'quote-audience', 'quoted-discussion-audience'])(
        'refuses a %s change without creating a Run or injecting into any Session', async label => {
            const f = await fixture(label === 'quote-audience' || label === 'quoted-discussion-audience');
            if (label === 'foreign' || label === 'read-only') {
                // The first destination is admissible on its own. The later invalid participant blocks the entire new Run.
                await f.measure(`${label}-first-valid`, f.targets.slice(0, 1), 'created');
            }
            if (label === 'foreign') {
                const foreign = await createSession(f.viewer.id);
                await f.grantDiscussionView();
                await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreign.id,
                    createdByAccountId: f.viewer.id, accountId: f.owner.id, accessLevel: 'edit' } });
                f.targets.push(await f.invite(foreign.id));
            } else if (label === 'read-only' || label === 'frontier') {
                await db.discussionParticipant.update({ where: { discussionId_sessionId: { discussionId: f.discussionId,
                    sessionId: f.targets.at(-1)! } }, data: { answerPolicy: 'reads_only' } });
            } else {
                if (label === 'quote-audience') await f.grantDiscussionView();
                if (label === 'quoted-discussion-audience') {
                    await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.source!.id,
                        createdByAccountId: f.owner.id, accountId: f.viewer.id, accessLevel: 'view' } });
                }
                await db.sessionGrant.create({ data: { principalKind: 'account',
                    sessionId: label === 'audience-first' ? f.targets[0]! : f.targets.at(-1)!,
                    createdByAccountId: f.owner.id, accountId: f.viewer.id, accessLevel: 'view' } });
            }
            await f.measure(label, f.targets, label === 'frontier' ? 'invalid_input' : 'run_access_denied');
            if (label === 'quote-audience' || label === 'quoted-discussion-audience') {
                await f.measure(`${label}-reversed`, [...f.targets].reverse(), 'run_access_denied');
            }
        });
});
