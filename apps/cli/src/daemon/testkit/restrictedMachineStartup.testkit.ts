import { readInstallationMlDsa65PublicKey } from '@/daemon/identity/readInstallationMlDsa65PublicKey';
import type { MachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { expect, vi } from 'vitest';

import { ApiClient } from '@/api/api';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeBase64, encrypt } from '@/api/encryption';
import { ensureMachineRegistered } from '@/api/machine/ensureMachineRegistered';
import { recordInstalledMachineKey } from '@/api/machine/installedMachineKey';
import type { DaemonState, Machine, MachineMetadata } from '@/api/types';
import { configuration } from '@/configuration';
import { readInstallationXWingPublicKey } from '@/daemon/identity/readInstallationXWingPublicKey';
import { readOrCreateInstallationIdentity } from '@/daemon/identity/store';
import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import { recordPairedInstallationBinding } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { fetchRestrictedSessionAttachDetail } from '@/session/transport/http/sessionsHttp';

import { withConfiguredDaemonTestHome } from './fakeDaemonLifecycle.testkit';
import { activateSessionsRoleForMachineClient } from './sessionsRole.testkit';

export function encodeRestrictedMachineStartupFixtureContent(dataKey: Uint8Array, value: MachineMetadata | DaemonState): string {
  return encodeBase64(encrypt(dataKey, 'dataKey', value));
}

async function createRestrictedMachineStartupClient() {
  const installation = await readOrCreateInstallationIdentity();
  return {
    installationId: installation.installationId,
    installationMlDsa65Pk: readInstallationMlDsa65PublicKey(installation),
    installationXWingPk: await readInstallationXWingPublicKey(installation),
    async install(input: Readonly<{ binding: MachineInstallationBindingV1; token: string; accountMlDsa65PublicKey: Uint8Array;
      /** The Machine key this computer made and recorded while enrolling. */
      machineKey?: Uint8Array }>) {
      const { homeId, machineId, accountId } = input.binding;
      if (!await recordPairedInstallationBinding({ ...input, homeServerIdentityId: homeId })) {
        throw new Error('Expected the installed CLI to pin the pairing binding');
      }
      if (input.machineKey) await recordInstalledMachineKey({ activeServerDir: configuration.activeServerDir, accountId, machineId, key: input.machineKey });
      await updateMachineRegistration(current => ({ ...current, accountId, machineId, confirmedByServer: true }));
    },
    /** A Full Machine registered at its Home without an Account signature over its keys. */
    async installUnsigned(input: Readonly<{ accountId: string; machineId: string }>) {
      await updateMachineRegistration(current => ({ ...current, ...input, confirmedByServer: true }));
    },
    readSession(origin: string, token: string, sessionId: string) {
      return runWithServerHttpBaseUrl(origin, () => fetchRestrictedSessionAttachDetail({ token, sessionId, reason: 'manual-recovery' }));
    },
    async connect(origin: string, token: string) {
      const api = await runWithServerHttpBaseUrl(origin, () => ApiClient.create({ token, encryption: null }));
      return {
        register: (machineId: string, metadata: MachineMetadata) => runWithServerHttpBaseUrl(origin,
          () => ensureMachineRegistered({ api, machineId, metadata })),
        readMachine: (machineId: string) => runWithServerHttpBaseUrl(origin, () => api.getMachine(machineId)),
        registerControl: (machine: Machine) => runWithServerHttpBaseUrl(origin, async () => {
          const client = await api.machineSyncClient(machine);
          const registration = client.setRPCHandlers({
            spawnSession: async () => { throw new Error('Unexpected Session spawn'); },
            stopSession: async () => false,
            requestShutdown() {},
          });
          const roles = await activateSessionsRoleForMachineClient(client, registration);
          try {
            let socketRefused = false;
            client.connect({ onAuthFailed: () => { socketRefused = true; } });
            await vi.waitFor(() => {
              expect(socketRefused, 'Home refused the installed Restricted Machine socket').toBe(false);
              expect(client.isMachineControlRegistrationReady()).toBe(true);
            }, { timeout: 8_000 });
          } finally {
            try { await roles.stop(); } finally { await client.shutdown(); }
          }
        }),
      };
    },
  };
}

export async function withRestrictedMachineStartupClient<T>(
  run: (client: Awaited<ReturnType<typeof createRestrictedMachineStartupClient>>) => Promise<T>,
): Promise<T> {
  return withConfiguredDaemonTestHome({
    prefix: 'restricted-cli-startup-', env: { HAPPIER_SOCKET_TRANSPORTS: 'websocket' },
  },
    async () => await run(await createRestrictedMachineStartupClient()));
}
