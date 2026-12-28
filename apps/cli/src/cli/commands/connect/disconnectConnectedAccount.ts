import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';
import { dim, ok, warn } from '@happier-dev/cli-common/output';

import { describeDisconnectCommands, nameConnectedAccountsForCli, resolveChosenAccount } from './chooseConnectedAccount';
import type { ConnectedAccountDaemonClient } from './connectedAccountDaemonClient';
import { localizedText, sameService, type ConnectTarget } from './help';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** Removes one connected account through the same Action as Settings. Every outcome but a finished removal throws. */
export async function disconnectConnectedAccount(params: Readonly<{
  client: Pick<ConnectedAccountDaemonClient, 'control' | 'readAccountLabels'>;
  targets: readonly ConnectTarget[];
  accounts: readonly QualifiedConnectedAccountProfileV4[];
  chosen: string | null;
  removeFromPools: boolean;
}>): Promise<void> {
  const { client, targets, accounts, chosen } = params;
  if (!chosen) {
    const nameOf = await nameConnectedAccountsForCli(client, accounts, targets);
    throw new Error(['Say which account to disconnect with --account and its name, email or id.',
      ...describeDisconnectCommands(accounts, targets, nameOf)].join('\n'));
  }
  const profile = await resolveChosenAccount(client, accounts, targets, chosen, 'disconnect');
  if (!profile) throw new Error(`No account is called "${chosen}".`);
  const account = profile.ref;
  const target = targets.find(candidate => sameService(candidate.service, account.service))!;
  const title = localizedText(target.descriptor.title) || target.commandId;
  const name = (await nameConnectedAccountsForCli(client, accounts, targets))(account).join(' · ') || account.accountId;
  console.log(`Disconnecting ${title} (${name})`);
  const result = await client.control({
    operation: 'revokeAccount',
    account,
    cleanupGroupReferences: params.removeFromPools,
    // The account as it was just read: one that was signed in again meanwhile is not removed.
    ...(profile.revisionSemantics === 'revisioned' ? { expectedCredentialRevision: profile.credentialRevision } : {}),
  }).catch((error: unknown) => { throw describeRefusal(error, readCode(error), name); });
  if (result.status === 'revoked') {
    console.log(ok(`${title}: disconnected (${name})`));
    if (result.remoteStatus !== 'remoteRevoked') {
      console.log(dim(result.revocationInstruction
        ?? `Happier no longer has this sign-in. To end it at ${title} too, sign out there.`));
    }
    if ('savedSecretCleanup' in result && result.savedSecretCleanup === 'incomplete') {
      console.log(warn('A saved secret of this account could not be removed. Check it in Settings > Saved secrets.'));
    }
    return;
  }
  if (result.status === 'outcomeUnknown') {
    throw new Error(`Happier could not confirm that ${name} was disconnected. Check with: ${readCliToolName()} connect status`);
  }
  if (result.status === 'removalReviewRequired') {
    throw new Error(`Nothing was removed: other resources still depend on ${name}. Review them in Settings > Connected services.`);
  }
  const code = readCode(result);
  throw describeRefusal(new Error(`${name} could not be disconnected (${code ?? result.status}).`), code, name);
}

function readCode(value: unknown): string | null {
  return value && typeof value === 'object' && 'code' in value && typeof value.code === 'string' ? value.code : null;
}

/** The two refusals the person can settle by typing something else; every other one passes through unchanged. */
function describeRefusal(refusal: unknown, code: string | null, name: string): unknown {
  if (code === 'connect_credential_referenced_by_group') {
    return new Error(`Nothing was removed: an account pool still uses ${name}. Add --remove-from-pools to take it out of its pools too.`);
  }
  if (code === 'connect_credential_mutation_superseded') {
    return new Error(`Nothing was removed: ${name} changed in the meantime. Run the command again.`);
  }
  return refusal;
}
