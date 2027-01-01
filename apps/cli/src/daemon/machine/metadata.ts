import os from 'os';
import { isDeepStrictEqual } from 'node:util';

import { readLocalHostIdentity, readPreferredHostName } from '@happier-dev/cli-common/process';

import { configuration } from '@/configuration';
import { projectPath } from '@/projectPath';
import type { MachineMetadata } from '@/api/types';
import { projectOrganizationPolicyMachineSummaryV1 } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import packageJson from '../../../package.json' with { type: 'json' };

export async function getPreferredHostName(): Promise<string> {
  return await readPreferredHostName();
}

function readDaemonUsername(): string | undefined {
  try {
    return os.userInfo().username;
  } catch {
    // An OS without a resolvable local account can still register the Machine.
    return undefined;
  }
}

type CurrentDaemonMachineMetadataFields = Pick<
  MachineMetadata,
  'host' | 'platform' | 'happyCliVersion' | 'homeDir' | 'happyHomeDir' | 'happyLibDir'
> & Partial<Pick<MachineMetadata, 'arch' | 'cliUpdate' | 'agentInventory' | 'installationKeyFingerprint' | 'installationXWingKeyFingerprint' | 'organizationPolicySummaryV1'>>;

/**
 * The daemon-owned metadata fields, refreshed without touching user-owned ones (e.g.
 * `displayName`) or `devcontainerChild`, which the Home projects from its own row. `cliUpdate` is
 * the daemon's K5 CLI update facts (plan R13): absent from a caller that does not produce them,
 * which leaves the stored facts as they were.
 */

export function refreshMachineMetadataForCurrentDaemon(
  current: Partial<MachineMetadata>,
  fields: CurrentDaemonMachineMetadataFields,
): MachineMetadata {
  const { cliUpdate, ...ownedFields } = fields;
  const { username: _previousUsername, ...previousFields } = current;
  // Sync compares the daemon's own native account with the provider's observation.
  const username = readDaemonUsername();
  const next: MachineMetadata = {
    ...previousFields,
    ...ownedFields,
    ...(username ? { username } : {}),
    ...(cliUpdate ? { cliUpdate } : {}),
    daemonTerminalSessionAttachSupported: true,
    daemonSessionGoalControlsSupported: true,
  };
  if (isDeepStrictEqual(current, next)) {
    return current as MachineMetadata;
  }
  return next;
}

const initialDaemonMetadata = refreshMachineMetadataForCurrentDaemon({}, {
  host: '',
  platform: readLocalHostIdentity().platform,
  arch: os.arch(),
  happyCliVersion: packageJson.version,
  homeDir: os.homedir(),
  happyHomeDir: configuration.happyHomeDir,
  happyLibDir: projectPath(),
});

export const initialMachineMetadata: MachineMetadata = {
  ...initialDaemonMetadata,
  get organizationPolicySummaryV1() {
    return projectOrganizationPolicyMachineSummaryV1(configuration.organizationPolicy);
  },
  get host() {
    return readLocalHostIdentity().machineName;
  },
};
