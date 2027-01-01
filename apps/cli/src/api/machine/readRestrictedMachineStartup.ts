import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import { z } from 'zod/mini';
import type { RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';

import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readConfirmedRestrictedMachineInstallation, readUnsignedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import type { StoredCredentials } from '@/persistence';

import { MachineContentKeyUnavailableError } from './machineDataEncryptionKey';
import { openInstallationSealedDataKey } from './openMachineInstallationDataKey';
import { MachineSignInRePairRequiredError } from './machineRegistrationErrors';
import { readPublishedMachineRow } from './readPublishedMachineRow';

const installationDataKeyResponse = z.strictObject({ installationDataEncryptionKey: z.nullable(z.string()) });

/** Read the existing Home registration and open only this installation's Machine key; a plain Account's Machine has none. */
export async function readRestrictedMachineStartup(params: Readonly<{
  credentials: StoredCredentials;
  scope: RestrictedMachineCredentialScopeV1 | null;
  machineId: string;
  serverId?: string;
  signal?: AbortSignal;
}>) {
  const { credentials, scope, machineId, signal } = params;
  if (!scope || scope.machineId !== machineId || credentials.encryption !== null
    || credentials.requesterSessionCredentialScope) throw new MachineContentKeyUnavailableError(machineId);
  signal?.throwIfAborted();
  const origin = resolveServerHttpBaseUrl();
  const signIn = { scope, token: credentials.token, serverId: params.serverId };
  const signed = await readConfirmedRestrictedMachineInstallation(signIn);
  const recipient = signed ?? await readUnsignedRestrictedMachineInstallation(signIn);
  if (!recipient) throw new MachineContentKeyUnavailableError(machineId);
  const { accountId, installation } = recipient;
  const storageMode = signed ? 'e2ee' : 'plain';
  signal?.throwIfAborted();

  const row = await runWithServerHttpBaseUrl(origin, () => readPublishedMachineRow(machineId, credentials, { signal }));
  // The Home admits this bearer only for a current Restricted registration.
  // Encrypted since this computer was created: nobody signed for it, so it gets no keys.
  if (!signed && row?.storageMode === 'e2ee') throw new MachineSignInRePairRequiredError();
  if (!row || row.id !== machineId || row.installationId !== installation.installationId
    || row.installationMlDsa65PublicKey !== readInstallationMlDsa65PublicKey(installation)
    || row.storageMode !== storageMode || row.access?.resourceMode !== storageMode || row.access.accessState !== 'ready'
    || row.access.custodian.accountId !== accountId || row.revokedAt != null || row.replacedByMachineId != null) {
    throw new MachineContentKeyUnavailableError(machineId);
  }
  if (!signed) return { row, dataKey: null };
  const { data } = await axios.get(`${origin}/v1/machines/${encodeURIComponent(machineId)}/installation-data-key`, {
    headers: { Authorization: `Bearer ${credentials.token}` },
    signal,
  });
  const envelope = installationDataKeyResponse.safeParse(data);
  if (!envelope.success) throw new MachineContentKeyUnavailableError(machineId);
  signal?.throwIfAborted();
  const dataKey = await openInstallationSealedDataKey({
    envelope: envelope.data.installationDataEncryptionKey,
    scope: { purpose: 'machine' },
    homeServerIdentityId: scope.homeId,
    accountId,
    machineId,
    installation,
  });
  if (!dataKey) throw new MachineContentKeyUnavailableError(machineId);
  return { row, dataKey };
}
