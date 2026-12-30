import { listNativeHomeCredentialTargets } from '../connectedServices/homes/listNativeHomeCredentialTargets';
import { removeConnectedServiceNativeHomeCredentials } from '../connectedServices/stateSharing/materializeConnectedServiceNativeHomeCredentials';
import { listRequesterSessionCredentialBindings, retireRequesterSessionCredentialCustody } from './requesterSessionCredentials';
import { resolveRequesterSessionRuntimeDirectories } from './requesterSessionRuntimeDirectories';

type Installation = Readonly<{ happyHomeDir: string; serverId: string; machineId: string; installationId: string;
  /** Null while this computer can't tell which Home it is connected to; the list is incomplete then. */
  homeServerIdentityId: string | null }>;

/** Everything that stores another person's sign-in here, except their Workflow Runs, which keep it until they end. */
const STORED_KINDS = [
  {},
  { scope: 'workspace_sync_relationship', endpointRole: 'source' },
  { scope: 'workspace_sync_relationship', endpointRole: 'managed_target' },
] as const;
/** The Sync link of a person with their own Linux user is stored under the Home's identity, not the local profile name. */
const STORED_UNDER_HOME_IDENTITY = { scope: 'workspace_sync_relationship' } as const;

export async function listStoredRequesterSignIns({ happyHomeDir, serverId, machineId, installationId, homeServerIdentityId }: Installation) {
  const inventories = await Promise.all([
    ...STORED_KINDS.map(kind => ({ serverId, ...kind })),
    ...(homeServerIdentityId ? [{ serverId: homeServerIdentityId, ...STORED_UNDER_HOME_IDENTITY }] : []),
  ].map(async kind => await listRequesterSessionCredentialBindings({ happyHomeDir, machineId, installationId, ...kind })));
  const bindings = inventories.flatMap(inventory => {
    if (inventory.status !== 'ready') throw new Error(inventory.reason);
    return inventory.bindings;
  });
  return { bindings, complete: homeServerIdentityId !== null && inventories.every(inventory => inventory.status === 'ready' && !inventory.unreadable) };
}

/** The files go; a Session and its conversation stay. */
export async function deleteStoredRequesterSignIns(input: Installation & Readonly<{
  accountId: string;
  isStillUsed(sessionId: string): boolean;
}>): Promise<void> {
  const { bindings } = await listStoredRequesterSignIns(input);
  await Promise.all(bindings.filter(binding => binding.attribution.accountId === input.accountId
    && (binding.scope !== undefined || !input.isStillUsed(binding.sessionId)))
    .map(async binding => {
      if (!await retireRequesterSessionCredentialCustody({ ...binding, happyHomeDir: input.happyHomeDir })) {
        throw new Error('requester_session_custody_unavailable');
      }
    }));
}

/** The sign-ins of their own AI accounts in their Agent homes here; the homes keep the conversations. */
export async function deleteRequesterAgentSignIns(input: Readonly<{ activeServerDir: string; accountId: string }>): Promise<void> {
  const { activeServerDir } = resolveRequesterSessionRuntimeDirectories({ activeServerDir: input.activeServerDir,
    connectedServicesMaterializationBaseDir: input.activeServerDir, attribution: { accountId: input.accountId } });
  await Promise.all((await listNativeHomeCredentialTargets({ activeServerDir })).map(async home =>
    await removeConnectedServiceNativeHomeCredentials({ targetRoot: home.path, declaredSecretEntries: home.secretEntries })));
}
