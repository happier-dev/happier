import { randomBytes } from 'node:crypto';

import { readAuthTokenProvenance, RestrictedMachineCredentialScopeV1Schema } from '@happier-dev/protocol/auth/authToken';
import { loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { ENCRYPTED_DATA_KEY_V1_BYTES, XWING_DRAFT11_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { verifyHostedRestrictedRunGrantOriginV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { MACHINE_ACCESS_CLASS_READ_HEADER_V1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { MachinePublishedRowV1Schema } from '@happier-dev/protocol/machines/machineContentKeyTransitionV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { sealMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import type { ManagedRestrictedEnrollmentRegistrationV1, ManagedEnrollmentMachineMetadataV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import type { ManagedEnrollmentCorrelationV1 } from '@happier-dev/protocol/machines/managed/actionsV1';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { requestOriginHeaders } from '@/api/client/requestOrigin';
import { encodeBase64, encrypt } from '@/api/encryption';
import { decodeJwtPayload, readAccountIdFromToken, readAccountSignInIdFromToken } from '@/cloud/decodeJwtPayload';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { buildInstallationProofForMachine } from '@/daemon/identity/proof';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { initialMachineMetadata } from '@/daemon/machine/metadata';
import { readStoredCredentialCustodyForServerId, writeStoredCredentialsForServerId } from '@/persistence';

function mismatch(): never {
  throw Object.assign(new Error('Restricted enrollment does not match the admitted Home and installed guest.'), {
    code: 'AUTH_ENROLL_REMOTE_IDENTITY_MISMATCH',
  });
}

/** Validate the private registration against the locally held keys before sending the bearer. */
export async function verifyRestrictedBootstrapEnrollment(input: Readonly<{
  registration: ManagedRestrictedEnrollmentRegistrationV1;
  enrollment: ManagedEnrollmentCorrelationV1;
}>) {
  const { registration, enrollment } = input;
  const { token, installationBinding, accountMlDsa65Pk, accountXWingPk } = registration;
  const { accountSignature: _signature, ...expected } = installationBinding;
  const { accountId, homeId, machineId, installationId, installationEd25519Pk, installationXWingPk } = expected;
  const identity = await readOrCreateInstallationIdentity();
  if (identity.installationId !== installationId || registration.installationId !== installationId
    || identity.publicKey !== installationEd25519Pk || await readInstallationXWingPublicKey(identity) !== installationXWingPk
    || registration.managedId !== enrollment.managedId || enrollment.homeId !== homeId) mismatch();

  const payload = decodeJwtPayload(token);
  const extras = payload?.extras;
  const scope = RestrictedMachineCredentialScopeV1Schema.safeParse(payload?.restrictedMachine
    ?? (extras && typeof extras === 'object' && 'restrictedMachine' in extras ? extras.restrictedMachine : undefined));
  const provenance = readAuthTokenProvenance(payload, { allowLegacyHome: false })?.provenance;
  if (provenance?.kind !== 'restricted_machine' || readAccountIdFromToken(token) !== accountId || !readAccountSignInIdFromToken(token)
    || !scope.success || scope.data.homeId !== homeId || scope.data.machineId !== machineId || scope.data.installationId !== installationId
    || scope.data.managedEnrollment?.managedId !== enrollment.managedId || scope.data.managedEnrollment?.requestId !== enrollment.requestId) mismatch();

  const accountRecipient = decodeCanonicalBase64UrlFixedLength(accountXWingPk, XWING_DRAFT11_PUBLIC_KEY_BYTES);
  if (!accountRecipient || !await verifyMachineInstallationBindingV1({ binding: installationBinding, expected, accountMlDsa65Pk })) mismatch();
  const restrictedRunGrant = 'restrictedRunGrant' in registration ? registration.restrictedRunGrant : undefined;
  if (restrictedRunGrant) {
    const { v: _version, originProof, sealedContent, ...runScope } = restrictedRunGrant;
    if (runScope.managedId !== enrollment.managedId || runScope.homeId !== homeId || runScope.accountId !== accountId
      || runScope.machineId !== machineId || runScope.installationId !== installationId
      || runScope.runId !== enrollment.requestId || runScope.automationRunId !== enrollment.requestId
      || !await verifyHostedRestrictedRunGrantOriginV1({ scope: { ...runScope, installationEd25519Pk, installationXWingPk },
        sealedContent, proof: originProof, accountMlDsa65Pk })) mismatch();
  }
  return { registration, enrollment, expected, identity, accountRecipient, restrictedRunGrant };
}

export async function registerAndPersistRestrictedBootstrapEnrollment(input: Readonly<{
  verified: Awaited<ReturnType<typeof verifyRestrictedBootstrapEnrollment>>;
  runtimeOrigin: string;
  serverId: string;
  machineDisplayName?: string;
  initialMachineMetadata?: ManagedEnrollmentMachineMetadataV1;
  timeoutMs(): number;
  signal?: AbortSignal;
}>) {
  const { verified, runtimeOrigin, serverId, signal } = input;
  const { registration, enrollment, expected, identity, accountRecipient, restrictedRunGrant } = verified;
  const { token, installationBinding, accountMlDsa65Pk } = registration;
  const { accountId, machineId, homeId, installationId, installationXWingPk } = expected;
  const existing = await readStoredCredentialCustodyForServerId(serverId);
  if (existing && (existing.encryption || readAccountSignInIdFromToken(existing.token) !== readAccountSignInIdFromToken(token))) mismatch();
  const dataKey = randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
  try {
    signal?.throwIfAborted();
    const installationKey = await sealMachineInstallationDataKeyEnvelopeV1({ dataKey, binding: installationBinding,
      expected, accountMlDsa65Pk, scope: { purpose: 'machine' }, randomBytes });
    if (!installationKey) mismatch();
    const dataEncryptionKey = sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'machine', dataKey,
      recipientPublicKey: accountRecipient, kem: await loadXWingDraft11(), randomBytes });
    const proof = buildInstallationProofForMachine({ identity, machineId, token, contentPublicKey: accountRecipient, installationXWingPublicKey: installationXWingPk });
    const metadata = MachinePublishedMetadataV1Schema.parse({ ...initialMachineMetadata, ...input.initialMachineMetadata,
      ...(input.machineDisplayName ? { displayName: input.machineDisplayName } : {}) });
    const headers = { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), [MACHINE_ACCESS_CLASS_READ_HEADER_V1]: '1',
      ...requestOriginHeaders({ owner: 'machine-registration', purpose: 'register-machine', callSite: 'auth/restrictedBootstrapEnrollment' }),
      Authorization: `Bearer ${token}` };
    await axios.post(`${runtimeOrigin}/v1/machines`, {
      id: machineId, metadata: encodeBase64(encrypt(dataKey, 'dataKey', metadata)),
      dataEncryptionKey: encodeBase64(dataEncryptionKey), installationDataEncryptionKey: encodeBase64(installationKey),
      installationId, installationPublicKey: proof.installationPublicKey, installationXWingPublicKey: installationXWingPk,
      installationProof: proof.installationProof, contentPublicKeyFingerprint: proof.contentPublicKeyFingerprint,
      installationBinding, managedEnrollment: enrollment,
    }, { headers, timeout: input.timeoutMs(), signal });
    const { data } = await axios.get(`${runtimeOrigin}/v1/machines/${encodeURIComponent(machineId)}`,
      { headers, timeout: input.timeoutMs(), signal });
    const registered = MachinePublishedRowV1Schema.parse(data.machine);
    if (registered.accessClass !== 'restricted' || registered.storageMode !== 'e2ee' || registered.id !== machineId
      || registered.installationId !== installationId
      || registered.installationPublicKey !== Buffer.from(identity.publicKey, 'base64url').toString('base64')) mismatch();
    signal?.throwIfAborted();
    if (!await recordPairedInstallationBinding({ binding: installationBinding, token, homeServerIdentityId: homeId,
      accountMlDsa65PublicKey: Buffer.from(accountMlDsa65Pk, 'base64url') })) mismatch();
    await updateMachineRegistration(current => ({ ...current, machineId, accountId, confirmedByServer: true,
      restrictedRunGrant }), serverId);
    signal?.throwIfAborted();
    await writeStoredCredentialsForServerId(serverId, { token, encryption: null });
    return { machineId, encryptionType: 'tokenOnly' as const };
  } finally {
    dataKey.fill(0);
  }
}
