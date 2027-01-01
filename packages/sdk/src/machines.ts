import {
  decodeEncryptedDataKeyEnvelopeV1Base64,
  openEncryptedDataKeyEnvelopeV1,
} from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_SELF_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { resolvePublishedMachineDataEncryptionKeyV1 } from '@happier-dev/protocol/machines/machineStoredContent';
import { ExternalActionMachineBootstrapListV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionMachineBootstrapV1 } from '@happier-dev/protocol/actions/externalActionApi';
import type { ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionTargetV1';

import type { AccountE2eeCustody } from '@happier-dev/sync-client/account/accountEncryptionCurrentnessObservation';

import { HappierTransportError } from './errors.js';
import { admitMachineRowPlainMode, PLAIN_ACCOUNT_KEYS_HELD_REFUSAL, refuseUnverifiedPlain } from './homeReportedPlain.js';
import { openAccountRecipientDataKeyEnvelope } from './openAccountRecipientDataKeyEnvelope.js';

export type HappierMachine = Readonly<{
  id: string;
  kind: 'persistent' | 'ephemeral_session_runner';
  active: boolean;
  revokedAt: number | null;
  replacedByMachineId: string | null;
}>;

export type MachineListOptions = Readonly<{
  signal?: AbortSignal;
}>;

/** Account E2EE material or the exact target's Machine content key. */
export type ProtectedActionMaterial = Readonly<{ type: 'dataKey'; machineKey: Uint8Array; contentRoot?: Uint8Array }>;

export function parseMachineBootstrapRows(
  value: unknown,
): readonly ExternalActionMachineBootstrapV1[] {
  const parsed = ExternalActionMachineBootstrapListV1Schema.safeParse(value);
  if (!parsed.success) {
    throw new HappierTransportError('The Happier machine API returned an invalid response.');
  }
  return parsed.data;
}

export function parseMachineListResponse(value: unknown): readonly HappierMachine[] {
  return Object.freeze(parseMachineBootstrapRows(value).map((row) => Object.freeze({
    id: row.id,
    kind: row.kind,
    active: row.active,
    revokedAt: row.revokedAt,
    replacedByMachineId: row.replacedByMachineId,
  })));
}

export type MachineProtectedActionMaterialResolution =
  /**
   * Not a restricted Runner: the released Account-material sealing applies.
   * `cacheable` is true only when the target resolved to an explicit, active,
   * non-shared persistent Machine row owned by this Account (never for unlisted
   * targets that may later receive a sharing grant).
   */
  | Readonly<{ kind: 'account'; cacheable?: boolean }>
  | Readonly<{ kind: 'runner'; material: ProtectedActionMaterial }>
  | Readonly<{ kind: 'machine'; material: ProtectedActionMaterial }>
  | Readonly<{ kind: 'plain' }>
  | Readonly<{ kind: 'needs_account_material' }>
  | Readonly<{ kind: 'unavailable' }>;

async function openPublishedMachineEnvelope(
  published: string,
  material: ProtectedActionMaterial,
): Promise<Uint8Array | null> {
  try {
    const envelope = decodeEncryptedDataKeyEnvelopeV1Base64(published);
    if (!envelope) return null;
    if (envelope[0] === ENCRYPTED_DATA_KEY_LEGACY_TAG) {
      return openEncryptedDataKeyEnvelopeV1({ envelope, recipientSecretKeyOrSeed: material.machineKey });
    }
    if (!material.contentRoot) return null;
    if (envelope[0] === ENCRYPTED_DATA_KEY_SELF_TAG) {
      return openEncryptedDataKeyEnvelopeV1({ envelope, contentRoot: material.contentRoot, purpose: 'machine' });
    }
    return await openAccountRecipientDataKeyEnvelope(envelope, material.contentRoot, 'machine');
  } catch {
    return null;
  }
}

/**
 * Decides what a protected Action targeting this exact Machine or Session seals
 * against.
 *
 * A restricted Runner holds no Account material by contract, so a request
 * sealed with the Account key is unreadable there. Its own Machine content key
 * is published as an Account-sealed envelope authenticated by the creator's
 * strict binding; this resolves that key through the one canonical Machine
 * content-key owner, with the Home, creator Account and exact Machine supplied
 * from the row the target named and then re-proved against that binding rather
 * than trusted. Any mismatch — substituted binding, verifier fact, envelope or
 * Machine — resolves `unavailable`, and the caller fails closed instead of
 * falling back to the Account key or to plaintext.
 *
 * A Session target selects the Runner through its activation-signed claim, and
 * the same owner accepts the key only when that claim — verified under the
 * activation identity that authenticates the key binding — names this exact
 * Session, Machine and activation. The key binding alone signs no Session, so
 * an authentic key for Runner B is not proof that B holds Session A: a request
 * sealed to B's key would be disclosed to B's key holder even though an honest
 * B refuses the foreign Session before opening it. The Home therefore relays
 * the correspondence but cannot author it. One activation owns one Session and
 * one Machine, so a genuine projection names at most one Runner per Session;
 * more than one is a Home-authored ambiguity and fails closed. A Session no
 * Runner claims keeps the released Account sealing, which the Home cannot open.
 */
type MachineBootstrapRowIndex = Readonly<{
  byId: ReadonlyMap<string, ExternalActionMachineBootstrapV1>;
  byRunnerSessionId: ReadonlyMap<string, ExternalActionMachineBootstrapV1 | 'ambiguous'>;
}>;

const machineBootstrapRowIndexes = new WeakMap<readonly ExternalActionMachineBootstrapV1[], MachineBootstrapRowIndex>();

function getMachineBootstrapRowIndex(rows: readonly ExternalActionMachineBootstrapV1[]): MachineBootstrapRowIndex {
  const cached = machineBootstrapRowIndexes.get(rows);
  if (cached !== undefined) return cached;
  const byId = new Map<string, ExternalActionMachineBootstrapV1>();
  const byRunnerSessionId = new Map<string, ExternalActionMachineBootstrapV1 | 'ambiguous'>();
  for (let i = 0; i < rows.length; i += 1) {
    const candidate = rows[i]!;
    if (!byId.has(candidate.id)) byId.set(candidate.id, candidate);
    if (candidate.kind === 'ephemeral_session_runner') {
      const sessionId = candidate.runnerClaim?.payload.binding.sessionId;
      if (sessionId !== undefined) {
        byRunnerSessionId.set(sessionId, byRunnerSessionId.has(sessionId) ? 'ambiguous' : candidate);
      }
    }
  }
  const index: MachineBootstrapRowIndex = { byId, byRunnerSessionId };
  machineBootstrapRowIndexes.set(rows, index);
  return index;
}

export async function resolveMachineProtectedActionMaterial(params: Readonly<{
  rows: readonly ExternalActionMachineBootstrapV1[];
  target: ExternalActionTargetV1;
  homeServerIdentityId: string;
  accountId: string;
  /** Whether the credential carries Account content keys, even before `accountMaterial` is fetched. */
  accountE2eeCustody: AccountE2eeCustody;
  accountMaterial?: ProtectedActionMaterial;
}>): Promise<MachineProtectedActionMaterialResolution> {
  const target = params.target;
  const index = getMachineBootstrapRowIndex(params.rows);
  let row: ExternalActionMachineBootstrapV1 | undefined;
  if (target.kind === 'machine') {
    row = index.byId.get(target.machineId);
  } else {
    const claimed = index.byRunnerSessionId.get(target.sessionId);
    if (claimed === 'ambiguous') return { kind: 'unavailable' };
    row = claimed;
  }
  if (!row) return { kind: 'account' };
  if (row.kind !== 'ephemeral_session_runner') {
    const shared = row.access !== undefined && row.access !== null
      && row.access.custodian.accountId !== params.accountId;
    // Resource mode, not actor/custodian equality, decides a Plain invocation.
    // Older rows without an access projection retain released Account sealing.
    if (!shared && row.access?.resourceMode !== 'plain') {
      const cacheable = target.kind === 'machine'
        && row.kind === 'persistent'
        && row.revokedAt === null
        && row.replacedByMachineId === null;
      return cacheable ? { kind: 'account', cacheable: true } : { kind: 'account' };
    }
    if (row.access?.accessState !== 'ready'
      || !row.installationId || row.revokedAt !== null || row.replacedByMachineId !== null) {
      return { kind: 'unavailable' };
    }
    if (row.access.resourceMode === 'plain') {
      const resolution = await resolvePublishedMachineDataEncryptionKeyV1({
        machine: row, openedDataEncryptionKey: null, viewerAccountId: params.accountId,
      });
      if (resolution.status !== 'plain') return { kind: 'unavailable' };
      const { access } = row;
      refuseUnverifiedPlain(() => admitMachineRowPlainMode({ access, viewerAccountId: params.accountId,
        custody: params.accountE2eeCustody }), PLAIN_ACCOUNT_KEYS_HELD_REFUSAL);
      return { kind: 'plain' };
    }
    if (!params.accountMaterial) return { kind: 'needs_account_material' };
    const openedDataEncryptionKey = typeof row.dataEncryptionKey === 'string'
      ? await openPublishedMachineEnvelope(row.dataEncryptionKey, params.accountMaterial)
      : null;
    const resolution = await resolvePublishedMachineDataEncryptionKeyV1({
      machine: row,
      openedDataEncryptionKey,
      expectedAccountMode: 'e2ee',
      viewerAccountId: params.accountId,
    });
    if (resolution.status === 'e2ee') return { kind: 'machine', material: { type: 'dataKey', machineKey: resolution.dataKey } };
    openedDataEncryptionKey?.fill(0);
    return { kind: 'unavailable' };
  }
  if (!params.accountMaterial) return { kind: 'needs_account_material' };
  const openedDataEncryptionKey = typeof row.dataEncryptionKey === 'string'
    ? await openPublishedMachineEnvelope(row.dataEncryptionKey, params.accountMaterial)
    : null;
  const resolution = await resolvePublishedMachineDataEncryptionKeyV1({
    machine: {
      id: row.id,
      kind: row.kind,
      installationId: row.installationId,
      dataEncryptionKey: row.dataEncryptionKey,
      runnerContentKeyBinding: row.runnerContentKeyBinding,
      runnerClaim: row.runnerClaim,
    },
    openedDataEncryptionKey,
    expectedAccountMode: 'e2ee',
    expectedRunnerBinding: {
      homeServerIdentityId: params.homeServerIdentityId,
      creatorAccountId: params.accountId,
      machineId: row.id,
      accountScopedMaterial: params.accountMaterial,
      ...(target.kind === 'session' ? { sessionId: target.sessionId } : {}),
    },
  });
  if (resolution.status === 'e2ee') return { kind: 'runner', material: { type: 'dataKey', machineKey: resolution.dataKey } };
  openedDataEncryptionKey?.fill(0);
  return { kind: 'unavailable' };
}
