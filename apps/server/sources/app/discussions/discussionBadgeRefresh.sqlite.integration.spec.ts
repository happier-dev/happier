import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { DiscussionCreateRequestV1 } from "@happier-dev/protocol";
import { computeAccountActivityBadgeCounts } from "@/app/activity/accountActivityBadge";
import { db } from "@/storage/db";
import { makeShareEligibleForTest } from '@/testkit/shareEligibility.testkit';
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createPresentUserSessionAccessAuthentication } from "@/app/session/access/sessionAccessAuthentication.testkit";

import { createDiscussion, postDiscussionMessage } from "./mutations";
import { setDiscussionReadCursor } from "./readState";

const authentication = createPresentUserSessionAccessAuthentication();

/** What each Account has waiting, as its App icon would show it. */
const badgeCounts = async (...accounts: ReadonlyArray<{ id: string }>) =>
    await computeAccountActivityBadgeCounts(accounts.map(({ id }) => id));

const plainTitle = (title: string) => ({ t: "plain" as const, v: { v: 1, title } });
const plainBody = (text: string) => ({ t: "plain" as const, v: { v: 1, parts: [{ t: "text", text }] } });

describe("Discussion grants control Account badge facts (SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "discussion-badge-refresh-", initAuth: false });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    async function fixture() {
        const account = async () => await db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: "plain" },
        });
        const owner = await account();
        const follower = await account();
        const browser = await account();
        await makeShareEligibleForTest(owner.id, [follower.id, browser.id]);
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: "plain",
            metadata: JSON.stringify({ t: "plain", v: {} }),
        } });
        for (const reader of [follower, browser]) {
            await db.sessionGrant.create({ data: { principalKind: 'account',
                sessionId: session.id, createdByAccountId: owner.id, accountId: reader.id, accessLevel: "edit",
            } });
        }
        // Tracking is owner-or-active-Follow with an established Lane 09B
        // baseline. `browser` has the same access and no Follow, so it is the
        // control for "broad access alone never counts".
        await db.accountSessionFollow.create({ data: {
            sessionId: session.id, accountId: follower.id, following: true, followPolicy: JSON.stringify({ preset: "important" }),
        } });
        for (const tracked of [owner, follower]) {
            await db.accountSessionReadState.create({ data: {
                sessionId: session.id, accountId: tracked.id, lastViewedSessionSeq: 0,
            } });
        }
        return { owner, follower, browser, session };
    }

    it.each(["anchored", "standalone"])("counts a %s discussion message for its reader until it is read", async (kind) => {
        const { owner, follower, browser, session } = await fixture();

        const created = await createDiscussion({
            actorAccountId: owner.id,
            request: {
                ...(kind === "anchored" ? { anchor: { kind: "session", sessionId: session.id } } : {}),
                participants: [{ kind: "account", accountId: follower.id }],
                creationLocalId: "badge-c1",
                titleContent: plainTitle("Rollout"),
                firstMessage: { localId: "badge-m1", content: plainBody("please look"), mentionedAccountIds: [] },
            } as DiscussionCreateRequestV1,
            authentication,
        });
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        const afterCreate = await badgeCounts(owner, follower, browser);
        // The follower's private discussion baseline started at zero, so the
        // first message is genuinely unread for exactly that Account.
        expect(afterCreate.get(follower.id)).toBe(1);
        // The author's own post is never news to its author.
        expect(afterCreate.get(owner.id)).toBe(0);
        expect(afterCreate.get(browser.id)).toBe(0);

        expect((await setDiscussionReadCursor({
            actorAccountId: follower.id,
            discussionId: created.value.discussion.id,
            lastReadSeq: 1,
            authentication,
        })).ok).toBe(true);
        expect((await badgeCounts(follower)).get(follower.id)).toBe(0);

        expect((await postDiscussionMessage({
            actorAccountId: owner.id,
            discussionId: created.value.discussion.id,
            request: { localId: "badge-m2", content: plainBody("and this"), mentionedAccountIds: [follower.id] },
            authentication,
        })).ok).toBe(true);

        const afterPost = await badgeCounts(follower, browser);
        expect(afterPost.get(follower.id)).toBe(1);
        expect(afterPost.get(browser.id)).toBe(0);
    });

    it.each(["anchored", "standalone"])("clears only the reader's own count when its private %s discussion cursor advances", async (kind) => {
        const { owner, follower, session } = await fixture();
        const created = await createDiscussion({
            actorAccountId: owner.id,
            request: {
                ...(kind === "anchored" ? { anchor: { kind: "session", sessionId: session.id } } : {}),
                participants: [{ kind: "account", accountId: follower.id }],
                creationLocalId: "badge-c2",
                titleContent: plainTitle("Cursor"),
                firstMessage: { localId: "badge-m3", content: plainBody("look"), mentionedAccountIds: [] },
            } as DiscussionCreateRequestV1,
            authentication,
        });
        expect(created.ok).toBe(true);
        if (!created.ok) return;

        const sessionChange = async (accountId: string) => await db.accountChange.findUnique({
            where: { accountId_kind_entityId: { accountId, kind: 'session', entityId: session.id } }, select: { cursor: true } });
        const before = { follower: await sessionChange(follower.id), owner: await sessionChange(owner.id) };
        expect((await setDiscussionReadCursor({
            actorAccountId: follower.id,
            discussionId: created.value.discussion.id,
            lastReadSeq: 1,
            authentication,
        })).ok).toBe(true);

        expect((await badgeCounts(follower)).get(follower.id)).toBe(0);
        const change = await db.accountChange.findUniqueOrThrow({
            where: { accountId_kind_entityId: { accountId: follower.id, kind: 'discussion', entityId: created.value.discussion.id } },
            select: { hint: true },
        });
        // The Session row says "mentioned" from its Discussions, so its reader's devices read that row again.
        const after = await sessionChange(follower.id);
        if (kind === 'anchored') expect(after?.cursor).toBeGreaterThan(before.follower?.cursor ?? 0);
        else expect(after).toEqual(before.follower);
        expect(await sessionChange(owner.id)).toEqual(before.owner);
        // A private cursor never erases the pending first-message invalidation.
        expect(change.hint).toEqual({ v: 1, discussions: true, changes: { resource: true, readState: true } });
    });
});
