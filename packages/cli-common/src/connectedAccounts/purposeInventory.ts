import { isQualifiedConnectedAccountProfileActiveV4, isQualifiedConnectedAccountProfileUsableV4, readQualifiedConnectedAccountPurposeModeRefusal } from '@happier-dev/protocol/connect/qualified-connected-account-projections';
import type { PluginConnectedAccountAuthenticationV2, QualifiedConnectedAccountProfileV4, QualifiedConnectedAccountRef,
  QualifiedConnectedAccountGroupV4, QualifiedConnectedAccountPurposeV1, ConnectedServiceCredentialRevisionV1 } from '@happier-dev/protocol';
import { PluginError } from '../plugins/errors.js';
import { ConnectedAccountActionFormOwnOrTeamSelectionV1Schema, type ConnectedAccountActionFormOwnOrTeamSelectionV1, type ConnectedAccountActionFormSelectionV1 } from '@happier-dev/protocol/connect/connectedAccountPurposeBindings';
import type { TeamCredentialResourceCatalogEntryV1 } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { readTeamCredentialDeliveryReadinessV1 } from '@happier-dev/protocol/teams/credentials/readinessV1';

/** Keyholding hosts open recipient labels before this display-only projection. */
export type ConnectedAccountPurposeTeamResource = Omit<TeamCredentialResourceCatalogEntryV1, 'displayName'> & Readonly<{ displayName: string | null }>;

/** Existing Action-form inventory boundary, shared with the daemon projection. */
export const CONNECTED_ACCOUNT_AUTHORIZED_INVENTORY_BOUND = 256;
const CONNECTED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH = 512;

export type ConnectedAccountPurposeTargetSource = Readonly<{
  available: boolean;
  resolveService(service: QualifiedConnectedAccountRef['service'], signal: AbortSignal): Promise<Readonly<{
    service: QualifiedConnectedAccountRef['service']; authentication: PluginConnectedAccountAuthenticationV2;
  }> | null>;
  listAccounts(service: QualifiedConnectedAccountRef['service'], signal: AbortSignal, observationOnly?: boolean): Promise<readonly QualifiedConnectedAccountProfileV4[]>;
  listTeamResources?: (signal: AbortSignal) => Promise<readonly ConnectedAccountPurposeTeamResource[]>;
  readGroup?: (ref: Readonly<{ service: QualifiedConnectedAccountRef['service']; groupId: string }>, signal: AbortSignal) => Promise<QualifiedConnectedAccountGroupV4 | null>;
  /** Lets the pool's switch owner move on from an active account the Home already knows is signed out. */
  leaveSignedOutAccount?: (event: Readonly<{ account: QualifiedConnectedAccountRef; credentialRevision: ConnectedServiceCredentialRevisionV1 }>) => Promise<void>;
}>;

export type ConnectedAccountPurposeInventoryEntry = Readonly<{
  account: QualifiedConnectedAccountRef;
  displayName: string;
  state: 'connected' | 'reconnectRequired' | 'expired' | 'unavailable';
}>;

export function readConnectedAccountPurposeProfileLabel(profile: Pick<QualifiedConnectedAccountProfileV4, 'displayName' | 'providerIdentity'>): string | null {
  return profile.displayName ?? profile.providerIdentity?.email ?? profile.providerIdentity?.accountId ?? null;
}

function inventoryKey(account: QualifiedConnectedAccountRef): string {
  return JSON.stringify([account.service.pluginId, account.service.localId, account.accountId]);
}

function boundedDisplayName(label: string | null, fallback: string): string {
  return typeof label === 'string' && label.trim().length > 0 && label.length <= CONNECTED_ACCOUNT_DISPLAY_NAME_MAX_LENGTH
    ? label.trim() : fallback;
}

/** Retained V4 rows remain visible; only usable revisioned rows are selectable. */
export function readConnectedAccountPurposeProfileState(profile: QualifiedConnectedAccountProfileV4, authentication: PluginConnectedAccountAuthenticationV2): ConnectedAccountPurposeInventoryEntry['state'] {
  if (profile.status === 'needs_reauth') return 'reconnectRequired';
  if (!isQualifiedConnectedAccountProfileActiveV4(profile, Date.now())) {
    return typeof profile.expiresAt === 'number' && profile.expiresAt <= Date.now() ? 'expired' : 'unavailable';
  }
  return isQualifiedConnectedAccountProfileUsableV4({ profile, authentication, now: Date.now() }) ? 'connected' : 'unavailable';
}

/** Metadata projection from the finite service observation already acquired by its owner. */
export function projectConnectedAccountPurposeInventory(input: Readonly<{
  service: QualifiedConnectedAccountRef['service'];
  authentication: PluginConnectedAccountAuthenticationV2;
  profiles: readonly QualifiedConnectedAccountProfileV4[];
  purpose?: QualifiedConnectedAccountPurposeV1 | null;
}>): Readonly<{ entries: readonly ConnectedAccountPurposeInventoryEntry[] }> {
  const entries = new Map<string, ConnectedAccountPurposeInventoryEntry>();
  for (const profile of input.profiles) {
    if (profile.ref.service.pluginId !== input.service.pluginId || profile.ref.service.localId !== input.service.localId) continue;
    if (input.purpose !== undefined && readQualifiedConnectedAccountPurposeModeRefusal({
      profile, authentication: input.authentication, purpose: input.purpose,
    })) continue;
    const account = Object.freeze({ service: Object.freeze({ ...profile.ref.service }), accountId: profile.ref.accountId });
    entries.set(inventoryKey(account), Object.freeze({ account,
      displayName: boundedDisplayName(readConnectedAccountPurposeProfileLabel(profile), account.accountId),
      state: readConnectedAccountPurposeProfileState(profile, input.authentication) }));
  }
  return Object.freeze({ entries: Object.freeze([...entries.entries()]
    .sort(([left], [right]) => left.localeCompare(right)).map(([, entry]) => entry)) });
}

/** Metadata-only inventory; secret acquisition is not part of this owner. */
export async function readConnectedAccountPurposeInventory(
  source: Pick<ConnectedAccountPurposeTargetSource, 'available' | 'resolveService' | 'listAccounts'>,
  input: Readonly<{ serviceRefs: readonly QualifiedConnectedAccountRef['service'][];
    purpose?: QualifiedConnectedAccountPurposeV1 | null; signal: AbortSignal }>,
): Promise<Readonly<{ entries: readonly ConnectedAccountPurposeInventoryEntry[] }>> {
  input.signal.throwIfAborted();
  const entries = new Map<string, ConnectedAccountPurposeInventoryEntry>();
  if (source.available && input.serviceRefs.length > 0) {
    const serviceEntriesList = await Promise.all(
      input.serviceRefs.map(async (serviceRef) => {
        const service = await source.resolveService(serviceRef, input.signal);
        if (!service) return null;
        const accounts = await source.listAccounts(service.service, input.signal, true);
        input.signal.throwIfAborted();
        return projectConnectedAccountPurposeInventory({ ...service, profiles: accounts, purpose: input.purpose }).entries;
      }),
    );
    for (const serviceEntries of serviceEntriesList) {
      if (!serviceEntries) continue;
      for (const entry of serviceEntries) {
        entries.set(inventoryKey(entry.account), entry);
      }
    }
  }
  input.signal.throwIfAborted();
  return Object.freeze({ entries: Object.freeze([...entries.entries()]
    .sort(([left], [right]) => left.localeCompare(right)).map(([, entry]) => entry)) });
}

type ConnectedAccountFormOption<Value = ConnectedAccountActionFormSelectionV1> = Readonly<{
  value: Value;
  label: string;
  sourceOwnerDisplayName?: string | null;
}>;

export function selectOwnOrTeamConnectedAccountFormOption(
  option: ConnectedAccountFormOption<unknown>,
): ConnectedAccountFormOption<ConnectedAccountActionFormOwnOrTeamSelectionV1> | null {
  const selection = ConnectedAccountActionFormOwnOrTeamSelectionV1Schema.safeParse(option.value);
  return selection.success ? Object.freeze({ value: selection.data, label: option.label }) : null;
}

type ConnectedAccountFormInventory = Readonly<{
  inventory: readonly ConnectedAccountPurposeInventoryEntry[];
  serviceRefs: readonly QualifiedConnectedAccountRef['service'][];
  teamResources?: readonly ConnectedAccountPurposeTeamResource[];
}>;

/** Project the Home's entitled catalog without acquiring credential material. */
export function projectConnectedAccountActionFormOptions<Option extends ConnectedAccountFormOption<unknown>>(
  input: ConnectedAccountFormInventory & Readonly<{ selectOption(option: ConnectedAccountFormOption): Option | null }>,
): readonly Option[] {
  const options: Option[] = [];
  const append = (option: ConnectedAccountFormOption) => {
    const eligible = input.selectOption(Object.freeze(option));
    if (eligible !== null) options.push(eligible);
  };
  for (const entry of input.inventory) {
    if (entry.state === 'connected') append({ value: entry.account, label: entry.displayName });
  }
  for (const resource of input.teamResources ?? []) {
    const { teamId, sourcePresentation: source } = resource;
    if (source?.kind !== 'connected_service'
      || !input.serviceRefs.some(service => service.pluginId === source.service.pluginId && service.localId === source.service.localId)) continue;
    for (const selection of resource.connectedServiceSelections) {
      if (readTeamCredentialDeliveryReadinessV1(resource.readiness, selection.deliveryMode).kind !== 'available') continue;
      append({
        value: Object.freeze({ teamId, selection }),
        label: boundedDisplayName(resource.displayName, resource.id),
        ...(teamId === null && resource.sourceOwnerDisplayName ? { sourceOwnerDisplayName: resource.sourceOwnerDisplayName } : {}),
      });
    }
  }
  if (options.length > CONNECTED_ACCOUNT_AUTHORIZED_INVENTORY_BOUND) throw new PluginError({
    code: 'plugin_ui_unavailable',
    message: 'Connected Account Action-form selection is unavailable because the authorized account inventory is too large',
  });
  return Object.freeze(options);
}

/** Form discovery reads authorized metadata once, without acquiring a materializer. */
export async function listConnectedAccountActionFormOptions(
  source: Pick<ConnectedAccountPurposeTargetSource, 'available' | 'resolveService' | 'listAccounts' | 'listTeamResources'>,
  input: Readonly<{ serviceRefs: readonly QualifiedConnectedAccountRef['service'][];
    purpose?: QualifiedConnectedAccountPurposeV1 | null; signal: AbortSignal }>,
): Promise<readonly ConnectedAccountFormOption<ConnectedAccountActionFormOwnOrTeamSelectionV1>[]> {
  const [inventory, teamResources] = await Promise.all([
    readConnectedAccountPurposeInventory(source, { ...input, purpose: input.purpose ?? null }), source.listTeamResources?.(input.signal),
  ]);
  input.signal.throwIfAborted();
  return projectConnectedAccountActionFormOptions({ inventory: inventory.entries, serviceRefs: input.serviceRefs, teamResources,
    selectOption: selectOwnOrTeamConnectedAccountFormOption });
}
