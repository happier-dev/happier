import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isServerIdFilesystemSafe, readStoredMachineRegistration, resolveMachineRegistrationPath,
  resolveRegisteredMachineId } from '@happier-dev/cli-common/firstPartyRuntime/cliMachineRegistration';
import { formatRecoveryKey } from '@happier-dev/protocol/auth/recoveryKey';
import { buildMachineContentRootUpgradePathV1, MachineContentRootUpgradeStateV1Schema } from '@happier-dev/protocol/machines/identity/contentRootUpgradeV1';
import { MachineInstallationIdentityV1Schema } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol/plugins/installations/manifests';
import { readAccountIdFromToken } from '../../../../apps/cli/src/cloud/decodeJwtPayload';
import { resolveCliHomeStoragePaths } from '../../../../apps/cli/src/configuration/homeStoragePaths';
import { decodeStoredCredentials } from '../../../../apps/cli/src/persistence';
import { signPluginInstallationPublisherHeader } from '../../../../apps/cli/src/plugins/installations/publisherProof';

/** Use product recovery login and confirm the registered Machine can admit an encrypted Session. */
export async function pairRecoveryMachineFixture(params: Readonly<{
  homeUrl: string;
  cliHome: string;
  accountId: string;
  recoverySeed: Uint8Array;
  login: (args: string[], stdin: string) => Promise<unknown>;
  observeProducerStatus?: (path: string) => number | undefined;
}>) {
  const { homeUrl, cliHome, accountId } = params;
  const result = await params.login(['auth', 'recovery-key', 'login', '--secrets-json-stdin'],
    JSON.stringify({ v: 1, secrets: { recoveryKey: formatRecoveryKey(params.recoverySeed) } }));
  assert(result && typeof result === 'object' && 'accountId' in result && result.accountId === accountId
    && 'serverId' in result && typeof result.serverId === 'string' && isServerIdFilesystemSafe(result.serverId)
    && 'machineId' in result && typeof result.machineId === 'string' && result.machineId,
  'Recovery login must return the expected Account and registered Machine');
  const { serverId, machineId } = result;
  const { serversDir } = resolveCliHomeStoragePaths(cliHome);
  const registration = await readStoredMachineRegistration(resolveMachineRegistrationPath(serversDir, serverId));
  assert(registration && resolveRegisteredMachineId(registration, accountId) === machineId,
    'Recovery login must persist the expected Machine registration');
  const credentials = decodeStoredCredentials(JSON.parse(await readFile(join(serversDir, serverId, 'access.key'), 'utf8')));
  assert(credentials && readAccountIdFromToken(credentials.token) === accountId,
    'Recovery login must persist the expected Account credential');
  const installation = MachineInstallationIdentityV1Schema.parse(JSON.parse(await readFile(join(cliHome, 'installation-identity.json'), 'utf8')));
  const path = buildMachineContentRootUpgradePathV1(machineId);
  const proof = signPluginInstallationPublisherHeader({ identity: installation, machineId, path, body: null, method: 'GET' });
  const response = await fetch(new URL(path, homeUrl), { headers: { authorization: `Bearer ${credentials.token}`,
    [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: proof } });
  const requestId = response.headers.get('x-request-id');
  const body: unknown = await response.json();
  if (!response.ok) {
    const error = body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
      && /^[a-z0-9_-]+$/i.test(body.error) ? body.error : 'unknown';
    throw new Error(`Signed Machine content-root read refused (${response.status}, ${error}, request ${requestId})`);
  }
  const { slot } = MachineContentRootUpgradeStateV1Schema.parse(body);
  if (slot?.phase !== 'ready' || !('source' in slot.acknowledgement) || slot.acknowledgement.source !== 'local-recovery') {
    const producerStatus = params.observeProducerStatus?.(path);
    throw new Error(`Signed Machine content-root acknowledgement unavailable (${slot?.phase ?? 'absent'}, read ${requestId}, producer ${producerStatus ?? 'not observed'})`);
  }
  return { serverId, machineId };
}
