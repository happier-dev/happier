import type { ConnectedAccountMaterialCurrentness } from '@happier-dev/cli-common/connectedAccounts';
import { computeCanonicalDomainSeparatedDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol';
import { projectConnectedAccountLendableMaterialV1, readConnectedAccountAccessOnlyExpiryMsV1 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';
import { compareProviderCanonicalStringsV1 } from '@happier-dev/protocol/providers/canonicalOrderV1';
import { TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1, computeTeamCredentialConnectedAccountSourceVersionV1, computeTeamCredentialPoolMemberSourceVersionV1, computeTeamCredentialProviderCredentialSlotSourceVersionV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import type { TeamCredentialDirectMaterialPayloadV1, TeamCredentialSourceBindingV1, TeamCredentialSourceMemberV1 } from '@happier-dev/protocol/teams';

import type {
  QualifiedConnectedAccountMaterialSnapshot,
} from '@/daemon/connectedServices/qualifiedConnectedAccountEstablishedRuntimeOwner';
import type { ProviderResolvedCredential } from '@/providers/spawn/credentials';
import { QualifiedConnectedAccountMaterialError } from '@/daemon/connectedServices/qualifiedConnectedAccountMaterialError';
import type {
  ProviderConnectionDirectSourceSnapshot,
} from './providerConnectionSource';

type ConnectedAccountSource = Extract<
  TeamCredentialSourceBindingV1,
  { kind: 'connected_account' }
>;
type ConnectedPoolSource = Extract<
  TeamCredentialSourceBindingV1,
  { kind: 'connected_pool' }
>;
type ProviderConnectionSource = Extract<
  TeamCredentialSourceBindingV1,
  { kind: 'provider_connection' }
>;
type DirectMaterial = TeamCredentialDirectMaterialPayloadV1['material'];
export type TeamCredentialSourceStatus = ConnectedAccountMaterialCurrentness;

/**
 * Consumer-safe projection of one exact source snapshot. Mutable source facts
 * stay captured in the owner closure. Broker consumers receive only this
 * opaque member/version/currentness view; direct delivery receives material
 * separately through `TeamCredentialSourceSnapshot`.
 */
export type TeamCredentialSourceCurrentness = Readonly<{
  sourceMember: TeamCredentialSourceMemberV1;
  sourceVersion: string;
  readCurrentness(): Promise<TeamCredentialSourceStatus>;
  isCurrent(): Promise<boolean>;
}>;

export type TeamCredentialSourceSnapshot<
  TMaterial extends DirectMaterial = DirectMaterial,
> = Readonly<{
  currentness: TeamCredentialSourceCurrentness;
  material: TMaterial;
}>;

type ConnectedAccountDirectMaterial = Extract<
  DirectMaterial,
  { kind: 'qualified_connected_account' }
>;
type ProviderDirectMaterial = Extract<
  DirectMaterial,
  { kind: 'provider_api_key' }
>;

function connectedAccountMember(
  account: QualifiedConnectedAccountRef,
): Extract<TeamCredentialSourceMemberV1, { kind: 'connected_account' }> {
  return Object.freeze({
    kind: 'connected_account',
    service: Object.freeze({ ...account.service }),
    connectedAccountId: account.accountId,
  });
}

function accountMaterial(
  snapshot: QualifiedConnectedAccountMaterialSnapshot,
): ConnectedAccountDirectMaterial | null {
  if (snapshot.accessOnlyExport && snapshot.directExportFailure) {
    throw new QualifiedConnectedAccountMaterialError(snapshot.directExportFailure.code,
      snapshot.directExportFailure.message ?? snapshot.directExportFailure.code);
  }
  const lendable = projectConnectedAccountLendableMaterialV1({ ...snapshot, nowMs: Date.now() });
  if (!lendable.ok) return null;
  return Object.freeze({
    kind: 'qualified_connected_account',
    credential: lendable.credential,
    // Only a direct (static secret) record carries its configuration.
    configuration: snapshot.accessOnlyExport ? null : snapshot.configuration,
    authenticationModeId: snapshot.authenticationModeId,
  });
}

function connectedAccountVersion(input: Readonly<{
  account: QualifiedConnectedAccountRef;
  credentialIncarnation: string;
  member: Extract<TeamCredentialSourceMemberV1, { kind: 'connected_account' }>;
  material: QualifiedConnectedAccountMaterialSnapshot;
}>): string {
  const directContributionContract = computeCanonicalDomainSeparatedDigest(
    input.material.accessOnlyExport?.contractVersion ?? TEAM_CREDENTIAL_MANUAL_CONNECTED_ACCOUNT_DIRECT_CONTRACT_V1,
    [input.material.contributionContractVersion],
  );
  return computeTeamCredentialConnectedAccountSourceVersionV1({
    sourceAccountId: input.account.accountId,
    credentialIncarnation: input.credentialIncarnation,
    sourceMember: input.member,
    credentialRevision: input.material.credentialRevision,
    configurationRevision: input.material.configurationRevision,
    authenticationModeId: input.material.authenticationModeId,
    contributionContractVersion: directContributionContract,
    // A rotated Saved Secret held key is new direct material, like a changed private configuration.
    privateConfigurationFingerprint: input.material.credentialSecretFingerprint
      ? computeCanonicalDomainSeparatedDigest('happier.team-credential-private-material.v1',
        [input.material.serviceConfigurationFingerprint ?? 'none', input.material.credentialSecretFingerprint])
      : input.material.serviceConfigurationFingerprint,
  });
}

function isAccessTokenCurrent(
  declaration: QualifiedConnectedAccountMaterialSnapshot['accessOnlyExport'],
  material: ConnectedAccountDirectMaterial,
): boolean {
  return !declaration || (readConnectedAccountAccessOnlyExpiryMsV1(declaration, material.credential) ?? 0) > Date.now();
}

function createSourceCurrentness(
  sourceMember: TeamCredentialSourceMemberV1,
  sourceVersion: string,
  check: () => Promise<TeamCredentialSourceStatus>,
): TeamCredentialSourceCurrentness {
  async function readCurrentness(): Promise<TeamCredentialSourceStatus> {
    try {
      return await check();
    } catch {
      return 'unavailable';
    }
  }
  return Object.freeze({
    sourceMember,
    sourceVersion,
    readCurrentness,
    async isCurrent() {
      return await readCurrentness() === 'current';
    },
  });
}

async function readConnectedAccountCurrentness(
  snapshot: QualifiedConnectedAccountMaterialSnapshot,
  material: ConnectedAccountDirectMaterial,
  isPersistedSourceCurrent: () => boolean | Promise<boolean>,
): Promise<TeamCredentialSourceStatus> {
  if (!isAccessTokenCurrent(snapshot.accessOnlyExport, material) || !await isPersistedSourceCurrent()) {
    return 'changed';
  }
  return await snapshot.readCurrentness();
}

export function createConnectedAccountTeamCredentialSourceSnapshot(input: Readonly<{
  source: ConnectedAccountSource;
  material: QualifiedConnectedAccountMaterialSnapshot;
  authenticationKind: 'manual' | 'oauth' | 'native';
  isPersistedSourceCurrent(source: ConnectedAccountSource): boolean | Promise<boolean>;
}>): TeamCredentialSourceSnapshot<ConnectedAccountDirectMaterial> | null {
  if (input.authenticationKind !== 'manual' && !input.material.accessOnlyExport) return null;
  const material = accountMaterial(input.material);
  if (!material) return null;
  const account = input.source.target.account;
  const member = connectedAccountMember(account);
  const sourceVersion = connectedAccountVersion({
    account,
    credentialIncarnation: input.source.credentialIncarnation,
    member,
    material: input.material,
  });
  const currentness = createSourceCurrentness(member, sourceVersion, () =>
    readConnectedAccountCurrentness(input.material, material, () => input.isPersistedSourceCurrent(input.source)));
  return Object.freeze({
    currentness,
    material,
  });
}

export function createConnectedPoolMemberTeamCredentialSourceSnapshot(input: Readonly<{
  source: ConnectedPoolSource;
  sourceAccount: QualifiedConnectedAccountRef;
  sourceCredentialIncarnation: string;
  memberEnabled: boolean;
  material: QualifiedConnectedAccountMaterialSnapshot;
  authenticationKind: 'manual' | 'oauth' | 'native';
  isPersistedSourceCurrent(source: ConnectedPoolSource): boolean | Promise<boolean>;
}>): TeamCredentialSourceSnapshot<ConnectedAccountDirectMaterial> | null {
  if (
    (input.authenticationKind !== 'manual' && !input.material.accessOnlyExport)
    || input.source.target.service.pluginId !== input.sourceAccount.service.pluginId
    || input.source.target.service.localId !== input.sourceAccount.service.localId
  ) {
    return null;
  }
  const material = accountMaterial(input.material);
  if (!material) return null;
  const member = connectedAccountMember(input.sourceAccount);
  const accountVersion = connectedAccountVersion({
    account: input.sourceAccount,
    credentialIncarnation: input.sourceCredentialIncarnation,
    member,
    material: input.material,
  });
  const sourceVersion = computeTeamCredentialPoolMemberSourceVersionV1({
    connectedAccountSourceVersion: accountVersion,
    poolIncarnation: input.source.poolIncarnation,
    memberEnabled: input.memberEnabled,
  });
  const currentness = createSourceCurrentness(member, sourceVersion, async () =>
    input.memberEnabled
      ? await readConnectedAccountCurrentness(input.material, material, () => input.isPersistedSourceCurrent(input.source))
      : 'changed');
  return Object.freeze({
    currentness,
    material,
  });
}

function stableHeaders(headers: Readonly<Record<string, string>>): string {
  return JSON.stringify(
    Object.entries(headers).sort(([left], [right]) => compareProviderCanonicalStringsV1(left, right)),
  );
}

export function createProviderConnectionTeamCredentialSourceSnapshot(input: Readonly<{
  sourceAccountId: string;
  expected: ProviderConnectionDirectSourceSnapshot;
  resolvedCredential: ProviderResolvedCredential;
  isPersistedSourceCurrent(source: ProviderConnectionSource): boolean | Promise<boolean>;
  isProviderSourceCurrent(expected: ProviderConnectionDirectSourceSnapshot): boolean | Promise<boolean>;
}>): TeamCredentialSourceSnapshot<ProviderDirectMaterial> | null {
  if (
    input.resolvedCredential.kind !== 'apiKey'
    || input.expected.credentialRef.reference.kind !== 'apiKey'
  ) {
    return null;
  }
  const source = input.expected.source;
  const member = Object.freeze({
    kind: 'provider_credential_slot' as const,
    connectionId: source.connectionId,
    credentialSlotId: source.credentialSlotId,
  });
  const providerConnectionRevision = computeCanonicalDomainSeparatedDigest(
    'happier.team-credential-provider-source-currentness.v1',
    [
      String(input.expected.connectionRevision),
      source.connectionSecurityFingerprint,
      ...(input.expected.provider ? [
        input.expected.provider.identity.pluginId,
        input.expected.provider.identity.localId,
        String(input.expected.provider.definitionRevision),
      ] : ['custom', createCanonicalJsonSigningInput(input.expected.custom)]),
      input.expected.endpointSetFingerprint,
      input.expected.grantFingerprint,
      input.expected.activationOccurrenceId ?? 'no-activation-occurrence',
      JSON.stringify(input.expected.directEndpoints.map(endpoint => [endpoint.endpointTemplateId, endpoint.normalizedUrl,
        endpoint.protocol, stableHeaders(endpoint.publicHeaders), endpoint.credentialTransport.id])),
    ],
  );
  const sourceVersion = computeTeamCredentialProviderCredentialSlotSourceVersionV1({
    sourceAccountId: input.sourceAccountId,
    sourceMember: member,
    providerConnectionRevision,
    machineBinding: input.expected.machineId,
    savedSecretFingerprint:
      input.expected.credentialRef.reference.secretRecordFingerprint,
    credentialTransport: 'api_key',
  });
  const currentness = createSourceCurrentness(member, sourceVersion, async () =>
    await input.isPersistedSourceCurrent(source) && await input.isProviderSourceCurrent(input.expected)
      ? 'current' : 'changed');
  return Object.freeze({
    currentness,
    material: Object.freeze({
      kind: 'provider_api_key',
      value: input.resolvedCredential.value,
      runtimeBinding: Object.freeze({
        ...(input.expected.provider === null ? { provider: null, custom: input.expected.custom } : {
          provider: input.expected.provider,
        }),
        endpoints: input.expected.directEndpoints.map(endpoint => ({
          endpointTemplateId: endpoint.endpointTemplateId,
          normalizedUrl: endpoint.normalizedUrl,
          protocol: endpoint.protocol,
          publicHeaders: endpoint.publicHeaders,
          credentialTransport: endpoint.credentialTransport,
        })),
      }),
    }),
  });
}
