import { z } from 'zod/mini';
import type { RestrictedMachineCredentialScopeV1 } from '@happier-dev/protocol/auth/authToken';

import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl, runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import type { StoredCredentials } from '@/persistence';

import { MachineContentKeyUnavailableError } from './machineDataEncryptionKey';
import { openInstallationSealedDataKey } from './openMachineInstallationDataKey';
import { readPublishedMachineRow } from './readPublishedMachineRow';

const installationDataKeyResponse = z.strictObject({ installationDataEncryptionKey: z.nullable(z.string()) });

/** Read the existing Home registration and open only this installation's Machine key. */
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
  const recipient = await readConfirmedRestrictedMachineInstallation({
    scope, token: credentials.token, serverId: params.serverId,
  });
  if (!recipient) throw new MachineContentKeyUnavailableError(machineId);
  const { accountId, installation } = recipient;
  signal?.throwIfAborted();

  const row = await runWithServerHttpBaseUrl(origin, () => readPublishedMachineRow(machineId, credentials, { signal }));
  // The Home admits this bearer only for a current Restricted registration.
  if (!row || row.id !== machineId || row.installationId !== installation.installationId
    || row.installationPublicKey !== Buffer.from(installation.publicKey, 'base64url').toString('base64')
    || row.storageMode !== 'e2ee' || row.access?.resourceMode !== 'e2ee' || row.access.accessState !== 'ready'
    || row.access.custodian.accountId !== accountId || row.revokedAt != null || row.replacedByMachineId != null) {
    throw new MachineContentKeyUnavailableError(machineId);
  }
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
