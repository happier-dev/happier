import { openAccountScopedBlobCiphertextWithHistory, sealAccountScopedJsonFrameV2,
  type ReadAccountScopedPredecessorHistory } from '../crypto/accountScopedCipher.js';
import { deriveAccountScopedCipherKeyV2 } from '../crypto/keyDerivation.js';
import { sameStrictJsonValue } from '../json/strictJsonValue.js';
import {
  addRecipientsToShareStatementV1, readShareStatementRecipientV1, removeAccountFromShareStatementV1,
  retainShareStatementTeamsV1, shareStatementNamesRecipientV1, type ShareStatementV1,
} from '../teams/shareStatementV1.js';
import type { PrincipalRefV1 } from '../teams/principal.js';
import { MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1, MACHINE_ACCESS_GRANT_REMOVE_ACTION_ID_V1 } from '../actions/specs/machine/accessActionIdsV1.js';
import {
  MachineAccessGrantSetInputV1Schema, MachineAccessGrantRemoveInputV1Schema, MachineAccessGrantsListResultV1Reader,
  type MachineAccessRoleV1,
} from './machineAccessV1.js';
import type { MachineMetadataFieldPortV1 } from './machineMetadataFieldV1.js';
import { mutateMachineMetadataFieldV1, readMachineMetadataSnapshotV1 } from './machineMetadataFieldV1.js';
import {
  MachineOwnerShareStatementEnvelopeV1Schema, MachineOwnerShareStatementV1Schema,
  type MachineOwnerShareIdentityV1, type MachineOwnerShareStatementEnvelopeV1, type MachineOwnerShareStatementV1,
} from './machineOwnerShareStatementSchemaV1.js';

const KIND = 'machine_owner_share_statement';

export type MachineShareChange = Readonly<{
  principal: PrincipalRefV1;
  role?: MachineAccessRoleV1;
}>;

export type MachineOwnerShareMaterialV1 = Readonly<{
  accountId: string;
  contentRoot: Uint8Array;
  readHistory?: ReadAccountScopedPredecessorHistory;
}>;

/** Translate an acknowledged owner gesture. The grant roster may only retire existing Team entries. */
export function readMachineOwnerShareChangeV1(
  actionId: string, input: unknown, output: unknown,
): MachineShareChange | null {
  if (!output || typeof output !== 'object' || !('kind' in output)) return null;
  if (actionId === MACHINE_ACCESS_GRANT_SET_ACTION_ID_V1 && output.kind === 'saved') {
    const requested = MachineAccessGrantSetInputV1Schema.parse(input);
    return requested.level ? { principal: requested.principal, role: requested.level === 'admin' ? 'manage' : 'use' } : null;
  }
  if (actionId === MACHINE_ACCESS_GRANT_REMOVE_ACTION_ID_V1 && output.kind === 'removed') {
    return { principal: MachineAccessGrantRemoveInputV1Schema.parse(input).principal };
  }
  return null;
}

export function readMachineOwnerShareRemainingV1(input: unknown, machineId: string, ownerAccountId: string) {
  const parsed = MachineAccessGrantsListResultV1Reader.safeParse(input);
  if (!parsed.success) return null;
  const grants = parsed.data;
  if ('kind' in grants || grants.machineId !== machineId || grants.custodian.accountId !== ownerAccountId) return null;
  return { use: grants.grants.filter(grant => grant.level === 'view').map(grant => grant.principal),
    manage: grants.grants.filter(grant => grant.level === 'admin').map(grant => grant.principal) };
}

export function sealMachineOwnerShareStatementFromGrantsV1(
  grants: Readonly<Record<MachineAccessRoleV1, readonly PrincipalRefV1[]>>,
  params: MachineOwnerShareSealParamsV1,
): MachineOwnerShareStatementEnvelopeV1 | undefined {
  return sealMachineOwnerShareStatementV1({
    ...params,
    use: addRecipientsToShareStatementV1(null, grants.use.map(readShareStatementRecipientV1)),
    manage: addRecipientsToShareStatementV1(null, grants.manage.map(readShareStatementRecipientV1)),
  });
}

type MachineOwnerShareSealParamsV1 = Readonly<{
  identity: MachineOwnerShareIdentityV1;
  contentRoot: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
}>;

function sealMachineOwnerShareStatementV1(
  { identity, contentRoot, randomBytes, use, manage }: MachineOwnerShareSealParamsV1
    & Pick<MachineOwnerShareStatementV1, 'use' | 'manage'>,
): MachineOwnerShareStatementEnvelopeV1 | undefined {
  if (!use && !manage) return undefined;
  return {
    t: 'encrypted',
    c: sealAccountScopedJsonFrameV2({
      kind: KIND, key: deriveAccountScopedCipherKeyV2(contentRoot, KIND),
      serialized: JSON.stringify(MachineOwnerShareStatementV1Schema.parse({ v: 1, ...identity, use, manage })),
      randomBytes,
    }),
  };
}

export async function openMachineOwnerShareStatementV1(
  value: unknown, identity: MachineOwnerShareIdentityV1, contentRoot: Uint8Array,
  readHistory?: ReadAccountScopedPredecessorHistory,
): Promise<MachineOwnerShareStatementV1 | null> {
  const envelope = MachineOwnerShareStatementEnvelopeV1Schema.safeParse(value);
  if (!envelope.success) return null;
  const opened = await openAccountScopedBlobCiphertextWithHistory({
    kind: KIND, ciphertext: envelope.data.c, material: { type: 'contentRoot', contentRoot },
    source: 'trusted_stored_field', readPredecessorHistory: readHistory,
  });
  const result = MachineOwnerShareStatementV1Schema.safeParse(opened?.value);
  if (!result.success) return null;
  const record = result.data;
  return record.homeId === identity.homeId && record.accountId === identity.accountId
    && record.machineId === identity.machineId && record.installationId === identity.installationId ? record : null;
}

/** Team IDs come from the same access routes that Home admitted for this caller. */
export function machineOwnerShareRoleV1(record: MachineOwnerShareStatementV1 | null, accountId: string,
  teams: readonly string[],
): MachineAccessRoleV1 | null {
  const names = (statement: ShareStatementV1 | null | undefined) => shareStatementNamesRecipientV1(statement, { kind: 'account', accountId })
    || teams.some(teamId => shareStatementNamesRecipientV1(statement, { kind: 'team', teamId }));
  return names(record?.manage) ? 'manage' : names(record?.use) ? 'use' : null;
}

export function machineOwnerShareAdmitsV1(record: MachineOwnerShareStatementV1 | null, accountId: string,
  teams: readonly string[], role: MachineAccessRoleV1,
): boolean {
  const granted = machineOwnerShareRoleV1(record, accountId, teams);
  return granted === 'manage' || granted === role;
}

/** App and CLI use the same record edit and the same metadata compare-and-swap. */
export async function updateMachineOwnerShareStatementV1(params: Readonly<{
  port: MachineMetadataFieldPortV1;
  identity: MachineOwnerShareIdentityV1;
  contentRoot: Uint8Array;
  randomBytes: (length: number) => Uint8Array;
  change: MachineShareChange;
  readRemaining?: () => Promise<Readonly<Record<MachineAccessRoleV1, readonly PrincipalRefV1[]>> | null>;
  readHistory?: ReadAccountScopedPredecessorHistory;
  signal?: AbortSignal;
}>) {
  while (!params.signal?.aborted) {
    const incumbent = await readMachineMetadataSnapshotV1(params.port);
    if (incumbent.status !== 'ready') return incumbent.status;
    const previous = incumbent.metadata.ownerShareStatement;
    const record = await openMachineOwnerShareStatementV1(previous, params.identity, params.contentRoot, params.readHistory);
    // Only an explicit grant can start a replacement statement. Removal already reached Home.
    if (!record && params.change.role === undefined) return 'unchanged';
    const recipient = readShareStatementRecipientV1(params.change.principal);
    const remaining = record ? await params.readRemaining?.().catch(() => null) : undefined;
    if (record && recipient.kind !== 'account' && !remaining) return 'unavailable';
    // Whoever Home no longer lists at all leaves with this change. The list never adds anybody.
    const listed = remaining && [...remaining.use, ...remaining.manage];
    const retireUnlisted = (statement: ShareStatementV1 | null) => listed ? (statement?.accountIds ?? [])
      .filter(accountId => !listed.some(principal => principal.kind === 'account' && principal.accountId === accountId))
      .reduce(removeAccountFromShareStatementV1, retainShareStatementTeamsV1(statement, listed)) : statement;
    const edit = (role: MachineAccessRoleV1): ShareStatementV1 | null => {
      const original = retireUnlisted(record?.[role] ?? null);
      const selected = params.change.role === role;
      const retained = recipient.kind === 'account'
        ? selected ? original : removeAccountFromShareStatementV1(original, recipient.accountId)
        : retainShareStatementTeamsV1(original, remaining?.[role] ?? []);
      return selected ? addRecipientsToShareStatementV1(retained, [recipient]) : retained;
    };
    const use = edit('use');
    const manage = edit('manage');
    if (!use && !manage && !record) return 'unchanged';
    const next = sealMachineOwnerShareStatementV1({ ...params, use, manage });
    // The edit basis is already open. Re-observe through the port only after an uncertain write.
    let initial = true;
    const result = await mutateMachineMetadataFieldV1({
      expectedMetadataVersion: incumbent.metadataVersion, expectedPolicy: previous, policy: next, comparison: 'field',
    }, { ...params.port, read: () => {
      if (!initial) return params.port.read();
      initial = false;
      return Promise.resolve(incumbent);
    } }, {
      project: metadata => metadata.ownerShareStatement,
      apply: (metadata, envelope) => {
        const { ownerShareStatement: _previous, ...rest } = metadata;
        return envelope === undefined ? rest : { ...rest, ownerShareStatement: envelope };
      },
      equal: (left, right) => left === right || sameStrictJsonValue(left, right),
    }, { signal: params.signal });
    if (result.status !== 'conflict' || result.metadataVersion <= incumbent.metadataVersion) return result.status;
  }
  return 'cancelled';
}
