import { admitAccountWritePolicy } from '../crypto/accountScopedCipher.js';
import { expect, it } from 'vitest';
import {
  parseBuiltInLegacyConnectedServiceQuotaSnapshotV1,
  parseQualifiedConnectedAccountCredentialPlaintextV1,
  projectQualifiedConnectedAccountCredentialPlaintextV1,
  parseBuiltInLegacyProviderAccountUsageSnapshotV1,
} from './legacyConnectedServiceCompatibility.js';
import { openQualifiedConnectedAccountContentEnvelope, sealQualifiedConnectedAccountContentEnvelope } from './qualifiedConnectedAccountContentEnvelope.js';
import { ConnectedServiceCredentialRecordV1Schema, ConnectedServiceQuotaSnapshotV1Schema } from './connectedServiceSchemas.js';

// Existing current-0.2 quota vector from the compatibility owner test. The
// predecessor credit kind and providerCreditId are translation, not extras.
const recoveryCredits = { kind: 'usage_limit_resets', availableCount: 1, totalCount: 2,
  source: 'provider_api', confidence: 'exact', credits: [{ providerCreditId: 'credit_123',
    kind: 'rate_limit_reset', status: 'available', expiresAtMs: 1700100000000 }] };
const meter = { meterId: 'five-hour', label: 'Five hour', used: 20, limit: 100, unit: 'credits',
  utilizationPct: 20, resetsAt: 1700100000000, status: 'ok', details: {} };
const quota = { v: 1, serviceId: 'openai-codex', profileId: 'work', fetchedAt: 1700000000000,
  staleAfterMs: 300000, planLabel: null, accountLabel: null, recoveryCredits, meters: [meter] };
const usage = { v: 1, recordId: 'paug_v1_D2ZqLYLAeVljfsjZqAF45dBhrB9Dkihcs1x1QuJJZxE', recordKey: {
  providerId: 'codex', accountSubjectId: 'acct_123', subjectKind: 'account', quotaScope: 'account' },
  providerId: 'codex', accountSubject: { kind: 'providerSubject', id: 'acct_123' },
  observedAtMs: 1700000000000, fetchedAtMs: 1700000000000, staleAfterMs: 300000,
  source: 'providerHttp', confidence: 'confirmed', state: 'loaded_data', recoveryCredits, meters: [meter] };

it('reads annotated current and predecessor quota/usage without losing translated credit identity', () => {
  const canonical = parseBuiltInLegacyConnectedServiceQuotaSnapshotV1(quota);
  const canonicalUsage = parseBuiltInLegacyProviderAccountUsageSnapshotV1(usage);
  expect(canonical.recoveryCredits?.credits[0]?.id).toBe('credit_123');
  const annotations = { ...recoveryCredits, retired: true,
    credits: recoveryCredits.credits.map(credit => ({ ...credit, retired: true })) };
  expect(parseBuiltInLegacyConnectedServiceQuotaSnapshotV1({ ...quota, retired: true,
    recoveryCredits: annotations, meters: [{ ...meter, retired: true }] })).toEqual(canonical);
  expect(parseBuiltInLegacyProviderAccountUsageSnapshotV1({ ...usage, retired: true, recoveryCredits: annotations,
    recordKey: { ...usage.recordKey, retired: true }, accountSubject: { ...usage.accountSubject, retired: true } }))
    .toEqual(canonicalUsage);
  expect(parseBuiltInLegacyConnectedServiceQuotaSnapshotV1({ ...canonical, retired: true })).toEqual(canonical);
  expect(ConnectedServiceQuotaSnapshotV1Schema.safeParse({ ...canonical,
    recoveryCredits: { ...canonical.recoveryCredits, retired: true } }).success).toBe(false);
  expect(() => parseBuiltInLegacyConnectedServiceQuotaSnapshotV1({ ...quota,
    recoveryCredits: { ...annotations, totalCount: 0 } })).toThrow();
});

// Recorded producer: b1d15a8:packages/protocol/src/connect/buildConnectedServiceCredentialRecord.ts.
// Keep its stored root (including oauth:null and token.raw:null), not a current payload fixture.
it.each([
  ['anthropic', 'happier.agent.claude'],
  ['openai', 'happier.voice.openai'],
])('reads the released %s API key as the runtime token in both storage modes', (serviceId, pluginId) => {
  const record = { v: 1, serviceId, profileId: 'work', createdAt: 1, updatedAt: 1,
    expiresAt: null, kind: 'token', oauth: null,
    token: { token: 'dummy-released-key', providerAccountId: null, providerEmail: null, raw: null } };
  const ref = { service: { pluginId, localId: serviceId }, accountId: 'work' };
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7) };
  for (const accountMode of ['plain', 'e2ee'] as const) {
    const envelope = sealQualifiedConnectedAccountContentEnvelope({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'credential', accountMode,
      material, payload: record, randomBytes: length => new Uint8Array(length).fill(2) });
    const plaintext = openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode,
      material, envelope });
    const payload = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
      authenticationModeId: 'api-key', plaintext });
    // Boolean assertion keeps even dummy credential bytes out of failure output.
    expect(payload.values.token === record.token.token).toBe(true);
    const projected = projectQualifiedConnectedAccountCredentialPlaintextV1({ ref,
      authenticationModeId: 'api-key', payload, now: 2 });
    expect(parseQualifiedConnectedAccountCredentialPlaintextV1({ ref,
      authenticationModeId: 'api-key', plaintext: projected })).toEqual(payload);
  }
});

it.each([
  { pluginId: 'happier.agent.codex', localId: 'openai-codex', accountMode: 'plain' },
  { pluginId: 'happier.agent.codex', localId: 'openai-codex', accountMode: 'e2ee' },
  { pluginId: 'happier.agent.claude', localId: 'claude-subscription', accountMode: 'e2ee' },
] as const)('opens a renewed $localId OAuth credential in a $accountMode Account', ({ pluginId, localId, accountMode }) => {
  const ref = { service: { pluginId, localId }, accountId: 'work' };
  const authenticationModeId = 'oauth';
  const stored = ConnectedServiceCredentialRecordV1Schema.parse(projectQualifiedConnectedAccountCredentialPlaintextV1({
    ref, authenticationModeId,
    payload: { v: 1, values: { accessToken: 'old-access', refreshToken: 'old-refresh', idToken: 'old-id', expiresAtMs: '1000' } },
    now: 1,
  }));
  if (stored.kind !== 'oauth') throw new Error('Expected OAuth compatibility record');

  // cli-v0.2.29 buildUpdatedOauthRecord keeps the previous raw bag when renewal supplies none.
  // Claude's released refresher supplies fresh plan metadata in its place.
  const renewed = ConnectedServiceCredentialRecordV1Schema.parse({
    ...stored,
    updatedAt: 2,
    expiresAt: 2000,
    oauth: {
      ...stored.oauth,
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
      idToken: null,
      raw: localId === 'openai-codex' ? stored.oauth.raw : { claudeAiOauth: { subscriptionType: 'max' } },
    },
  });
  const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7) };
  const envelope = sealQualifiedConnectedAccountContentEnvelope({
    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
    kind: 'credential', accountMode, material, payload: renewed,
    randomBytes: length => new Uint8Array(length).fill(2),
  });
  const plaintext = openQualifiedConnectedAccountContentEnvelope({ kind: 'credential', accountMode, material, envelope });
  const { values } = parseQualifiedConnectedAccountCredentialPlaintextV1({ ref, authenticationModeId, plaintext });
  expect(values.accessToken === 'new-access' && values.refreshToken === 'new-refresh').toBe(true);
  expect(values.expiresAtMs).toBe('2000');
  expect(values.idToken).toBeUndefined();
  if (localId === 'claude-subscription') expect(values.subscriptionType).toBe('max');

  expect(() => parseQualifiedConnectedAccountCredentialPlaintextV1({
    ref: { ...ref, accountId: 'other' }, authenticationModeId, plaintext,
  })).toThrow('connected_account_credential_legacy_assertion_mismatch');
});

it('refuses another provider account’s embedded credential in the same legacy profile', () => {
  const ref = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
  const authenticationModeId = 'oauth';
  const project = (providerAccountId: string) => ConnectedServiceCredentialRecordV1Schema.parse(
    projectQualifiedConnectedAccountCredentialPlaintextV1({
      ref, authenticationModeId, now: 1,
      payload: { v: 1, values: { providerAccountId, accessToken: 'access', refreshToken: 'refresh' } },
    }),
  );
  const stored = project('owner');
  const other = project('other');
  if (stored.kind !== 'oauth' || other.kind !== 'oauth') throw new Error('Expected OAuth compatibility records');
  const plaintext = { ...stored, oauth: { ...stored.oauth, raw: other.oauth.raw } };
  expect(() => parseQualifiedConnectedAccountCredentialPlaintextV1({
    ref, authenticationModeId, plaintext,
  })).toThrow('connected_account_credential_legacy_assertion_mismatch');
});
