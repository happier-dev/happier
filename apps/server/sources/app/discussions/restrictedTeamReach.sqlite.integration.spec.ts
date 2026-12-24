import * as privacyKit from 'privacy-kit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildDiscussionMutationRequestBodyV1, DiscussionCreateRequestV1Schema } from '@happier-dev/protocol/discussions/api';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { INTERNAL_TASK_SOURCE_V1, internalTaskLocalRefV1 } from '@happier-dev/protocol/tasks/entryRefV1';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { admitTeamMemberInTx } from '@/app/teams/memberships/membershipService';
import { loadSessionPersonalDiscussionFactsInTx } from '@/app/session/personal/discussionFacts';
import { listSessionPersonalEventRecipients } from '@/app/session/personal/eventEligibility';
import { computeAccountActivityBadgeCounts, computeAuthenticatedAccountActivityBadgeCount } from '@/app/activity/accountActivityBadge';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createDiscussion, postDiscussionMessage } from './mutations';
import { filterDiscussionsWithCurrentReadAccessInTx } from './access';
import { getDiscussion } from './queries';
import { setDiscussionGrant } from './accessService';

// The sign-in the Team requires, and a sign-in it does not accept.
const authentication = createPresentUserSessionAccessAuthentication({
    authenticationEvidence: [{ kind: 'home_method', methodId: 'key_challenge' }],
});

const unaccepted = createPresentUserSessionAccessAuthentication();

describe('people of a Team that requires a sign-in reach each other', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-team-reach-', initAuth: true, env: {
            HAPPIER_FEATURE_SESSIONS__ENABLED: '1', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: '1', HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    const people = async (mode: 'restricted' | 'inherit') => {
        const olive = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const noah = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: `Acme ${mode}`, ...(mode === 'restricted' ? { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }] } } : {}) } });
        await inTx(async tx => {
            for (const [accountId, role] of [[olive.id, 'owner'], [noah.id, 'member']] as const) {
                const admission = await admitTeamMemberInTx(tx, { teamId: team.id, accountId, role, historyAccess: 'all_existing' });
                if (!admission.ok) throw new Error('admission');
            }
        });
        return { olive, noah, team };
    };
    const message = (mentioned?: string) => {
        const content = { v: 1 as const, parts: [{ t: 'text' as const, text: 'Please look' },
            ...(mentioned ? [{ t: 'mention' as const, participant: { kind: 'account' as const, accountId: mentioned } }] : [])] };
        return { localId: crypto.randomUUID(), content: { t: 'plain' as const, v: content }, authoredContent: content,
            mentionedAccountIds: mentioned ? [mentioned] : [] };
    };
    const posted = (mentioned: string) => {
        const { authoredContent: _unsent, ...request } = message(mentioned);
        return request;
    };
    const create = (anchor?: unknown, mentioned?: string) => buildDiscussionMutationRequestBodyV1({ kind: 'create',
        creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Plan' } },
        anchor: anchor as never, firstMessage: message(mentioned) });
    const brief = (r: { ok: boolean; error?: string }) => r.ok ? 'ok' : r.error;

    it.each(['inherit', 'restricted'] as const)('reaches a member through a Discussion, a Session and a Task when the Team rule is %s', async mode => {
        const out: Record<string, unknown> = {};
        const { olive, noah, team } = await people(mode);

        const discussion = await createDiscussion({ actorAccountId: olive.id, authentication, request: create() });
        if (!discussion.ok) throw new Error(discussion.error);
        const discussionId = discussion.value.discussion.id;
        out.d_grant = brief(await setDiscussionGrant({ discussionId, actorAccountId: olive.id, authentication,
            request: { accessLevel: 'edit', principal: { kind: 'team', teamId: team.id } } }));
        out.d_noahReads = brief(await getDiscussion({ discussionId, actorAccountId: noah.id, authentication }));
        out.d_mention = brief(await postDiscussionMessage({ actorAccountId: olive.id, discussionId, authentication, request: posted(noah.id) }));

        const session = await db.session.create({ data: { accountId: olive.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 4 } });
        await db.sessionGrant.create({ data: { principalKind: 'team', sessionId: session.id, teamId: team.id, accessLevel: 'view', effectiveAt: new Date(0) } });
        await db.accountSessionFollow.create({ data: { sessionId: session.id, accountId: noah.id, following: true, followPolicy: JSON.stringify({ preset: 'important' }) } });
        await db.accountSessionReadState.create({ data: { sessionId: session.id, accountId: noah.id, lastViewedSessionSeq: 0 } });
        out.s_readyReachesNoah = (await listSessionPersonalEventRecipients({ sessionId: session.id, event: 'ready' })).some(r => r.accountId === noah.id);
        out.s_mentionReachesNoah = (await listSessionPersonalEventRecipients({ sessionId: session.id, event: 'discussion_mention', targetAccountIds: [noah.id] })).some(r => r.accountId === noah.id);
        out.s_backgroundBadge = (await computeAccountActivityBadgeCounts([noah.id])).get(noah.id);
        out.s_ownRequestBadge = await computeAuthenticatedAccountActivityBadgeCount(noah.id, authentication);

        for (const mentionAt of ['create', 'post'] as const) {
            const taskId = crypto.randomUUID();
            const task = await db.userKVStore.create({ data: { accountId: olive.id, key: `todo.${taskId}`,
                value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Task' } })) } });
            await db.taskGrant.create({ data: { taskId: task.id, principalKind: 'team', teamId: team.id, accessLevel: 'edit', createdByAccountId: olive.id } });
            const anchor = { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, olive.id) } };
            const thread = await createDiscussion({ actorAccountId: olive.id, authentication, request: create(anchor, mentionAt === 'create' ? noah.id : undefined) });
            out[`t_${mentionAt}`] = brief(thread);
            if (mentionAt === 'post' && thread.ok) {
                const id = thread.value.discussion.id;
                out.t_noahReads = brief(await getDiscussion({ discussionId: id, actorAccountId: noah.id, authentication }));
                out.t_post = brief(await postDiscussionMessage({ actorAccountId: olive.id, discussionId: id, authentication, request: posted(noah.id) }));
            }
        }
        expect(out).toEqual({ d_grant: 'ok', d_noahReads: 'ok', d_mention: 'ok', s_readyReachesNoah: true, s_mentionReachesNoah: true,
            s_backgroundBadge: 2, s_ownRequestBadge: 2, t_create: 'ok', t_post: 'ok', t_noahReads: 'ok' });
    });

    const sharedWithTeam = async (olive: string, teamId: string, noah: string) => {
        const discussion = await createDiscussion({ actorAccountId: olive, authentication, request: create() });
        if (!discussion.ok) throw new Error(discussion.error);
        const discussionId = discussion.value.discussion.id;
        expect(await setDiscussionGrant({ discussionId, actorAccountId: olive, authentication,
            request: { accessLevel: 'edit', principal: { kind: 'team', teamId } } })).toMatchObject({ ok: true });
        const session = await db.session.create({ data: { accountId: olive, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 4 } });
        await db.sessionGrant.create({ data: { principalKind: 'team', sessionId: session.id, teamId, accessLevel: 'view', effectiveAt: new Date(0) } });
        await db.accountSessionFollow.create({ data: { sessionId: session.id, accountId: noah, following: true, followPolicy: JSON.stringify({ preset: 'important' }) } });
        await db.accountSessionReadState.create({ data: { sessionId: session.id, accountId: noah, lastViewedSessionSeq: 0 } });
        const reach = async () => ({
            mention: brief(await postDiscussionMessage({ actorAccountId: olive, discussionId, authentication, request: posted(noah) })),
            session: (await listSessionPersonalEventRecipients({ sessionId: session.id, event: 'ready' })).some(row => row.accountId === noah),
            sessionMention: (await listSessionPersonalEventRecipients({ sessionId: session.id, event: 'discussion_mention', targetAccountIds: [noah] }))
                .some(row => row.accountId === noah),
            badge: (await computeAccountActivityBadgeCounts([noah])).get(noah),
        });
        return { discussionId, sessionId: session.id, reach };
    };
    const unreached = { mention: 'discussion_invalid_mention', session: false, sessionMention: false, badge: 0 };

    it.each(['suspended', 'removed'] as const)('no longer reaches a %s member', async change => {
        const { olive, noah, team } = await people('restricted');
        const { reach } = await sharedWithTeam(olive.id, team.id, noah.id);
        expect(await reach()).toEqual({ mention: 'ok', session: true, sessionMention: true, badge: 2 });

        const membership = { teamId_accountId: { teamId: team.id, accountId: noah.id } };
        if (change === 'suspended') await db.teamMembership.update({ where: membership, data: { status: 'suspended' } });
        else await db.teamMembership.delete({ where: membership });

        expect(await reach()).toEqual(unreached);
    });

    it("names the Team's sign-in on the comments of a Team's Doc, only to a member it keeps out", async () => {
        const { olive, noah, team } = await people('restricted');
        const stranger = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), ownerTeamId: team.id, teamEncryptionMode: 'plain',
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Handbook', kind: 'markdown' })),
            body: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: 'Welcome' })), headerVersion: 1, bodyVersion: 1,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const doc = { ref: { kind: 'doc' as const, artifactId: artifact.id, serverId: 'home' }, revision: { headerVersion: 1, bodyVersion: 1 } };
        const comment = await createDiscussion({ actorAccountId: olive.id, authentication, request: DiscussionCreateRequestV1Schema.parse({
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Handbook' } }, anchor: { kind: 'doc', doc },
            firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc },
                content: { t: 'plain', v: { kind: 'doc_passage_comment', content: { v: 1, parts: [{ t: 'text', text: 'Please look' }] },
                    passage: { ...doc, range: { start: 0, end: 7 }, quote: 'Welcome', prefix: '', suffix: '' } } } } }) });
        if (!comment.ok) throw new Error(comment.error);
        const read = (actorAccountId: string, used = unaccepted) =>
            getDiscussion({ discussionId: comment.value.discussion.id, actorAccountId, authentication: used });

        for (const member of [olive, noah]) {
            expect(await read(member.id, authentication)).toMatchObject({ ok: true });
            expect(await read(member.id)).toEqual({ ok: false, error: 'team_authentication_required', signInTeamId: team.id });
        }
        expect(await read(stranger.id)).toEqual({ ok: false, error: 'discussion_not_found' });
        await db.teamMembership.updateMany({ where: { accountId: noah.id }, data: { status: 'suspended' } });
        expect(await read(noah.id)).toEqual({ ok: false, error: 'discussion_not_found' });
    });

    it('no longer reaches a member of an archived Team', async () => {
        const { olive, noah, team } = await people('restricted');
        const { reach } = await sharedWithTeam(olive.id, team.id, noah.id);
        expect(await reach()).toMatchObject({ mention: 'ok', badge: 2 });
        await db.team.update({ where: { id: team.id }, data: { archivedAt: new Date() } });
        expect(await reach()).toEqual(unreached);
    });

    it('no longer reaches somebody who left the Group it is shared with', async () => {
        const { olive, noah, team } = await people('restricted');
        const { discussionId, sessionId, reach } = await sharedWithTeam(olive.id, team.id, noah.id);
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: 'Developers' } });
        const membership = await db.teamMembership.findUniqueOrThrow({ where: { teamId_accountId: { teamId: team.id, accountId: noah.id } } });
        await db.teamGroupMembership.create({ data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: membership.id } });
        await db.discussionGrant.deleteMany({ where: { discussionId } });
        await db.sessionGrant.deleteMany({ where: { sessionId } });
        expect(await setDiscussionGrant({ discussionId, actorAccountId: olive.id, authentication,
            request: { accessLevel: 'edit', principal: { kind: 'group', teamId: team.id, groupId: group.id } } })).toMatchObject({ ok: true });
        await db.sessionGrant.create({ data: { principalKind: 'group', sessionId, teamGroupId: group.id, accessLevel: 'view', effectiveAt: new Date(0) } });
        expect(await reach()).toEqual({ mention: 'ok', session: true, sessionMention: true, badge: 2 });

        await db.teamGroupMembership.deleteMany({ where: { teamGroupId: group.id } });
        expect(await reach()).toEqual(unreached);
    });

    it('stops at the Team whose company sign-in no longer lets the person in, and only there', async () => {
        const { olive, noah, team } = await people('restricted');
        const company = `company-${crypto.randomUUID()}`;
        const accept = (...methods: string[]) => db.team.update({ where: { id: team.id }, data: { authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: methods.map(methodId => ({ kind: 'home_method', methodId })) } } });
        const { reach } = await sharedWithTeam(olive.id, team.id, noah.id);
        const { reach: elsewhere } = await sharedWithTeam(olive.id, (await db.team.create({ data: { name: 'Other',
            memberships: { create: [{ accountId: olive.id, role: 'owner' }, { accountId: noah.id, role: 'member' }] } } })).id, noah.id);
        const identity = await db.accountIdentity.create({ data: { accountId: noah.id, provider: company, providerUserId: crypto.randomUUID(), eligibilityStatus: 'eligible' } });
        await db.accountIdentity.create({ data: { accountId: noah.id, provider: `${company}-2`, providerUserId: crypto.randomUUID(), eligibilityStatus: 'eligible' } });
        await accept(company);
        // The mention there counts, and only the Session elsewhere.
        const told = async (from: typeof reach) => { const { mention: _mention, ...rest } = await from(); return rest; };
        expect(await told(reach)).toEqual({ session: true, sessionMention: true, badge: 3 });

        await db.accountIdentity.update({ where: { id: identity.id }, data: { eligibilityStatus: 'ineligible' } });
        expect(await told(reach)).toEqual({ session: false, sessionMention: false, badge: 1 });
        expect(await elsewhere()).toMatchObject({ mention: 'ok', session: true, sessionMention: true, badge: 2 });

        // Another sign-in the Team accepts, and the person has, still counts.
        await accept(company, `${company}-2`);
        expect(await told(reach)).toMatchObject({ session: true, sessionMention: true, badge: 4 });
        await accept(company, 'key_challenge');
        expect(await reach()).toMatchObject({ mention: 'ok', session: true, sessionMention: true, badge: 4 });
    });

    it('does not mention somebody the company no longer lets in', async () => {
        const { olive, noah, team } = await people('restricted');
        const company = `company-${crypto.randomUUID()}`;
        await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: company }] } } });
        await db.accountIdentity.create({ data: { accountId: noah.id, provider: company, providerUserId: crypto.randomUUID(), eligibilityStatus: 'ineligible' } });
        const discussion = await createDiscussion({ actorAccountId: olive.id, authentication, request: create() });
        if (!discussion.ok) throw new Error(discussion.error);
        const discussionId = discussion.value.discussion.id;
        await db.discussionGrant.create({ data: { discussionId, principalKind: 'team', teamId: team.id, accessLevel: 'edit', createdByAccountId: olive.id } });
        expect(brief(await postDiscussionMessage({ actorAccountId: olive.id, discussionId, authentication, request: posted(noah.id) }))).toBe('discussion_invalid_mention');
        await db.accountIdentity.updateMany({ where: { accountId: noah.id }, data: { eligibilityStatus: 'eligible' } });
        expect(brief(await postDiscussionMessage({ actorAccountId: olive.id, discussionId, authentication, request: posted(noah.id) }))).toBe('ok');
    });

    it("counts a Discussion in somebody's own Session list only with the sign-in its Team accepts", async () => {
        const { olive, noah, team } = await people('restricted');
        const session = await db.session.create({ data: { accountId: olive.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain', seq: 1 } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, accountId: noah.id, accessLevel: 'view', createdByAccountId: olive.id } });
        const thread = await createDiscussion({ actorAccountId: olive.id, authentication, request: create({ kind: 'session', sessionId: session.id }) });
        if (!thread.ok) throw new Error(thread.error);
        const discussionId = thread.value.discussion.id;
        await db.discussionGrant.deleteMany({ where: { discussionId } });
        expect(await setDiscussionGrant({ discussionId, actorAccountId: olive.id, authentication,
            request: { accessLevel: 'edit', principal: { kind: 'team', teamId: team.id } } })).toMatchObject({ ok: true });
        expect(brief(await postDiscussionMessage({ actorAccountId: olive.id, discussionId, authentication, request: posted(noah.id) }))).toBe('ok');

        const facts = async (current: typeof authentication) => (await inTx(tx => loadSessionPersonalDiscussionFactsInTx(tx, {
            accountId: noah.id, authentication: current, sessionIds: [session.id] }))).get(session.id);
        expect(await facts(authentication)).toMatchObject({ mentioned: true, hasUnread: true });
        expect(await facts(unaccepted)).toBeUndefined();
    });

    it('does not reach a member through what was never shared with the Team', async () => {
        const { olive, noah, team } = await people('restricted');
        const { discussionId, reach } = await sharedWithTeam(olive.id, team.id, noah.id);
        await db.discussionGrant.deleteMany({ where: { discussionId } });
        await db.sessionGrant.deleteMany({ where: { teamId: team.id } });

        expect(await reach()).toEqual(unreached);
        const taskId = crypto.randomUUID();
        await db.userKVStore.create({ data: { accountId: olive.id, key: `todo.${taskId}`,
            value: new TextEncoder().encode(JSON.stringify({ t: 'plain', v: { id: taskId, title: 'Task' } })) } });
        const anchor = { kind: 'task', entry: { source: INTERNAL_TASK_SOURCE_V1, ...internalTaskLocalRefV1(taskId, olive.id) } };
        expect(await createDiscussion({ actorAccountId: olive.id, authentication, request: create(anchor, noah.id) }))
            .toEqual({ ok: false, error: 'discussion_task_share_required' });
    });

    it('gives a reached member no content and no count without the sign-in the Team accepts', async () => {
        const { olive, noah, team } = await people('restricted');
        const { discussionId, reach } = await sharedWithTeam(olive.id, team.id, noah.id);
        expect(await reach()).toMatchObject({ mention: 'ok', badge: 2 });

        expect(await getDiscussion({ discussionId, actorAccountId: noah.id, authentication: unaccepted })).toMatchObject({ ok: false });
        expect(await computeAuthenticatedAccountActivityBadgeCount(noah.id, unaccepted)).toBe(0);
        expect(await getDiscussion({ discussionId, actorAccountId: noah.id, authentication })).toMatchObject({ ok: true });
        expect(await computeAuthenticatedAccountActivityBadgeCount(noah.id, authentication)).toBe(2);
    });

    it('lets members comment on a Team Doc, read the comments only with the sign-in the Team accepts, and still mentions them', async () => {
        const { olive, noah, team } = await people('restricted');
        const bytes = (value: Parameters<typeof encodePlainArtifactStoredContent>[0]) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const artifact = await db.artifact.create({ data: { id: crypto.randomUUID(), ownerTeamId: team.id, teamEncryptionMode: 'plain', kind: 'markdown', headerVersion: 1, bodyVersion: 1,
            header: bytes({ title: 'Plan', kind: 'markdown' }), body: bytes({ body: 'Text' }), dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        const doc = { ref: { kind: 'doc' as const, artifactId: artifact.id, serverId: 'test-home' }, revision: { headerVersion: 1, bodyVersion: 1 } };
        const passage = { ...doc, range: { start: 0, end: 4 }, quote: 'Text', prefix: '', suffix: '' };
        const thread = await createDiscussion({ actorAccountId: olive.id, authentication, request: DiscussionCreateRequestV1Schema.parse({
            creationLocalId: crypto.randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Comments' } }, anchor: { kind: 'doc', doc },
            firstMessage: { localId: crypto.randomUUID(), mentionedAccountIds: [], replyTarget: { kind: 'doc_passage', doc }, content: { t: 'plain',
                v: { kind: 'doc_passage_comment', passage, content: { v: 1, parts: [{ t: 'text', text: 'Is this right?' }] } } } } }) });
        if (!thread.ok) throw new Error(thread.error);
        const discussionId = thread.value.discussion.id;

        const readable = async (current: typeof authentication) => (await inTx(tx => filterDiscussionsWithCurrentReadAccessInTx(tx, {
            discussionIds: [discussionId], accountIds: [noah.id], authentication: current }))).get(noah.id)?.has(discussionId);
        expect(await readable(authentication)).toBe(true);
        expect(await readable(unaccepted)).toBe(false);
        expect(brief(await postDiscussionMessage({ actorAccountId: olive.id, discussionId, authentication, request: posted(noah.id) }))).toBe('ok');
    });
});
