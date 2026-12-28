import { afterAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';

import {
  ProviderAccountUsageSnapshotV1Schema,
  buildProviderAccountUsageRecordId,
  buildQualifiedPluginContributionKey,
  openProviderAccountUsageSnapshotCiphertext,
  sealProviderAccountUsageSnapshot,
  type ProviderAccountUsageRecordKeyV1,
} from '@happier-dev/protocol';
import {
  QualifiedProviderAccountUsageRecordResponseV4Schema,
  QualifiedProviderAccountUsageWriteSuccessV4Schema,
  QualifiedProviderAccountUsageWriteV4Schema,
} from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4';

import { createRunDirs } from '../../src/testkit/runDir';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createTestAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { readEncryptedAccountWritePolicy } from '../../src/testkit/accountSettings';
import {
  createConnectedServiceProfile,
  resolveQualifiedConnectedAccountServiceForLegacyServiceId,
} from '../../src/testkit/connectedServicesRecovery';

const run = createRunDirs({ runLabel: 'core' });

describe('core e2e: connected services quotas sealed snapshot round-trip', () => {
  let server: StartedServer | null = null;

  afterAll(async () => {
    await server?.stop().catch(() => {});
  });

  it('stores and returns a sealed provider-account usage snapshot without decrypting it', async () => {
    const testDir = run.testDir('provider-account-usage-sealed-roundtrip');
    server = await startServerLight({
      testDir,
      dbProvider: 'sqlite',
      extraEnv: {
        HAPPIER_FEATURE_CONNECTED_SERVICES_QUOTAS__ENABLED: '1',
      },
    });

    const serverBaseUrl = server.baseUrl;
    const auth = await createTestAuth(serverBaseUrl);

    const material = { type: 'legacy' as const, secret: auth.accountSigningSeed };
    const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl: serverBaseUrl, token: auth.token });
    const serviceId = 'openai-codex';
    const profileId = 'work';
    const providerAccountId = 'acct-quota-roundtrip';
    const ref = { service: resolveQualifiedConnectedAccountServiceForLegacyServiceId(serviceId), accountId: profileId };
    const source = { ref, bindingKind: 'account' as const };
    const credentialRevision = await createConnectedServiceProfile({
      fixture: { serverBaseUrl, auth, accountSecret: material.secret },
      serviceId,
      profileId,
      providerEmail: 'user@example.test',
      providerAccountId,
    });
    const now = Date.now();
    const recordKey = {
      providerId: buildQualifiedPluginContributionKey(ref.service),
      accountSubjectId: providerAccountId,
      subjectKind: 'account',
      quotaScope: 'account',
    } satisfies ProviderAccountUsageRecordKeyV1;
    const snapshot = ProviderAccountUsageSnapshotV1Schema.parse({
      v: 1,
      recordId: buildProviderAccountUsageRecordId(recordKey),
      recordKey,
      providerId: recordKey.providerId,
      accountSubject: { kind: 'providerSubject', id: recordKey.accountSubjectId },
      observedAtMs: now,
      fetchedAtMs: now,
      staleAfterMs: 60_000,
      source: 'connectedServiceProbe',
      confidence: 'confirmed',
      state: 'loaded_data',
      planLabel: 'Pro',
      accountLabel: 'user@example.test',
      meters: [
        {
          meterId: 'weekly',
          label: 'Weekly',
          used: 82,
          limit: 100,
          unit: 'count',
          utilizationPct: null,
          resetsAt: null,
          status: 'ok',
          details: {},
        },
      ],
    });

    const sealedPayload = sealProviderAccountUsageSnapshot({ writePolicy, material, snapshot, randomBytes });
    const route = `${serverBaseUrl}/v4/connect/qualified/provider-account-usage`;
    const headers = { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
    const put = await fetchJson<unknown>(route, {
      method: 'POST',
      headers,
      body: JSON.stringify(QualifiedProviderAccountUsageWriteV4Schema.parse({
        source,
        expectedCredentialRevision: credentialRevision,
        expectedConfigurationRevision: null,
        recordId: snapshot.recordId,
        recordKey,
        payloadMode: 'sealed_account_scoped_v1',
        sealedPayload,
        status: 'ok',
        fetchedAt: snapshot.fetchedAtMs,
        staleAfterMs: snapshot.staleAfterMs,
      })),
      timeoutMs: 20_000,
    });
    expect(put.status).toBe(200);
    expect(QualifiedProviderAccountUsageWriteSuccessV4Schema.parse(put.data)).toMatchObject({
      success: true,
      source: { status: 'linked' },
    });

    const get = await fetchJson<unknown>(`${route}/record?${new URLSearchParams({ recordId: snapshot.recordId })}`, {
      method: 'GET',
      headers,
      timeoutMs: 20_000,
    });
    expect(get.status).toBe(200);
    const record = QualifiedProviderAccountUsageRecordResponseV4Schema.parse(get.data);
    expect(record.sources).toContainEqual(source);
    if (record.content.t !== 'encrypted') throw new Error('Expected the Home to return the sealed usage snapshot');
    expect(record.content.c).toBe(sealedPayload.ciphertext);

    const opened = openProviderAccountUsageSnapshotCiphertext({ material, ciphertext: record.content.c });
    expect(opened?.value).toEqual(snapshot);
  }, 240_000);
});
