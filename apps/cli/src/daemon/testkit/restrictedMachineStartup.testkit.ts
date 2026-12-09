import type { MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';

import { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeBase64, encrypt } from '@/api/encryption';
import { ensureMachineRegistered } from '@/api/machine/ensureMachineRegistered';
import type { DaemonState, MachineMetadata } from '@/api/types';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';

import { withConfiguredDaemonTestHome } from './fakeDaemonLifecycle.testkit';

export function encodeRestrictedMachineStartupFixtureContent(dataKey: Uint8Array, value: MachineMetadata | DaemonState): string {
  return encodeBase64(encrypt(dataKey, 'dataKey', value));
}

async function createRestrictedMachineStartupClient() {
  const installation = await readOrCreateInstallationIdentity();
  return {
    installationId: installation.installationId,
    installationEd25519Pk: installation.publicKey,
    installationXWingPk: await readInstallationXWingPublicKey(installation),
    async install(input: Readonly<{ binding: MachineInstallationBindingV1; token: string; accountMlDsa65PublicKey: Uint8Array }>) {
      const { homeId, machineId, accountId } = input.binding;
      if (!await recordPairedInstallationBinding({ ...input, homeServerIdentityId: homeId })) {
        throw new Error('Expected the installed CLI to pin the pairing binding');
      }
      await updateMachineRegistration(current => ({ ...current, accountId, machineId, confirmedByServer: true }));
    },
    async connect(origin: string, token: string) {
      const api = await runWithServerHttpBaseUrl(origin, () => ApiClient.create({ token, encryption: null }));
      return {
        register: (machineId: string, metadata: MachineMetadata) => runWithServerHttpBaseUrl(origin,
          () => ensureMachineRegistered({ api, machineId, metadata })),
        readMachine: (machineId: string) => runWithServerHttpBaseUrl(origin, () => api.getMachine(machineId)),
      };
    },
  };
}

export async function withRestrictedMachineStartupClient<T>(
  run: (client: Awaited<ReturnType<typeof createRestrictedMachineStartupClient>>) => Promise<T>,
): Promise<T> {
  return withConfiguredDaemonTestHome({ prefix: 'restricted-cli-startup-' },
    async () => await run(await createRestrictedMachineStartupClient()));
}
