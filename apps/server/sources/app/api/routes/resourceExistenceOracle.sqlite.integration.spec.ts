import { injectJson } from "@/testkit/injectJson";
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as privacyKit from 'privacy-kit';
import {
  ARTIFACT_PLAIN_DATA_KEY_MARKER,
  MACHINE_PLAIN_DATA_KEY_MARKER,
  encodePlainArtifactStoredContent,
  encodePlainMachineStoredContent,
} from '@happier-dev/protocol';
import type { LightMyRequestResponse } from 'fastify';

import { db } from '@/storage/db';
import {
  createLightSqliteHarness,
  type LightSqliteHarness,
} from '@/testkit/lightSqliteHarness';
import { peerMediationGrantSigningEnv } from '@/testkit/env';
import { plainPrivateLabel } from '@/testkit/privateLabelFixture';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerTeamCredentialResourceRoutes } from '@/app/teams/credentials/registerTeamCredentialResourceRoutes';
import { createPlannedSessionTeamCredentialFixture as teamCredentialFixture } from '@/app/teams/credentials/sessionBinding.testkit';
import { registerMachineAccessRoutes } from '@/app/api/routes/machines/machineAccessRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';

/**
 * A caller with no access gets one answer whether the id they named is unknown
 * or exists under another Account or Team, so these routes are not an
 * existence oracle. Callers inside the owning scope keep the precise refusal.
 */
describe('Resource existence is not disclosed to callers without access (SQLite)', () => {
  let harness: LightSqliteHarness;

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'happier-resource-existence-oracle-',
      initAuth: true,
      initEncrypt: true,
      env: {
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`,
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES_EXTERNAL_API__ENABLED: '1',
        HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
        AUTH_REQUIRED_LOGIN_PROVIDERS: '',
        ...peerMediationGrantSigningEnv(),
      },
    });
  }, 180_000);

  afterAll(async () => {
    await harness?.close();
  });

  const headers = (accountId: string) => ({
    ...currentAccountStoredContentCompatibilityHeaders,
    'x-test-user-id': accountId,
  });
  const answer = (response: LightMyRequestResponse) => ({
    status: response.statusCode,
    body: response.json() as unknown,
  });

  describe('Team credential management', () => {
    it("answers an outsider identically for an unknown and another Team's resource, and keeps 403 for a non-manager member", async () => {
      const foreign = await teamCredentialFixture('personal_allowed');
      const outsider = await db.account.create({
        data: { encryptionMode: 'plain' },
      });
      const notFound = { status: 404, body: { error: 'resource_not_found' } };
      await withAuthenticatedTestApp(
        (app) => registerTeamCredentialResourceRoutes(app),
        async (app) => {
          const post = (
            url: string,
            actorAccountId: string,
            payload: unknown,
          ) =>
            injectJson(app, {
              method: 'POST',
              url,
              headers: headers(actorAccountId),
              payload,
            });
          const operations: readonly (readonly [
            string,
            (resourceId: string) => unknown,
          ])[] = [
            [
              '/v1/teams/credential-resources/activity/list',
              (resourceId) => ({ resourceId }),
            ],
            [
              '/v1/teams/credential-resources/audience/set',
              (resourceId) => ({
                resourceId,
                expectedRevision: foreign.resource.revision,
                allMembersAllowedRoutes: null,
                groupGrants: [],
                memberGrants: [],
              }),
            ],
            [
              '/v1/teams/credential-resources/update',
              (resourceId) => ({
                resourceId,
                expectedRevision: foreign.resource.revision,
                displayName: plainPrivateLabel('Probe'),
              }),
            ],
            [
              '/v1/teams/credential-resources/external-keys/list',
              (resourceId) => ({ resourceId }),
            ],
            [
              '/v1/teams/credential-resources/external-keys/revoke',
              (resourceId) => ({ resourceId, keyId: randomUUID() }),
            ],
            [
              '/v1/teams/credential-resources/external-keys/revoke-all',
              (resourceId) => ({ resourceId }),
            ],
          ];
          for (const [url, payload] of operations) {
            const unknown = answer(
              await post(url, outsider.id, payload(randomUUID())),
            );
            const notMine = answer(
              await post(url, outsider.id, payload(foreign.resource.id)),
            );
            expect({ url, unknown }).toEqual({ url, unknown: notFound });
            expect({ url, notMine }).toEqual({ url, notMine: unknown });
          }
          // A same-Team member without manage rights keeps the precise refusal.
          for (const [url, payload] of operations.filter(
            ([url]) => !url.includes('/external-keys/'),
          )) {
            const member = answer(
              await post(url, foreign.creator.id, payload(foreign.resource.id)),
            );
            expect({ url, member }).toEqual({
              url,
              member: { status: 403, body: { error: 'resource_forbidden' } },
            });
          }
        },
      );
      await expect(
        db.teamCredentialResource.findUniqueOrThrow({
          where: { id: foreign.resource.id },
        }),
      ).resolves.toMatchObject({
        revision: foreign.resource.revision,
        displayName: foreign.resource.displayName,
      });
    });
  });

  describe('Team credential direct material', () => {
    it('answers a non-member naming the real Team identically to an unknown resource, and a member with source_owner_required', async () => {
      const foreign = await teamCredentialFixture('personal_allowed');
      const outsider = await db.account.create({
        data: { encryptionMode: 'plain' },
      });
      await withAuthenticatedTestApp(
        (app) => registerTeamCredentialResourceRoutes(app),
        async (app) => {
          const get = (
            resourceId: string,
            view: 'census' | 'readiness',
            actorAccountId: string,
          ) =>
            app.inject({
              method: 'GET',
              url: `/v2/teams/${foreign.team.id}/credential-resources/${resourceId}/direct-material?view=${view}`,
              headers: headers(actorAccountId),
            });
          for (const view of ['census', 'readiness'] as const) {
            const unknown = answer(await get(randomUUID(), view, outsider.id));
            const notMine = answer(
              await get(foreign.resource.id, view, outsider.id),
            );
            expect({ view, unknown }).toEqual({
              view,
              unknown: { status: 404, body: { error: 'resource_not_found' } },
            });
            expect({ view, notMine }).toEqual({ view, notMine: unknown });
            const member = answer(
              await get(foreign.resource.id, view, foreign.creator.id),
            );
            expect({ view, member }).toMatchObject({
              view,
              member: { body: { error: 'source_owner_required' } },
            });
          }
        },
      );
    });
  });

  describe('Machine access removal', () => {
    async function foreignMachine() {
      const owner = await db.account.create({
        data: { publicKey: `owner-${randomUUID()}`, encryptionMode: 'plain' },
      });
      const stranger = await db.account.create({
        data: {
          publicKey: `stranger-${randomUUID()}`,
          encryptionMode: 'plain',
        },
      });
      const machine = await db.machine.create({
        data: {
          id: `machine-${randomUUID()}`,
          accountId: owner.id,
          metadata: encodePlainMachineStoredContent({
            host: 'workstation',
            platform: 'linux',
            happyCliVersion: '0.3.0',
            homeDir: '/home/owner',
            happyHomeDir: '/home/owner/.happier',
          }),
          daemonState: encodePlainMachineStoredContent({ status: 'running' }),
          dataEncryptionKey: privacyKit.decodeBase64(
            MACHINE_PLAIN_DATA_KEY_MARKER,
          ),
          installationId: `installation-${randomUUID()}`,
        },
      });
      return { owner, stranger, machine };
    }

    it('answers a non-manager removing the custodian identically to an unknown Machine', async () => {
      const { owner, stranger, machine } = await foreignMachine();
      await withAuthenticatedTestApp(
        registerMachineAccessRoutes,
        async (app) => {
          const remove = (machineId: string) =>
            app.inject({
              method: 'DELETE',
              url: `/v1/machines/${machineId}/access`,
              headers: headers(stranger.id),
              payload: { principal: { kind: 'account', accountId: owner.id } },
            });
          const unknown = answer(await remove(`machine-${randomUUID()}`));
          const notMine = answer(await remove(machine.id));
          expect(unknown).toEqual({
            status: 200,
            body: { kind: 'refused', code: 'access_denied' },
          });
          expect(notMine).toEqual(unknown);
        },
      );
    });

    it('answers self-leave on an unknown Machine identically to a Machine the caller cannot reach', async () => {
      const { stranger, machine } = await foreignMachine();
      await withAuthenticatedTestApp(
        registerMachineAccessRoutes,
        async (app) => {
          const leave = (machineId: string) =>
            app.inject({
              method: 'DELETE',
              url: `/v1/machines/${machineId}/access`,
              headers: headers(stranger.id),
              payload: {},
            });
          const unknown = answer(await leave(`machine-${randomUUID()}`));
          const notMine = answer(await leave(machine.id));
          expect(unknown).toEqual({
            status: 200,
            body: { kind: 'left', effectiveAccess: 'none' },
          });
          expect(notMine).toEqual(unknown);
        },
      );
    });
  });

  describe('Artifact recipient census', () => {
    it("answers a caller with no access identically for an unknown and another Account's Artifact", async () => {
      const owner = await db.account.create({
        data: { encryptionMode: 'plain' },
      });
      const stranger = await db.account.create({
        data: { encryptionMode: 'plain' },
      });
      const viewer = await db.account.create({
        data: { encryptionMode: 'plain' },
      });
      const artifact = await db.artifact.create({
        data: {
          id: randomUUID(),
          accountId: owner.id,
          header: privacyKit.decodeBase64(
            encodePlainArtifactStoredContent({ title: 'private' }),
          ),
          body: privacyKit.decodeBase64(
            encodePlainArtifactStoredContent({ body: 'private' }),
          ),
          dataEncryptionKey: privacyKit.decodeBase64(
            ARTIFACT_PLAIN_DATA_KEY_MARKER,
          ),
          headerVersion: 1,
          bodyVersion: 1,
        },
      });
      await db.artifactGrant.create({
        data: {
          principalKind: 'account',
          artifactId: artifact.id,
          accountId: viewer.id,
          accessLevel: 'view',
          createdByAccountId: owner.id,
        },
      });
      await withAuthenticatedTestApp(artifactsRoutes, async (app) => {
        const census = (artifactId: string, actorAccountId: string) =>
          app.inject({
            method: 'GET',
            url: `/v1/artifacts/${artifactId}/access/recipients?projectSourceId=${randomUUID()}`,
            headers: headers(actorAccountId),
          });
        const unknown = answer(await census(randomUUID(), stranger.id));
        const notMine = answer(await census(artifact.id, stranger.id));
        expect(unknown).toEqual({
          status: 404,
          body: { error: 'artifact_not_found' },
        });
        expect(notMine).toEqual(unknown);
        // A caller who can see the Artifact keeps the precise refusal.
        const visible = answer(await census(artifact.id, viewer.id));
        expect(visible.body).toEqual({ error: 'artifact_access_forbidden' });
      });
    });
  });
});
