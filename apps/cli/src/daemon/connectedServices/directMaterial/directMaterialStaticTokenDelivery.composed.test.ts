import { plainShareAdmission } from '@/providers/broker/teamCredentialShareAdmission.testkit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { createConnectedAccountEstablishedRuntimeOwner } from '@happier-dev/cli-common/connectedAccounts';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import {
  QualifiedConnectedAccountConfigurationSnapshotV4Schema,
  QualifiedConnectedAccountCredentialSnapshotV4Schema,
  QualifiedConnectedAccountListResponseV4Schema,
} from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import { QualifiedConnectedAccountCredentialMutationSuccessV4Schema } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';
import { openQualifiedConnectedAccountContentEnvelope, sealQualifiedConnectedAccountContentEnvelope } from '@happier-dev/protocol/connect/qualifiedConnectedAccountContentEnvelope';
import { TEAM_CREDENTIAL_ACTION_PATHS_V1 } from '@happier-dev/protocol/teams/credentials/actionsV1';
import { TeamCredentialResourceCreateInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { TeamCredentialSourceCandidateListOutputV1Schema } from '@happier-dev/protocol/teams/credentials/sourceCandidatesV1';
import { getOrCreateServerIdentityId } from '../../../../../server/sources/app/serverIdentity/serverIdentity';
import { plainPrivateLabel } from '../../../../../server/sources/testkit/privateLabelFixture';
import {
  encodeSessionTeamCredentialSlotKeyV1,
  TeamCredentialDirectMaterialReconcileOutputV1Schema,
  TeamCredentialPreparationOutputV1Schema,
  TeamCredentialResourceEntitledPageV1Schema,
} from '@happier-dev/protocol/teams';
import type { ActionExecutorDeps, QualifiedConnectedAccountRef } from '@happier-dev/protocol';

import { createConnectedAccountContributionRegistry } from '@/plugins/runtime/connectedAccounts/contributionRegistry';
import { createEstablishedAccountReadScope } from '../establishedAccountRead';
import { createDaemonTeamCredentialDirectMaterialReconciler } from './daemonTeamCredentialDirectMaterialReconciler';
import { createRequesterTeamCredentialDirectMaterialClient } from './teamCredentialDirectMaterialClient';
import { PLUGIN_MANIFEST as cloudflareManifest } from '../../../../../../packages/plugins/deploy-cloudflare/src/manifest';
import { PLUGIN_MANIFEST as vercelManifest } from '../../../../../../packages/plugins/machine-vercel/src/manifest';
import { PLUGIN_MANIFEST as museManifest } from '../../../../../../packages/plugins/muse/src/manifest';
import { PLUGIN_MANIFEST as neonManifest } from '../../../../../../packages/plugins/deployment-neon/src/manifest';
import { registerQualifiedConnectedAccountCredentialRoutesV4 } from '../../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/registerQualifiedConnectedAccountCredentialRoutesV4';
import { mutateQualifiedConnectedServiceCredential } from '../../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { createServiceAccountTokenIdentityFields } from '../../../../../server/sources/app/api/routes/connect/qualifiedConnectedAccounts/identity';
import { createAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import { db } from '../../../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { registerTeamCredentialResourceRoutes } from '../../../../../server/sources/app/teams/credentials/registerTeamCredentialResourceRoutes';

const VENDORS = [
  {
    vendor: 'muse' as const,
    manifest: museManifest,
    service: { pluginId: 'happier.agent.muse', localId: 'muse-account' },
    accountId: 'muse-opaque-sign-in',
    tokenValue: 'synthetic-muse-account-token',
    configurationValues: null,
    initialHealth: 'connected' as const,
    degradeAfterDelivery: false,
  },
  {
    vendor: 'cloudflare' as const,
    manifest: cloudflareManifest,
    service: { pluginId: 'happier.deploy.cloudflare', localId: 'cloudflare' },
    accountId: 'cloudflare-api-token',
    tokenValue: 'cf_static_api_token_000',
    configurationValues: { accountId: '0123456789abcdef0123456789abcdef' },
    initialHealth: 'connected' as const,
    degradeAfterDelivery: false,
  },
  {
    vendor: 'vercel' as const,
    manifest: vercelManifest,
    service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' },
    accountId: 'vercel-team-token',
    tokenValue: 'vcp_static_team_token_123',
    configurationValues: { teamId: 'team_qa_vercel' },
    initialHealth: 'connected' as const,
    degradeAfterDelivery: true,
  },
  {
    vendor: 'neon' as const,
    manifest: neonManifest,
    service: { pluginId: 'happier.deploy.neon', localId: 'neon' },
    accountId: 'neon-api-key',
    tokenValue: 'napi_static_org_key_456',
    configurationValues: { organizationId: 'org-qa-neon' },
    initialHealth: 'refresh_failed_retryable' as const,
    degradeAfterDelivery: false,
  },
] as const;

describe('Team credential Direct delivery from stored Connected Accounts (composed SQLite)', () => {
  let harness: LightSqliteHarness;

  beforeAll(async () => {
    harness = await createLightSqliteHarness({
      tempDirPrefix: 'team-credential-direct-static-token-',
      initAuth: true,
      initEncrypt: true,
      env: {
        HAPPIER_FEATURE_TEAMS__ENABLED: '1',
        HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED: '1',
        HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
        HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1',
        HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`,
      },
    });
  }, 180_000);

  afterAll(async () => harness.close());

  it.each(VENDORS)(
    'delivers $vendor Direct material across two recipients and withdraws it on needs_reauth',
    async ({ vendor, manifest, service, accountId, tokenValue, configurationValues, initialHealth, degradeAfterDelivery }) => {
      const [custodian, recipientOne, recipientTwo] = await Promise.all([0, 1, 2].map(() => db.account.create({ data: {
        encryptionMode: 'plain', publicKey: null,
      } })));
      const team = await db.team.create({ data: { name: `Direct ${vendor} static-token team` } });
      const [, membershipOne, membershipTwo] = await Promise.all([custodian!, recipientOne!, recipientTwo!].map((account, index) => db.teamMembership.create({ data: {
        teamId: team.id, accountId: account.id, role: index === 0 ? 'owner' : 'member',
      } })));

      const rawDescriptor = manifest.contributes?.connectedAccountDescriptors?.find(
        (entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object' && 'id' in entry && entry.id === service.localId),
      );
      const descriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse(rawDescriptor);
      const account: QualifiedConnectedAccountRef = { service, accountId };
      const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
      const authenticationModeId = vendor === 'muse' ? 'device' : 'token';
      const metadataKind = vendor === 'muse' ? 'oauth' : 'token';
      const museAccessValues = {
        accountToken: tokenValue,
        credentialMode: 'native',
        nativeApiBaseUrl: 'https://api.meta.ai/v1',
        nativeObtainedVia: 'device_code',
        nativeMechanism: '"oauth"',
      };
      const credentialValues = vendor === 'muse'
        ? { ...museAccessValues, inferenceKey: 'synthetic-owner-inference', refreshToken: 'synthetic-owner-refresh' }
        : { token: tokenValue };

      const credentialContent = sealQualifiedConnectedAccountContentEnvelope({
        kind: 'credential', accountMode: 'plain',
        payload: { v: 1, values: credentialValues }, randomBytes,
      });
      const configurationContent = configurationValues === null ? null : sealQualifiedConnectedAccountContentEnvelope({
        kind: 'configuration', accountMode: 'plain',
        payload: { values: configurationValues, secretRefs: {} }, randomBytes,
      });
      const initialWrite = await mutateQualifiedConnectedServiceCredential({
        accountId: custodian!.id,
        ref: account,
        authenticationModeId,
        content: credentialContent,
        metadata: { scopes: [], kind: metadataKind },
        expectedCredentialRevision: null,
        ...(configurationContent ? { initialConfiguration: {
          expectedConfigurationRevision: null,
          replacementContentEnvelope: configurationContent,
        } } : {}),
      });
      if (initialWrite.status !== 'written') throw new Error(`Initial credential write failed: ${initialWrite.status}`);

      const storedRow = await db.serviceAccountToken.findFirstOrThrow({
        where: {
          accountId: custodian!.id,
          ...createServiceAccountTokenIdentityFields({ ref: account, authenticationModeId }),
        },
      });

      const app = createAuthenticatedTestApp();
      app.addHook('onRequest', async (request: FastifyRequest) => {
        request.headers['x-test-user-id'] = request.headers.authorization === 'Bearer custodian'
          ? custodian!.id
          : request.headers.authorization === 'Bearer recipient-1'
            ? recipientOne!.id
            : recipientTwo!.id;
      });
      registerTeamCredentialResourceRoutes(app);
      registerQualifiedConnectedAccountCredentialRoutesV4(app);
      await app.listen({ host: '127.0.0.1', port: 0 });
      try {
        const address = app.server.address();
        if (!address || typeof address === 'string') throw new Error('expected TCP test address');
        const serverUrl = `http://127.0.0.1:${address.port}`;
        const custodianHeaders = { Authorization: 'Bearer custodian', 'Content-Type': 'application/json' };
        const recipientTokens = ['recipient-1', 'recipient-2'] as const;

        const occurrence = `${service.pluginId}:1`;
        const registry = {
          connectedAccountContributions: createConnectedAccountContributionRegistry({
            descriptors: [{ pluginId: service.pluginId, definition: descriptor }],
            activateOnDemand: async () => { throw new Error('Direct export does not activate a plugin runtime'); },
            readRegistrations: () => [],
            readPluginOccurrenceId: () => occurrence,
            readPluginSourceCustody: () => ({
              kind: 'bundled_first_party',
              packagedRuntime: { kind: 'source_declaration', packageName: `@happier-dev/${vendor}` },
            }),
            isPluginOccurrenceCurrent: (_pluginId, captured) => captured === occurrence,
          }),
        };
        const established = createConnectedAccountEstablishedRuntimeOwner({
          reloadController: {
            acquireRuntimeRegistry: async () => ({ registry, release: async () => {} }),
            isRuntimeRegistryCurrent: captured => captured === registry,
          },
          readScope: createEstablishedAccountReadScope({}),
          getAccountEncryptionMode: async () => 'plain',
          readCredential: async () => {
            const response = await fetch(`${serverUrl}/v4/connect/qualified/credential?ref=${encodeURIComponent(JSON.stringify(account))}`, { headers: custodianHeaders });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(body);
          },
          readConfiguration: async () => {
            const target = { kind: 'account', ref: account };
            const response = await fetch(`${serverUrl}/v4/connect/qualified/configuration?target=${encodeURIComponent(JSON.stringify(target))}`, { headers: custodianHeaders });
            if (response.status === 404) return null;
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse(body);
          },
          publishCredentialHealth: async ({ patch }) => {
            const response = await fetch(`${serverUrl}/v4/connect/qualified/credential/health`, {
              method: 'PATCH', headers: custodianHeaders, body: JSON.stringify(patch),
            });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountCredentialMutationSuccessV4Schema.parse(body);
          },
          configuration: { read: async () => null, secrets: { admit: async () => {}, has: async () => false, read: async () => null } },
          openContent: ({ kind, envelope }) => openQualifiedConnectedAccountContentEnvelope({
            kind, envelope, accountMode: 'plain',
          }),
          sealCredentialContent: (_mode, payload) => sealQualifiedConnectedAccountContentEnvelope({
            kind: 'credential', accountMode: 'plain', payload, randomBytes,
          }),
        });

        await established.refreshExportProjection({ account });
        if (vendor === 'muse') {
          const saved = await fetch(`${serverUrl}/v4/connect/qualified/credential?ref=${encodeURIComponent(JSON.stringify(account))}`, { headers: custodianHeaders });
          const snapshot = QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(await saved.json());
          expect(snapshot.exportProjection?.directExportContract).not.toBeNull();
          if (!snapshot.exportProjection) throw new Error('Expected the stored owner export contract');
          // This projection was written when absent and malformed expiry both refused.
          const failure = await fetch(`${serverUrl}/v4/connect/qualified/credential/health`, {
            method: 'PATCH', headers: custodianHeaders, body: JSON.stringify({
              ref: account,
              expectedCredentialRevision: initialWrite.credentialRevision,
              expectedConfigurationRevision: initialWrite.configurationRevision,
              health: { v: 1, status: 'connected', reconnectRequired: false },
              exportProjection: { ...snapshot.exportProjection, directExportFailure: { code: 'access_only_expiry_unavailable' } },
            }),
          });
          expect(failure.status, await failure.text()).toBe(200);
        }

        const patchHealth = async (status: 'connected' | 'refresh_failed_retryable' | 'needs_reauth') => {
          const response = await fetch(`${serverUrl}/v4/connect/qualified/credential/health`, {
            method: 'PATCH',
            headers: custodianHeaders,
            body: JSON.stringify({
              ref: account,
              expectedCredentialRevision: initialWrite.credentialRevision,
              expectedConfigurationRevision: initialWrite.configurationRevision,
              health: {
                v: 1,
                status,
                reconnectRequired: status === 'needs_reauth',
                ...(status !== 'connected' ? { providerErrorCode: `${vendor}_unavailable` } : {}),
              },
            }),
          });
          expect(response.status, JSON.stringify(await response.text())).toBe(200);
        };

        if (initialHealth !== 'connected') {
          await patchHealth(initialHealth);
        }

        // Create the real Team credential resource + Direct grants for both recipients via the real HTTP route.
        await getOrCreateServerIdentityId(process.env);
        const resourceId = crypto.randomUUID();
        const displayName = plainPrivateLabel(`Shared ${vendor} token`);
        const candidateResponse = await fetch(`${serverUrl}${TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.sources.list']}`, {
          method: 'POST', headers: custodianHeaders, body: JSON.stringify({ teamId: team.id }),
        });
        expect(candidateResponse.status).toBe(200);
        const { candidates } = TeamCredentialSourceCandidateListOutputV1Schema.parse(await candidateResponse.json());
        const candidate = candidates.find(({ source }) => source.kind === 'connected_account'
          && source.credentialIncarnation === storedRow.id);
        expect(candidate).toMatchObject({ directExportSupport: 'supported', offeredByResourceId: null });
        if (!candidate) throw new Error('Expected the owner’s Connected Account in the share chooser');
        const createPayload = TeamCredentialResourceCreateInputV1Schema.parse({
          resourceId,
          teamId: team.id,
          displayName,
          source: candidate.source,
          deliveryPolicy: { preferredAllowedModes: ['direct'] },
          sessionUsePolicy: 'team_visibility_required',
          brokerPlacement: null,
          requestPolicy: null,
          allMembersAllowedRoutes: null,
          groupGrants: [],
          memberGrants: [
            { teamMembershipId: membershipOne!.id, allowedRoutes: ['direct'] },
            { teamMembershipId: membershipTwo!.id, allowedRoutes: ['direct'] },
          ],
          usageLimits: [],
        });
        const createResponse = await fetch(`${serverUrl}${TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.create']}`, {
          method: 'POST',
          headers: custodianHeaders,
          body: JSON.stringify(createPayload),
        });
        const createBody = await createResponse.json();
        expect(createResponse.status, JSON.stringify(createBody)).toBe(200);
        expect(candidate.directExportFailure).toBeUndefined();

        const homeDomainAction: NonNullable<ActionExecutorDeps['homeDomainAction']> = async request => {
          const path = TEAM_CREDENTIAL_ACTION_PATHS_V1[request.actionId as keyof typeof TEAM_CREDENTIAL_ACTION_PATHS_V1];
          const response = await fetch(`${serverUrl}${path}`, {
            method: 'POST', headers: custodianHeaders, body: JSON.stringify(request.input),
          });
          return await response.json();
        };

        const reconciler = createDaemonTeamCredentialDirectMaterialReconciler({
          shareAdmission: plainShareAdmission(), token: 'custodian',
          accountId: custodian!.id,
          homeDomainAction,
          establishedRuntimeOwner: established,
          listAccounts: async (requestedService) => {
            const response = await fetch(
              `${serverUrl}/v4/connect/qualified/accounts?service=${encodeURIComponent(JSON.stringify(requestedService))}`,
              { headers: custodianHeaders },
            );
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountListResponseV4Schema.parse(body);
          },
          readGroup: async () => null,
          resolveProviderSource: async () => null,
          serverUrl,
        });

        const readPreparation = async () => {
          const response = await fetch(
            `${serverUrl}/v2/teams/${team.id}/credential-resources/${resourceId}/direct-material?view=readiness`,
            { headers: custodianHeaders },
          );
          const body = await response.json();
          expect(response.status, JSON.stringify(body)).toBe(200);
          return TeamCredentialPreparationOutputV1Schema.parse(body);
        };

        const readRecipientCatalogEntry = async (recipientToken: (typeof recipientTokens)[number]) => {
          const response = await fetch(`${serverUrl}${TEAM_CREDENTIAL_ACTION_PATHS_V1['teams.credentials.entitled.list']}`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${recipientToken}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ teamId: team.id }),
          });
          const body = await response.json();
          expect(response.status, JSON.stringify(body)).toBe(200);
          const page = TeamCredentialResourceEntitledPageV1Schema.parse(body);
          const entry = page.resources.find(row => row.id === resourceId);
          expect(entry, JSON.stringify(page)).toBeDefined();
          return entry!;
        };

        // Run real custodian reconciliation.
        const firstPass = TeamCredentialDirectMaterialReconcileOutputV1Schema.parse(await reconciler.reconcile('account-changes'));
        expect(firstPass.failures).toEqual([]);
        expect(await readPreparation()).toEqual({ status: 'ready', reason: null, counts: { pending: 0 } });
        for (const recipientToken of recipientTokens) {
          const read = await readRecipientCatalogEntry(recipientToken);
          expect(read.readiness).toEqual({ kind: 'available' });
          expect(read.directMaterialState).toBe('current');
          expect(read.connectedServiceSelections).toHaveLength(1);
        }

        // For Vercel: donor static token transitions to refresh_failed_retryable after initial delivery.
        // Subsequent custodian reconciliation MUST preserve delivered Direct material instead of withdrawing it.
        if (degradeAfterDelivery) {
          await patchHealth('refresh_failed_retryable');
          const afterDegrade = TeamCredentialDirectMaterialReconcileOutputV1Schema.parse(await reconciler.reconcile('account-changes'));
          expect(afterDegrade.failures).toEqual([]);
          expect(await readPreparation()).toEqual({ status: 'ready', reason: null, counts: { pending: 0 } });
          for (const recipientToken of recipientTokens) {
            const read = await readRecipientCatalogEntry(recipientToken);
            expect(read.readiness).toEqual({ kind: 'available' });
            expect(read.directMaterialState).toBe('current');
            expect(read.connectedServiceSelections).toHaveLength(1);
          }
        }

        // A second daemon on the same custodian Account without this plugin loaded
        // (or during registry invalidation) MUST NOT withdraw the already-published
        // Direct material when it wakes on account-changes or registry-invalidated.
        const emptyRegistry = {
          connectedAccountContributions: createConnectedAccountContributionRegistry({
            descriptors: [],
            activateOnDemand: async () => { throw new Error('Direct export does not activate a plugin runtime'); },
            readRegistrations: () => [],
            readPluginOccurrenceId: () => `${service.pluginId}:absent`,
            readPluginSourceCustody: () => ({
              kind: 'bundled_first_party',
              packagedRuntime: { kind: 'source_declaration', packageName: `@happier-dev/${vendor}` },
            }),
            isPluginOccurrenceCurrent: () => false,
          }),
        };
        const secondaryEstablished = createConnectedAccountEstablishedRuntimeOwner({
          reloadController: {
            acquireRuntimeRegistry: async () => ({ registry: emptyRegistry, release: async () => {} }),
            isRuntimeRegistryCurrent: captured => captured === emptyRegistry,
          },
          readScope: createEstablishedAccountReadScope({}),
          getAccountEncryptionMode: async () => 'plain',
          readCredential: async () => {
            const response = await fetch(`${serverUrl}/v4/connect/qualified/credential?ref=${encodeURIComponent(JSON.stringify(account))}`, { headers: custodianHeaders });
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountCredentialSnapshotV4Schema.parse(body);
          },
          readConfiguration: async () => {
            const target = { kind: 'account', ref: account };
            const response = await fetch(`${serverUrl}/v4/connect/qualified/configuration?target=${encodeURIComponent(JSON.stringify(target))}`, { headers: custodianHeaders });
            if (response.status === 404) return null;
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountConfigurationSnapshotV4Schema.parse(body);
          },
          configuration: { read: async () => null, secrets: { admit: async () => {}, has: async () => false, read: async () => null } },
          openContent: ({ kind, envelope }) => openQualifiedConnectedAccountContentEnvelope({
            kind, envelope, accountMode: 'plain',
          }),
          sealCredentialContent: (_mode, payload) => sealQualifiedConnectedAccountContentEnvelope({
            kind: 'credential', accountMode: 'plain', payload, randomBytes,
          }),
        });
        const secondaryReconciler = createDaemonTeamCredentialDirectMaterialReconciler({
          shareAdmission: plainShareAdmission(), token: 'custodian',
          accountId: custodian!.id,
          homeDomainAction,
          establishedRuntimeOwner: secondaryEstablished,
          listAccounts: async (requestedService) => {
            const response = await fetch(
              `${serverUrl}/v4/connect/qualified/accounts?service=${encodeURIComponent(JSON.stringify(requestedService))}`,
              { headers: custodianHeaders },
            );
            const body = await response.json();
            expect(response.status, JSON.stringify(body)).toBe(200);
            return QualifiedConnectedAccountListResponseV4Schema.parse(body);
          },
          readGroup: async () => null,
          resolveProviderSource: async () => null,
          serverUrl,
        });
        const secondaryPass = TeamCredentialDirectMaterialReconcileOutputV1Schema.parse(await secondaryReconciler.reconcile('account-changes'));
        expect(secondaryPass.failures).toEqual([expect.objectContaining({ reason: 'source_unavailable' })]);
        expect(await readPreparation()).toEqual({ status: 'ready', reason: null, counts: { pending: 0 } });
        for (const recipientToken of recipientTokens) {
          const read = await readRecipientCatalogEntry(recipientToken);
          expect(read.readiness).toEqual({ kind: 'available' });
          expect(read.directMaterialState).toBe('current');
          expect(read.connectedServiceSelections).toHaveLength(1);
        }

        // Recipient 1 opens the delivered Direct material through the real requester client.
        const session = await db.session.create({ data: {
          accountId: recipientOne!.id, tag: `direct-${vendor}-${crypto.randomUUID()}`, metadata: '{}', encryptionMode: 'plain',
          currentStorageState: 'hosted', metadataLayoutVersion: 1, agentState: null, active: true,
        } });
        const purpose = vendor === 'muse'
          ? { consumer: { pluginId: service.pluginId, localId: 'muse' }, purpose: 'muse-native' }
          : { consumer: { pluginId: 'example.deploy', localId: 'runtime' }, purpose: 'deploy.manage' };
        await db.sessionTeamCredentialBinding.create({ data: {
          sessionId: session.id, slotKind: 'connected_service_purpose:direct',
          slotKey: Buffer.from(encodeSessionTeamCredentialSlotKeyV1({ kind: 'connected_service_purpose', purpose })),
          resourceId, resourceRevision: 1,
        } });
        await db.sessionGrant.create({ data: {
          principalKind: 'team', sessionId: session.id, teamId: team.id, accessLevel: 'edit',
          canApprovePermissions: false, effectiveAt: new Date(),
        } });
        const client = createRequesterTeamCredentialDirectMaterialClient({
          credentials: { token: 'recipient-1', encryption: null },
          serverHttpBaseUrl: serverUrl,
          readAccountEncryptionMode: async () => 'plain',
        });
        const opened = await client.open({
          teamId: team.id, resourceId,
          consumer: { kind: 'session', sessionId: session.id },
          slot: { kind: 'connected_service_purpose', purpose },
          disclosedMember: account,
        });
        expect(opened.ok, JSON.stringify(opened)).toBe(true);
        expect(opened).toMatchObject({
          payload: { material: {
            kind: 'qualified_connected_account',
            credential: { v: 1 },
            configuration: vendor === 'muse' ? null : { values: configurationValues },
          } },
        });
        if (!opened.ok || opened.payload.material.kind !== 'qualified_connected_account') {
          throw new Error('Expected delivered Connected Account material');
        }
        expect(opened.payload.material.credential.values).toEqual(vendor === 'muse' ? museAccessValues : { token: tokenValue });

        // Safety invariant: needs_reauth is NOT usable and MUST still withdraw/refuse Direct delivery.
        await patchHealth('needs_reauth');
        const afterReauth = TeamCredentialDirectMaterialReconcileOutputV1Schema.parse(await reconciler.reconcile('account-changes'));
        expect(afterReauth.failures).toEqual([expect.objectContaining({ reason: 'source_unavailable' })]);
        expect(await readPreparation()).toEqual({ status: 'not_ready', reason: 'preparation_pending', counts: { pending: 2 } });
      } finally {
        await app.close();
      }
    },
  );
});
