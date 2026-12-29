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

  it.each([60_000, -60_000])('clears and replaces the owner quota wait for an old reset offset of %s ms', async oldResetOffset => {
    const mine = await fixture('personal_allowed');
    const { session, sharedMetadata, ownerMetadata } = await probeSession(mine.creator.id);
    await withAuthenticatedTestApp(registerSessionPatchRoute, async app => {
      const headers = { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': mine.creator.id };
      const patch = (expectedVersion: number, usageLimitWaitV1: { status: 'armed'; dueAtMs: number } | { status: 'cleared'; dueAtMs: null }, switchAccount = false) =>
        app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers, payload: {
          metadataLayoutVersion: 1, expectedOwnerMetadata: ownerMetadata, ownerMetadata,
          sharedMetadata: { ciphertext: sharedMetadata, expectedVersion },
          agentState: { ciphertext: null, expectedVersion: 0 }, usageLimitWaitV1,
          ...(switchAccount ? {
            mode: 'owner_team_credential_binding', operation: 'session.connected_service.switch',
            teamCredentialBindings: [{ v: 1, resourceId: null, slot: { kind: 'connected_service_purpose',
              purpose: { consumer: { pluginId: 'happier.agent.codex', localId: 'codex' }, purpose: 'inference' } } }],
          } : { mode: 'owner' }),
        } });
      const readWait = async () => {
        const response = await app.inject({ method: 'GET', url: `/v1/sessions/usage-limit-waits?sessionId=${session.id}`, headers });
        expect(response.statusCode, response.body).toBe(200);
        return response.json().waits;
      };
      const oldReset = Date.now() + oldResetOffset;
      const armed = await patch(0, { status: 'armed', dueAtMs: oldReset });
      expect(armed.statusCode, armed.body).toBe(200);
      expect(await readWait()).toMatchObject([{ sessionId: session.id, status: 'armed', dueAtMs: oldReset }]);

      const switched = await patch(1, { status: 'cleared', dueAtMs: null }, true);
      expect(switched.statusCode, switched.body).toBe(200);
      expect(await readWait()).toMatchObject([{ sessionId: session.id, status: 'cleared', dueAtMs: null }]);

      const newReset = Date.now() + 120_000;
      const rearmed = await patch(2, { status: 'armed', dueAtMs: newReset });
      expect(rearmed.statusCode, rearmed.body).toBe(200);
      expect(await readWait()).toMatchObject([{ sessionId: session.id, status: 'armed', dueAtMs: newReset }]);
    });
  });

  it.each([
    { active: true, installation: 'restricted' }, { active: false, installation: 'restricted' },
    { active: true, installation: 'full', granted: 'restricted' },
    // The person's own Restricted computer holds no sign-in of theirs either.
    { active: true, installation: 'restricted', own: true },
  ] as const)('keeps model A when replacing its Direct binding has published no grant ($active, $installation, $granted, $own)', async ({ active, installation, ...place }) => {
    const mine = await fixture('personal_allowed');
    const foreign = await fixture('personal_allowed');
    const { session, sharedMetadata, ownerMetadata } = await probeSession(mine.creator.id);
    const homeId = `srv_${'a'.repeat(32)}`;
    const installationId = crypto.randomUUID();
    await db.machine.update({ where: { id: mine.broker.id }, data: { accessClass: installation, installationId,
      ...('own' in place ? { accountId: mine.creator.id } : {}) } });
    if ('granted' in place) await db.machineGrant.create({ data: { principalKind: 'team', machineId: mine.broker.id, teamId: mine.team.id,
      accessLevel: 'view', accessClass: place.granted, createdByAccountId: mine.custodian.id } });
    const direct = (label: string, team = mine) => db.teamCredentialResource.create({ data: {
      teamId: team.team.id, custodianAccountId: team.custodian.id, displayName: label,
      disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
      sourceBindingJson: team.resource.sourceBindingJson,
      memberGrants: { create: { teamMembershipId: team.creatorMembership.id, deliveryMode: 'direct' } },
    } });
    const a = await direct('Model A');
    const b = await direct('Model B');
    const ungranted = await direct('Private model', foreign);
    const modelMetadata = (resource: typeof a) => ({ t: 'plain', v: { v: 1, runtime: {
      modelSelectionIntentV2: { v: 2, updatedAt: 1, ref: { source: 'team_resource', teamId: resource.teamId,
        resourceId: resource.id, expectedResourceRevision: resource.revision, deliveryMode: 'direct',
        agentTargetKey: 'agent:happier.agent.codex/codex', modelId: resource.displayName } },
    } } });
    await withAuthenticatedTestApp(registerSessionPatchRoute, async (app) => {
      const patch = (resource: typeof a, version: number, actor = mine.creator.id) => app.inject({
        method: 'PATCH', url: `/v2/sessions/${session.id}`,
        headers: { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': actor },
        payload: {
          mode: 'owner_team_credential_binding', metadataLayoutVersion: 1,
          expectedOwnerMetadata: version === 0 ? ownerMetadata : modelMetadata(a),
          ownerMetadata: modelMetadata(resource),
          sharedMetadata: { ciphertext: sharedMetadata, expectedVersion: version },
          agentState: { ciphertext: null, expectedVersion: 0 }, operation: 'session.model.set',
          teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
            teamId: resource.teamId, expectedResourceRevision: resource.revision, deliveryMode: 'direct' }],
        },
      });
      // Admit A before assigning the committed placement.
      const first = await patch(a, 0);
      expect(first.statusCode, first.body).toBe(200);
      await db.session.update({ where: { id: session.id }, data: { active, runtimeMachineTarget: {
        homeId, sessionId: session.id, accountId: mine.creator.id, machineId: mine.broker.id, installationId,
      } } });
      const refused = await patch(b, 1);
      // Neither model-selection request can publish the recipient-sealed grant for B.
      await expect(db.machineSecretGrant.count({ where: { sessionId: session.id, teamCredentialResourceId: b.id } }))
        .resolves.toBe(0);
      expect({ status: refused.statusCode, body: refused.json() }, refused.body).toEqual({
        status: 409, body: { code: 'session_team_credential_binding_rejected', reason: 'authentication_unavailable' },
      });
      const privateRefusal = await patch(ungranted, 1);
      expect({ status: privateRefusal.statusCode, body: privateRefusal.json() }).toEqual({
        status: 409, body: refused.json(),
      });
      expect((await patch(b, 1, mine.custodian.id)).statusCode).toBe(403);
      expect(await db.sessionTeamCredentialBinding.findMany({ where: { sessionId: session.id }, select: { resourceId: true } }))
        .toEqual([{ resourceId: a.id }]);
      const retained = await db.session.findUniqueOrThrow({ where: { id: session.id },
        select: { metadataVersion: true, ownerMetadata: true } });
      expect(retained.metadataVersion).toBe(1);
      expect(JSON.parse(retained.ownerMetadata!)).toEqual(modelMetadata(a));
      const keep = await patch(a, 1);
      expect(keep.statusCode, keep.body).toBe(200);
      // A new revision also needs material sealed for that revision.
      const edited = await db.teamCredentialResource.update({ where: { id: a.id }, data: { revision: { increment: 1 } } });
      const afterEdit = await patch(edited, 2);
      expect({ status: afterEdit.statusCode, body: afterEdit.json() }).toEqual({
        status: 409, body: { code: 'session_team_credential_binding_rejected', reason: 'authentication_unavailable' },
      });
    });
  });

  it.each(['borrowed', 'own'] as const)('accepts another Direct model on a %s Full access computer, where the person’s own sign-in fetches it', async computer => {
    const mine = await fixture('personal_allowed');
    const { session, sharedMetadata, ownerMetadata } = await probeSession(mine.creator.id);
    const installationId = crypto.randomUUID();
    await db.machine.update({ where: { id: mine.broker.id }, data: { accessClass: 'full', installationId,
      ...(computer === 'own' ? { accountId: mine.creator.id } : {}) } });
    if (computer === 'borrowed') await db.machineGrant.create({ data: { principalKind: 'team', machineId: mine.broker.id, teamId: mine.team.id,
      accessLevel: 'view', accessClass: 'full', createdByAccountId: mine.custodian.id } });
    const resource = await db.teamCredentialResource.create({ data: {
      teamId: mine.team.id, custodianAccountId: mine.custodian.id, displayName: 'Model B',
      disclosureCeiling: 'direct_allowed', sessionUsePolicy: 'personal_allowed',
      sourceBindingJson: mine.resource.sourceBindingJson,
      memberGrants: { create: { teamMembershipId: mine.creatorMembership.id, deliveryMode: 'direct' } },
    } });
    await db.session.update({ where: { id: session.id }, data: { active: true, runtimeMachineTarget: {
      homeId: `srv_${'a'.repeat(32)}`, sessionId: session.id, accountId: mine.creator.id, machineId: mine.broker.id, installationId,
    } } });
    await withAuthenticatedTestApp(registerSessionPatchRoute, async (app) => {
      const response = await app.inject({
        method: 'PATCH', url: `/v2/sessions/${session.id}`,
        headers: { ...currentAccountStoredContentCompatibilityHeaders, 'x-test-user-id': mine.creator.id },
        payload: {
          mode: 'owner_team_credential_binding', metadataLayoutVersion: 1,
          expectedOwnerMetadata: ownerMetadata, ownerMetadata,
          sharedMetadata: { ciphertext: sharedMetadata, expectedVersion: 0 },
          agentState: { ciphertext: null, expectedVersion: 0 }, operation: 'session.model.set',
          teamCredentialBindings: [{ v: 1, slot: { kind: 'provider_model' }, resourceId: resource.id,
            teamId: resource.teamId, expectedResourceRevision: resource.revision, deliveryMode: 'direct' }],
        },
      });
      expect(response.statusCode, response.body).toBe(200);
    });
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
