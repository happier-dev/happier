import { connectedEntitySubjectKeyV1 } from './connectedAccountPresentationSchemasV1.js';
import { ConnectedAccountServiceDescriptionActionResponseSchema } from './connectedAccountDaemonRpcV1.js';
import { CONNECTED_SERVICE_CONFIGURATION_ACTION_OUTPUT_SCHEMAS_V1 as outputs } from './configurationActionsV1.js';
import { CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1, CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1 } from './configurationActionIdsV1.js';
import {
  humanizeConnectedServiceIdentity,
  presentConversationConnectedAccountNames,
  presentConversationConnectedAccountPoolName,
} from './connectedServiceProfilePreferences.js';
import { QualifiedConnectedAccountGroupV4Schema } from './qualifiedConnectedAccountProjectionsV4.js';
import type { QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountProfileV4 } from './qualifiedConnectedAccountsV4.js';

function nameAccounts(accounts: readonly QualifiedConnectedAccountProfileV4[], serviceTitle?: string) {
  return presentConversationConnectedAccountNames(accounts.map(({ ref, displayName }) => {
    const key = connectedEntitySubjectKeyV1({ kind: 'account', account: ref });
    return {
      key,
      serviceTitle: serviceTitle || humanizeConnectedServiceIdentity(ref.service.localId),
      userLabel: displayName,
      accountId: ref.accountId,
    };
  }));
}

function projectAccount(
  account: QualifiedConnectedAccountProfileV4,
  names: ReturnType<typeof nameAccounts>,
) {
  return {
    ref: account.ref,
    status: account.status,
    displayName: names.get(connectedEntitySubjectKeyV1({ kind: 'account', account: account.ref }))?.primaryLabel,
  };
}

function projectPool(group: QualifiedConnectedAccountGroupV4): QualifiedConnectedAccountGroupV4 {
  return {
    ...group,
    displayName: presentConversationConnectedAccountPoolName({
      displayName: group.displayName,
      groupId: group.ref.groupId,
    }),
  };
}

export function projectConnectedAccountsListAgentToolOutput(value: unknown): unknown {
  const parsed = outputs[CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1].safeParse(value);
  if (!parsed.success) return { status: 'unavailable', code: 'invalid_response' };
  const names = nameAccounts(parsed.data.accounts.map(({ account }) => account));
  return {
    ...parsed.data,
    accounts: parsed.data.accounts.map(({ account, health }) => ({ account: projectAccount(account, names), health })),
    pools: parsed.data.pools.map(({ pool, health }) => ({ pool: projectPool(pool), health })),
  };
}

export function projectConnectedAccountCatalogAgentToolOutput(value: unknown): unknown {
  const machine = ConnectedAccountServiceDescriptionActionResponseSchema.safeParse(value);
  if (machine.success) {
    if (machine.data.status !== 'described') return machine.data;
    const { accounts, descriptor, ...description } = machine.data;
    const serviceTitle = typeof descriptor.title === 'string' ? descriptor.title : descriptor.title.fallback;
    const names = nameAccounts(accounts, serviceTitle);
    return { ...description, descriptor, accounts: accounts.map(account => projectAccount(account, names)) };
  }
  const setup = outputs[CONNECTED_SERVICES_CATALOG_LIST_ACTION_ID_V1].safeParse(value);
  return setup.success ? setup.data : { status: 'unavailable', code: 'invalid_response' };
}

export function projectConnectedAccountPoolAgentToolOutput(value: unknown): unknown {
  if (value && typeof value === 'object' && 'group' in value) {
    const { group, ...details } = value;
    const parsed = QualifiedConnectedAccountGroupV4Schema.safeParse(group);
    if (parsed.success) return { ...details, group: projectPool(parsed.data) };
  }
  return { status: 'unavailable', code: 'invalid_response' };
}
