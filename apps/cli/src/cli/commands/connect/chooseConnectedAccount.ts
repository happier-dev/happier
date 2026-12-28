import type { QualifiedConnectedAccountProfileV4 } from '@happier-dev/protocol';

import type { ConnectedAccountDaemonClient } from './connectedAccountDaemonClient';
import { localizedText, sameService, type ConnectTarget } from './help';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** Every account of the listed services by its name in the App, plus its email when that is not the name. */
export async function nameConnectedAccountsForCli(
  client: Pick<ConnectedAccountDaemonClient, 'readAccountLabels'>,
  accounts: readonly QualifiedConnectedAccountProfileV4[],
  targets: readonly ConnectTarget[],
): Promise<(account: QualifiedConnectedAccountProfileV4['ref'], includeSharedName?: boolean) => readonly string[]> {
  if (accounts.length === 0) return () => [];
  const [labelsByKey, { nameConnectedAccounts }, { connectedEntitySubjectKeyV1 }] = await Promise.all([
    client.readAccountLabels?.() ?? null,
    import('@/settings/connected/connectedAccountNames'),
    import('@happier-dev/protocol/connect/connectedAccountPresentationRowsV1'),
  ]);
  const names = nameConnectedAccounts({ accounts, labelsByKey, resolveServiceTitle: service =>
    localizedText(targets.find(target => sameService(target.service, service))?.descriptor.title) });
  return (account, includeSharedName) => {
    const name = names.get(connectedEntitySubjectKeyV1({ kind: 'account', account }));
    const parts = [...new Set([name?.primaryLabel, name?.email])].filter(part => part != null);
    if (!includeSharedName) return parts;
    return [...parts, parts.join(' · '), ...(name?.numbered ? [name.numbered.label] : [])];
  };
}

/**
 * The account behind what the person typed: its id, or the name or email this command shows, in any letter case.
 * `connect` answers `null` for a name no account has yet; the other purposes only ever mean an existing account.
 */
export async function resolveChosenAccount(
  client: Pick<ConnectedAccountDaemonClient, 'readAccountLabels'>,
  accounts: readonly QualifiedConnectedAccountProfileV4[],
  targets: readonly ConnectTarget[],
  text: string,
  purpose: 'connect' | 'reconnect' | 'disconnect',
): Promise<QualifiedConnectedAccountProfileV4 | null> {
  const byId = accounts.filter(account => account.ref.accountId === text);
  if (byId.length === 1) return byId[0]!;
  const title = targets.map(target => localizedText(target.descriptor.title) || target.commandId).join(' or ');
  if (accounts.length === 0) {
    if (purpose === 'connect') return null;
    throw new Error(purpose === 'disconnect' ? `There is no ${title} account to disconnect.`
      : `There is no ${title} account to reconnect. To add one, use --profile "${text}".`);
  }
  const nameOf = await nameConnectedAccountsForCli(client, accounts, targets);
  const wanted = text.toLowerCase();
  const matches = byId.length > 0 ? byId : accounts.filter(({ ref }) =>
    nameOf(ref, true).some(shown => shown.toLowerCase() === wanted));
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0 && purpose === 'connect') {
    if (await client.readAccountLabels?.()) return null;
    throw new Error(`Your account names could not be read, so an account called "${text}" may already exist. Try again, or pass an account id.`);
  }
  const listed = matches.length > 0 ? matches : accounts;
  if (purpose === 'disconnect') {
    throw new Error([
      matches.length > 0 ? `"${text}" fits several accounts. Use one of:` : `No ${title} account is called "${text}". Your accounts:`,
      ...describeDisconnectCommands(listed, targets, nameOf),
    ].join('\n'));
  }
  throw new Error([
    matches.length > 0 ? `"${text}" fits several ${title} accounts. Pass one of these ids:`
      : `No ${title} account is called "${text}". To add an account with that name, use --profile. Your accounts:`,
    ...listed.map(({ ref }) => `  ${nameOf(ref).join(' · ')} (${ref.accountId})`),
  ].join('\n'));
}

/** One exact command per account: an id alone can belong to accounts of two services. */
export function describeDisconnectCommands(
  accounts: readonly QualifiedConnectedAccountProfileV4[],
  targets: readonly ConnectTarget[],
  nameOf: (account: QualifiedConnectedAccountProfileV4['ref']) => readonly string[],
): readonly string[] {
  return accounts.map(({ ref }) => {
    const service = targets.find(target => sameService(target.service, ref.service))?.commandId;
    return `  ${readCliToolName()} connect disconnect ${service} --account ${ref.accountId}  ${nameOf(ref).join(' · ')}`;
  });
}
