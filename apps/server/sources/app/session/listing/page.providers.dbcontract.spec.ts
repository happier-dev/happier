import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db, initDbMysql, initDbPostgres, requireDbProviderFromEnv, shutdownDbClient } from "@/storage/db";
import { listSessionsForAccount } from "./service";
import { createV2SessionListServerTiming } from "./timing";
import { verifySparseSessionListing, verifySessionListExclusions } from "./sparseListing.test-support";
import { verifyFolderSessionListing } from "./folderListing.test-support";
import { verifyKeptOutsideSessionOrder } from "./keptOutsideOrder.test-support";

describe("Filtered Session listing provider contract", () => {
    let connected = false;
    let provider: "postgres" | "mysql";

    beforeAll(async () => {
        if (!process.env.DATABASE_URL) throw new Error("The disposable DB-contract DATABASE_URL is required");
        const selected = requireDbProviderFromEnv(process.env, "postgres");
        if (selected === "mysql") await initDbMysql();
        else if (selected === "postgres") initDbPostgres();
        else throw new Error("This DB-contract lane requires postgres or mysql; SQLite has its own integration suite");
        provider = selected;
        await db.$connect();
        connected = true;
    });

    afterEach(() => vi.unstubAllEnvs());
    afterAll(async () => {
        if (connected) await shutdownDbClient();
    });

    it("orders a Session whose conversation is kept outside the Home by its last activity, across pages", verifyKeptOutsideSessionOrder);

    it('excludes tags and applicable audiences before paging without widening access', verifySessionListExclusions);

    it("filters sparse audience, tags and personal attention before paging across overlapping grants", async () => {
        await verifySparseSessionListing(provider);
    }, 180_000);

    it("filters exact folder ANY and tag ANY together before stable cursor paging", async () => {
        await verifyFolderSessionListing();
    });

    it('matches built-in Follow candidates before paging and retains exact transcript access', async () => {
        vi.stubEnv('HAPPIER_FEATURE_SHARING__SESSION__ENABLED', '1');
        vi.stubEnv('HAPPIER_FEATURE_TEAMS__ENABLED', '1');
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: {
            publicKey: randomUUID(), encryptionMode: 'plain',
            sessionAutoFollowTeam: true, sessionAutoFollowAssigned: false,
            sessionAutoFollowDirect: false, sessionAutoFollowGroup: false,
        } });
        const team = await db.team.create({ data: { name: randomUUID() } });
        const outsideTeam = await db.team.create({ data: { name: randomUUID() } });
        const [matched, ordinary, denied] = [randomUUID(), randomUUID(), randomUUID()];
        try {
            await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
            await db.session.createMany({ data: [matched, ordinary, denied].map((id, index) => ({
                id, tag: id, accountId: owner.id, encryptionMode: 'plain',
                metadata: '{"v":1}', metadataLayoutVersion: 1, ownerMetadata: '{"t":"plain","v":{"v":1}}',
                meaningfulActivityAt: new Date(10_000 + index),
            })) });
            await db.sessionGrant.createMany({ data: [
                { principalKind: 'team', teamId: team.id, sessionId: matched, effectiveAt: new Date() },
                { principalKind: 'account', accountId: viewer.id, sessionId: ordinary, createdByAccountId: owner.id },
                { principalKind: 'team', teamId: outsideTeam.id, sessionId: denied, effectiveAt: new Date() },
            ] });
            const list = (selection: { scope: 'all_accessible' | 'my_work'; limit: number; accountFollowCandidates?: true }) => listSessionsForAccount({
                userId: viewer.id, authentication: createPresentUserSessionAccessAuthentication(),
                source: { kind: 'query', query: SessionListQueryV1Schema.parse({
                    v: 1, storage: 'active', attention: 'any', includeInactive: true,
                    audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, ...selection,
                }) },
                rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({ headers: {} }),
            });
            expect(await list({ scope: 'all_accessible', limit: 1, accountFollowCandidates: true }))
                .toMatchObject({ sessions: [{ id: matched }], hasNext: false });
            // My work also holds the direct share; neither admits the other Team's Session.
            expect((await list({ scope: 'my_work', limit: 10 }))?.sessions.map(session => session.id)).toEqual([ordinary, matched]);
        } finally {
            await db.session.deleteMany({ where: { id: { in: [matched, ordinary, denied] } } });
            await db.team.deleteMany({ where: { id: { in: [team.id, outsideTeam.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, viewer.id] } } });
        }
    });
});
