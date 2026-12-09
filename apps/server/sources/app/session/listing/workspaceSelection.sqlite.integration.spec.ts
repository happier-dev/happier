import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildAccountStoredContentCompatibilityHttpHeadersV1, CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionFilteredListingRoute } from '@/app/api/routes/session/registerSessionFilteredListingRoute';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol';
import { createManagedCheckoutOccupancyQuery, readManagedCheckoutAccountUse } from '../../../../../cli/src/daemon/sessions/readManagedCheckoutAccountUse';

describe('exact managed checkout occupancy selection', () => {
  let harness: LightSqliteHarness;
  beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-checkout-selection-', initAuth: false }); }, 180_000);
  afterAll(async () => { await harness?.close(); });

  it('retains a quiet shared checkout until its last nonarchived Session is archived', async () => {
    const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const workspaceId = 'quiet-checkout';
    const quiet = await db.session.create({ data: {
      accountId: account.id, tag: randomUUID(), workspaceId, active: false, seq: 5,
      encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: '{}',
      ownerMetadata: '{"t":"plain","v":{}}',
    } });
    await db.accountSessionReadState.create({ data: {
      accountId: account.id, sessionId: quiet.id, lastViewedSessionSeq: 5,
    } });

    await withAuthenticatedTestApp(registerSessionFilteredListingRoute, async app => {
      const headers = { 'x-test-user-id': account.id,
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
      const page = async (cursor?: string, exactWorkspaceId?: string) => {
        const response = await app.inject({ method: 'POST', url: '/v2/sessions/query', headers,
          payload: createManagedCheckoutOccupancyQuery(cursor, exactWorkspaceId) });
        expect(response.statusCode, response.body).toBe(200);
        return SessionListQueryResponseV1Schema.parse(response.json());
      };
      const check = (exact: boolean) => readManagedCheckoutAccountUse({
        sessionId: 'original-archived-session', machineId: 'controller', fetchPage: page,
        ...(exact ? { workspaceId, fetchExactPage: (cursor?: string) => page(cursor, workspaceId) } : {}),
      });

      expect(await Promise.all([check(true), check(false)])).toEqual([true, true]);
      await db.session.update({ where: { id: quiet.id }, data: { archivedAt: new Date() } });
      expect(await Promise.all([check(true), check(false)])).toEqual([false, false]);
    });
  });

  it('returns only accessible exact and legacy null rows before pagination', async () => {
    const [requester, other] = await Promise.all([0, 1].map(() => db.account.create({ data: {
      publicKey: randomUUID(), encryptionMode: 'plain',
    } })));
    const custodianMachine = await db.machine.create({ data: { id: randomUUID(), accountId: other.id, metadata: '{}' } });
    const make = async (accountId: string, workspaceId: string | null) => db.session.create({ data: {
      accountId, tag: randomUUID(), workspaceId, encryptionMode: 'plain', metadataLayoutVersion: 1,
      metadata: '{"v":1}', ownerMetadata: '{"t":"plain","v":{"v":1}}',
    } });
    const [same, different, legacy, foreignSame, foreignLegacy] = await Promise.all([
      make(requester.id, 'checkout-one'), make(requester.id, 'checkout-two'), make(requester.id, null),
      make(other.id, 'checkout-one'), make(other.id, null),
    ]);
    try {
      await db.session.update({ where: { id: same.id }, data: { runtimeMachineTarget: {
        homeId: 'test-home', accountId: requester.id, sessionId: same.id,
        machineId: custodianMachine.id, installationId: 'custodian-installation',
      } } });
      await withAuthenticatedTestApp(registerSessionFilteredListingRoute, async app => {
        const headers = { 'x-test-user-id': requester.id,
          ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION) };
        const response = await app.inject({ method: 'POST', url: '/v2/sessions/query', headers, payload: {
          v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
          audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
          workspaceId: 'checkout-one', limit: 50, includeAttention: false,
        } });
        expect(response.statusCode, response.body).toBe(200);
        const ids = new Set((response.json().sessions as { id: string; workspaceId: string | null }[]).map(row => row.id));
        expect(ids).toEqual(new Set([same.id, legacy.id]));
        expect(ids.has(different.id) || ids.has(foreignSame.id) || ids.has(foreignLegacy.id)).toBe(false);
        expect(response.json().sessions).toEqual(expect.arrayContaining([
          expect.objectContaining({ id: same.id, workspaceId: 'checkout-one' }),
          expect.objectContaining({ id: legacy.id, workspaceId: null }),
        ]));
        const crossPerson = await app.inject({ method: 'POST', url: '/v2/sessions/query', headers: {
          ...headers, 'x-test-user-id': other.id,
        }, payload: {
          v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
          audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] },
          workspaceId: 'checkout-one', limit: 50, includeAttention: false,
        } });
        expect(crossPerson.statusCode, crossPerson.body).toBe(200);
        expect(new Set((crossPerson.json().sessions as { id: string }[]).map(row => row.id)))
          .toEqual(new Set([foreignSame.id, foreignLegacy.id]));
      });
    } finally {
      await db.session.deleteMany({ where: { accountId: { in: [requester.id, other.id] } } });
      await db.machine.delete({ where: { id: custodianMachine.id } });
      await db.account.deleteMany({ where: { id: { in: [requester.id, other.id] } } });
    }
  });
});
