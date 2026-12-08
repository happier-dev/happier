import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { registerSessionAccessGrantRoutes } from '@/app/api/routes/session/registerSessionAccessGrantRoutes';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { createPlannedSessionTeamCredentialFixture as fixture } from './sessionBinding.testkit';

/**
 * A caller with no access to a Team credential resource gets one answer
 * whether the id they named is unknown or belongs to a Team they are not in,
 * so the Session binding owner never tells them whether the id exists.
 */
describe('Session Team credential binding refuses unknown and foreign resources alike (SQLite)', () => {
  let harness: LightSqliteHarness;

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-team-credential-binding-existence-',
      initAuth: false,
      env: {
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
        HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`,
      },
    });
  }, 180_000);

  afterAll(async () => {
    await harness?.close();
  });

  async function probeSession(accountId: string) {
    const sharedMetadata = JSON.stringify({ v: 1 });
    const ownerMetadata = { t: 'plain', v: { v: 1 } } as const;
    const session = await db.session.create({
      data: {
        accountId,
        tag: `binding-existence-${crypto.randomUUID()}`,
        encryptionMode: 'plain',
        currentStorageState: 'hosted',
        metadataLayoutVersion: 1,
        metadata: sharedMetadata,
        ownerMetadata: JSON.stringify(ownerMetadata),
        agentState: null,
      },
    });
    return { session, sharedMetadata, ownerMetadata };
  }

  it("answers Session PATCH identically for an unknown and another Team's resource id", async () => {
    const mine = await fixture('personal_allowed');
    const foreign = await fixture('personal_allowed');
    const { session, sharedMetadata, ownerMetadata } = await probeSession(
      mine.creator.id,
    );
    await withAuthenticatedTestApp(registerSessionPatchRoute, async (app) => {
      const patch = (resourceId: string, expectedResourceRevision = 0) =>
        app.inject({
          method: 'PATCH',
          url: `/v2/sessions/${session.id}`,
          headers: { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': mine.creator.id },
          payload: {
            mode: 'owner_team_credential_binding',
            metadataLayoutVersion: 1,
            expectedOwnerMetadata: ownerMetadata,
            ownerMetadata,
            sharedMetadata: { ciphertext: sharedMetadata, expectedVersion: 0 },
            agentState: { ciphertext: null, expectedVersion: 0 },
            operation: 'session.model.set',
            teamCredentialBindings: [
              {
                v: 1,
                slot: { kind: 'provider_model' },
                resourceId,
                expectedResourceRevision,
                deliveryMode: 'brokered',
              },
            ],
          },
        });
      const unknown = await patch(crypto.randomUUID());
      const notMine = await patch(foreign.resource.id);
      const notMineStale = await patch(foreign.resource.id, 7);
      for (const response of [unknown, notMine, notMineStale]) {
        expect(
          { status: response.statusCode, body: response.json() },
          response.body,
        ).toEqual({
          status: 409,
          body: {
            code: 'session_team_credential_binding_rejected',
            reason: 'access_removed',
          },
        });
      }
      // The entitled member still gets the precise, repairable answer.
      const stale = await patch(mine.resource.id, 7);
      expect(stale.json()).toEqual({
        code: 'session_team_credential_binding_rejected',
        reason: 'resource_changed',
      });
      await db.teamMembership.update({ where: { id: mine.creatorMembership.id }, data: { role: 'guest' } });
      await db.team.update({ where: { id: mine.team.id }, data: { paidSeats: 1 } });
      const unseated = await patch(mine.resource.id);
      expect({ status: unseated.statusCode, body: unseated.json() }).toEqual({
        status: 403, body: { code: 'session_team_credential_binding_rejected', reason: 'team_seat_required' },
      });
      await expect(db.sessionTeamCredentialBinding.count({ where: { sessionId: session.id } })).resolves.toBe(0);
      await db.team.update({ where: { id: mine.team.id }, data: { paidSeats: 0 } });
      expect((await patch(mine.resource.id)).statusCode).toBe(200);
    });
    await expect(
      db.sessionTeamCredentialBinding.count({
        where: { sessionId: session.id },
      }),
    ).resolves.toBe(1);
  });

  it("answers the required-visibility access grant identically for an unknown and another Team's resource id", async () => {
    const mine = await fixture('team_visibility_required');
    const foreign = await fixture('team_visibility_required');
    const { session } = await probeSession(mine.creator.id);
    await withAuthenticatedTestApp(
      registerSessionAccessGrantRoutes,
      async (app) => {
        const post = (
          teamId: string,
          resourceId: string,
          expectedResourceRevision = 0,
        ) =>
          app.inject({
            method: 'POST',
            url: '/v2/sessions/access-grants/set',
            headers: { 'x-test-user-id': mine.creator.id },
            payload: {
              sessionId: session.id,
              subject: { kind: 'team', teamId },
              accessLevel: 'edit',
              canApprovePermissions: false,
              requiredTeamCredential: {
                resourceId,
                expectedResourceRevision,
                deliveryMode: 'brokered',
              },
            },
          });
        const responses = [
          await post(mine.team.id, crypto.randomUUID()),
          await post(mine.team.id, foreign.resource.id),
          await post(foreign.team.id, foreign.resource.id, 7),
          await post(foreign.team.id, crypto.randomUUID()),
        ];
        for (const response of responses) {
          expect(
            { status: response.statusCode, body: response.json() },
            response.body,
          ).toEqual({
            status: 409,
            body: {
              error: 'session_team_credential_binding_rejected',
              reason: 'access_removed',
            },
          });
        }
        const stale = await post(mine.team.id, mine.resource.id, 7);
        expect(stale.json()).toEqual({
          error: 'session_team_credential_binding_rejected',
          reason: 'resource_changed',
        });
        const granted = await post(mine.team.id, mine.resource.id);
        expect(granted.statusCode, granted.body).toBe(200);
      },
    );
    await expect(
      db.sessionGrant.count({
        where: { principalKind: 'team', sessionId: session.id },
      }),
    ).resolves.toBe(1);
  });
});
