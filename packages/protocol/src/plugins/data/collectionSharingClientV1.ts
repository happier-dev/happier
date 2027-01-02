import { PluginCollectionSharingClientErrorV1, type PluginCollectionSharingRefusalDetailsV1 } from './collectionSharingClientErrorV1.js';
export { PluginCollectionSharingClientErrorV1 } from './collectionSharingClientErrorV1.js';
import type { AccountScopedContentCryptoMaterial, AdmittedAccountWritePolicy } from '../../crypto/accountScopedCipher.js';
import { readHomeDomainConfirmedRollbackV1 } from '../../actions/homeDomainHttpBinding.js';
import { isPluginError } from '../errorPredicate.js';
import { createRecoverySelectedResealHistoryReader, type RecoverySelectedResealHistory } from '../../auth/recoveryHistoryV1.js';
import { CHANNEL_DELIVERIES_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '../../actions/channelManagementActionIdsV1.js';
import { ENCRYPTED_DATA_KEY_V1_BYTES } from '../../crypto/encryptedDataKeyEnvelopeV1.js';
import type { PrincipalRefV1 } from '../../teams/principal.js';
import { hasResourceAccessLevelV1 } from '../../teams/resourceGrantAccessV1.js';
import { AccountRecipientKeyUnavailableError, createResourceRecipientVerificationPassV1, isResourceRecipientEnvelopeOwedV1, refreshOwnResourceKeyCopyV1, requireOwnAccountSealRecipientV1, sealResourceRecipientKeyEnvelopesV1,
  runResourceRecipientKeyPreparationV1, type VerifyResourceRecipientV1 } from '../../teams/resourceRecipientKeyPreparationV1.js';
import { admitItemRecipientsV1, editItemShareV1, EMPTY_ITEM_SHARE_AUDIENCE_V1, removeItemTeamAudiencesV1, type ItemRecipientAdmissionV1, type ItemSharesV1 } from '../../teams/itemShareRecordV1.js';
import { itemShareRemovalV1, pressItemShareV1, shareItemEditV1, unshareItemEditV1, type ItemShareEditV1, type ItemShareRecordHost } from '../../teams/itemSharePressV1.js';
import { createPluginCollectionLogicalRowReaderV1, decodePluginCollectionLogicalRowV1, encodePluginCollectionLogicalValueV1,
  type PluginCollectionLogicalValueV1, type PluginCollectionRowKeyV1 } from './collectionLogicalCodecV1.js';
import { PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1 } from './collectionLimitsV1.js';
import { PluginCollectionRowIdV1Schema, type NormalizedPluginAccountCollectionContractV1 } from './collectionsV1.js';
import {
  PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1 as paths,
  PluginCollectionOwedRecipientWorkV1Schema, PluginCollectionSharingCensusResponseV1Schema, PluginCollectionSharingCommitKeysResponseV1Schema, PluginCollectionSharingErrorV1Schema,
  PluginCollectionSharingGrantsResponseV1Schema, PluginCollectionSharingListResponseV1Schema,
  PluginCollectionSharingMutationResponseV1Schema, PluginCollectionSharingResourceV1Schema, PluginCollectionSharingSetGrantResponseV1Schema,
  type PluginCollectionOwedRecipientWorkV1, type PluginCollectionSharingAddressV1, type PluginCollectionSharingCensusResponseV1, type PluginCollectionSharingResourceV1,
  type PluginCollectionSharingSetGrantRequestV1, type PluginCollectionSharingListRequestV1,
} from './collectionSharingV1.js';

type OpenedCollectionResourceKey = Readonly<{ dataKey: Uint8Array; authoredBy?: 'account'; historical?: true }>;

/** A hosted alert or digest can be written with the Account's recipient copy. */
export function admitsPluginCollectionRowResourceKeyV1(
  collection: Pick<NormalizedPluginAccountCollectionContractV1, 'pluginId' | 'collectionId'>,
  owned: boolean,
  authoredBy?: 'account',
): boolean {
  return !owned || authoredBy === 'account' || (collection.pluginId === CONVERSATION_CORE_PLUGIN_ID_V1
    && collection.collectionId === CHANNEL_DELIVERIES_COLLECTION_ID);
}

type ResourceKeyHistory = Pick<ReturnType<typeof createRecoverySelectedResealHistoryReader>, 'read'>;
type OperationKind = 'read' | 'mutation';
type OperationOutcome = 'refused' | 'failed' | 'uncertain';

const isCollectionPressRefusal = (cause: unknown): boolean => {
  if (cause instanceof PluginCollectionSharingClientErrorV1) return cause.outcome === 'refused';
  if (!isPluginError(cause) || !('details' in cause.data)) return false;
  const { details } = cause.data;
  if (!details || typeof details !== 'object') return false;
  if ('outcome' in details && details.outcome === 'refused') return true;
  return 'statusCode' in details && typeof details.statusCode === 'number'
    && readHomeDomainConfirmedRollbackV1(details.statusCode, details)?.code === cause.code;
};
type SharedIndexQuery = NonNullable<PluginCollectionSharingListRequestV1['query']>;
type ListOptions = Readonly<Pick<PluginCollectionSharingListRequestV1, 'cursor' | 'limit' | 'sharedWithTeamId'> & {
  query?: Readonly<Pick<SharedIndexQuery, 'index' | 'order' | 'cursor' | 'range'> & {
    prefix?: Readonly<SharedIndexQuery['prefix']>;
    prefixes?: readonly Readonly<SharedIndexQuery['prefix']>[];
    limit?: SharedIndexQuery['limit'];
  }>;
}>;


/** Transport and key custody belong to each realm; logical sharing has one owner. */
export type PluginCollectionSharingClientOptionsV1<TValue extends PluginCollectionLogicalValueV1> = Readonly<{
  accountId: string;
  /** The Account mode this device admitted. The Home's word about a row never replaces it. */
  accountMode: 'plain' | 'e2ee';
  readHomeId?: () => string | null | undefined | Promise<string | null | undefined>;
  contract: NormalizedPluginAccountCollectionContractV1;
  isValidLogicalValue: (value: PluginCollectionLogicalValueV1) => value is TValue;
  parseStoredLogicalValue: (value: PluginCollectionLogicalValueV1) => TValue | null;
  requireCurrent: () => void | Promise<void>;
  request: (path: string, body: unknown, options: Readonly<{ kind: OperationKind }>) => Promise<Readonly<{ status: number; body: unknown }>>;
  crypto: Readonly<{
    accountMaterial: AccountScopedContentCryptoMaterial | null;
    readPredecessorHistory?: () => Promise<RecoverySelectedResealHistory | null>;
    readWritePolicy: () => Promise<AdmittedAccountWritePolicy>;
    randomBytes: (length: number) => Uint8Array;
    /** Seal the own copy with the host's current Account content custody. */
    sealOwnDataKey: (dataKey: Uint8Array) => string | Promise<string>;
    /** Reads and admitted writes may receive history. The caller must report predecessor custody. */
    openKey: (envelope: string, history?: ResourceKeyHistory) => Promise<OpenedCollectionResourceKey | null>;
    /** The X-Wing public key this device derives from its own current recovery key. */
    readOwnXWingPublicKey?: () => Promise<Uint8Array | null | undefined>;
  }>;
  /** Whom this Account chose for its own Collection items. Opened for a share, and when somebody is owed a key. */
  openShareRecord: () => Promise<ItemShareRecordHost>;
  createError?: (code: string, outcome: OperationOutcome, details?: PluginCollectionSharingRefusalDetailsV1) => Error;
  /** A realm error already classified by its canonical transport is not reinterpreted. */
  isTypedError?: (error: unknown) => boolean;
}>;

/** One Account census, followed only by work for the returned owner rows. */
export async function repairOwedPluginCollectionRecipientsV1(options: Readonly<{
  accountId: string;
  readOwed: () => Promise<unknown>;
  repair: (ref: PluginCollectionOwedRecipientWorkV1['ref'], items: readonly PluginCollectionOwedRecipientWorkV1[]) => Promise<void>;
}>): Promise<void> {
  const response = await options.readOwed();
  if (!response || typeof response !== 'object' || !('items' in response) || !Array.isArray(response.items)) return;
  const byContract = new Map<string, PluginCollectionOwedRecipientWorkV1[]>();
  for (const entry of response.items as unknown[]) {
    const item = PluginCollectionOwedRecipientWorkV1Schema.safeParse(entry);
    if (!item.success || item.data.census.ownerAccountId !== options.accountId || item.data.census.access !== 'owner'
      || item.data.census.encryptionMode !== 'e2ee' || item.data.census.recipients.length === 0) continue;
    const { ref } = item.data;
    const key = JSON.stringify([ref.pluginId, ref.collectionId, ref.schemaVersion, ref.contractDigest]);
    const group = byContract.get(key);
    if (group) group.push(item.data);
    else byContract.set(key, [item.data]);
  }
  for (const items of byContract.values()) {
    await options.repair(items[0]!.ref, items).catch(() => undefined);
  }
}

export function createPluginCollectionSharingClientV1<TValue extends PluginCollectionLogicalValueV1>(
  options: PluginCollectionSharingClientOptionsV1<TValue>,
) {
  const error = (code: string, outcome: OperationOutcome = 'refused', details?: PluginCollectionSharingRefusalDetailsV1) =>
    options.createError?.(code, outcome, details) ?? new PluginCollectionSharingClientErrorV1(code, outcome, details);
  const contract = options.contract;
  const identity = { pluginId: contract.pluginId, collectionId: contract.collectionId };
  const contractRef = { ...identity, schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest };
  const address = (ownerAccountId: string, rowId: string) => ({ ...identity, ownerAccountId, rowId });
  const recordId = (rowId: string) => JSON.stringify([identity.pluginId, identity.collectionId, rowId]);
  const validateIdentity = (value: PluginCollectionSharingAddressV1, expected?: Readonly<{ ownerAccountId: string; rowId: string }>) => {
    if (value.pluginId !== identity.pluginId || value.collectionId !== identity.collectionId
      || (expected && (value.ownerAccountId !== expected.ownerAccountId || value.rowId !== expected.rowId))) {
      throw error('collection_content_unavailable', 'failed');
    }
  };
  const parse = <T>(schema: Readonly<{ parse: (value: unknown) => T }>, body: unknown, kind: OperationKind = 'read'): T => {
    try { return schema.parse(body); }
    catch { throw error('collection_content_unavailable', kind === 'mutation' ? 'uncertain' : 'failed'); }
  };
  const request = async (path: string, body: unknown, kind: OperationKind = 'read') => {
    await options.requireCurrent();
    let response: Awaited<ReturnType<typeof options.request>>;
    try { response = await options.request(path, body, { kind }); }
    catch (cause) {
      if (cause instanceof PluginCollectionSharingClientErrorV1 || options.isTypedError?.(cause)) throw cause;
      const code = cause !== null && typeof cause === 'object' && 'code' in cause && typeof cause.code === 'string'
        ? cause.code : 'collection_unavailable';
      throw error(code, kind === 'mutation' ? 'uncertain' : 'failed');
    }
    if (kind === 'read') await options.requireCurrent();
    if (response.status < 200 || response.status >= 300) {
      const rollback = readHomeDomainConfirmedRollbackV1(response.status, response.body);
      if (rollback) throw error(rollback.code, 'refused', rollback.details);
      const refusal = PluginCollectionSharingErrorV1Schema.safeParse(response.body);
      if (refusal.success) throw error(refusal.data.error, 'refused', refusal.data);
      throw error('collection_unavailable', kind === 'mutation' ? 'uncertain' : 'failed');
    }
    return response.body;
  };
  const list = async (input: ListOptions, projection?: PluginCollectionSharingListRequestV1['projection']) => {
    const body = await request(paths.sharedWithMe, {
      ...identity, readerContext: contractRef,
      ...(input.cursor === undefined ? {} : { cursor: input.cursor }),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.sharedWithTeamId === undefined ? {} : { sharedWithTeamId: input.sharedWithTeamId }),
      ...(input.query === undefined ? {} : { query: input.query }),
      ...(projection === undefined ? {} : { projection }),
    });
    if (body === null || typeof body !== 'object' || !('recipientKeyCensuses' in body)) {
      return parse(PluginCollectionSharingListResponseV1Schema, body);
    }
    // Repair is optional. A malformed census must not fail the authorized page or its other repairs.
    const { recipientKeyCensuses, ...page } = body;
    const result = parse(PluginCollectionSharingListResponseV1Schema, page);
    if (!Array.isArray(recipientKeyCensuses) || recipientKeyCensuses.length > PLUGIN_COLLECTION_QUERY_MAX_ROWS_V1) return result;
    return { ...result, recipientKeyCensuses: recipientKeyCensuses.flatMap(census => {
      const parsed = PluginCollectionSharingCensusResponseV1Schema.safeParse(census);
      return parsed.success ? [parsed.data] : [];
    }) };
  };
  const withResourceHistory = async <T>(use: (history?: ResourceKeyHistory) => Promise<T>): Promise<T> => {
    const { readPredecessorHistory } = options.crypto;
    if (!readPredecessorHistory) return use();
    const history = createRecoverySelectedResealHistoryReader(readPredecessorHistory);
    try { return await use(history); }
    finally { history.dispose(); }
  };
  const open = async (
    resource: PluginCollectionSharingResourceV1,
    resourceHistory?: ResourceKeyHistory,
    checkCurrent = true,
    preparedKey?: Readonly<{ envelope: string; opened: OpenedCollectionResourceKey }>,
  ) => {
    validateIdentity(resource);
    if (resource.row.rowId !== resource.rowId) throw error('collection_content_unavailable', 'failed');
    if (resource.ownerAccountId === options.accountId && options.accountMode === 'e2ee' && resource.encryptionMode === 'plain') throw error('collection_content_mode_mismatch');
    let dataKey: Uint8Array | null = null;
    let historical = false;
    let authoredBy: OpenedCollectionResourceKey['authoredBy'];
    if (resource.encryptionMode === 'plain') {
      if (resource.row.content.t !== 'plain' || resource.encryptedDataKey !== null) throw error('collection_content_mode_mismatch');
    } else if (resource.row.content.t !== 'encrypted') throw error('collection_content_mode_mismatch');
    else if (resource.row.content.k === 'collection') {
      if (!resource.encryptedDataKey) throw error('collection_content_unavailable');
      let opened: Awaited<ReturnType<typeof options.crypto.openKey>>;
      try {
        opened = preparedKey?.envelope === resource.encryptedDataKey
          ? preparedKey.opened : await options.crypto.openKey(resource.encryptedDataKey, resourceHistory);
      }
      catch (cause) {
        if (checkCurrent) await options.requireCurrent();
        throw cause;
      }
      if (!opened || opened.dataKey.length !== ENCRYPTED_DATA_KEY_V1_BYTES || (opened.historical && !resourceHistory)
        || !admitsPluginCollectionRowResourceKeyV1(contract, resource.ownerAccountId === options.accountId, opened.authoredBy)) {
        opened?.dataKey.fill(0);
        throw error('collection_content_unavailable');
      }
      dataKey = opened.dataKey;
      historical = opened.historical === true;
      authoredBy = opened.authoredBy;
    } else if (resource.ownerAccountId !== options.accountId || resource.encryptedDataKey !== null) {
      throw error('collection_content_mode_mismatch');
    }
    const rowKey: PluginCollectionRowKeyV1 = dataKey ? { resourceDataKey: dataKey, ownerAccountId: resource.ownerAccountId } : {};
    const input = { contract, row: resource.row,
      encryptionMode: resource.encryptionMode, material: options.crypto.accountMaterial,
      ...rowKey, parseStoredLogicalValue: options.parseStoredLogicalValue };
    const { readPredecessorHistory } = options.crypto;
    const reader = checkCurrent && resource.encryptionMode === 'e2ee' && !dataKey && readPredecessorHistory
      ? createPluginCollectionLogicalRowReaderV1(async () => {
        try { return await readPredecessorHistory(); }
        catch (cause) {
          await options.requireCurrent();
          throw cause;
        }
      }) : undefined;
    try {
      const decoded = reader ? await reader.decode(input) : decodePluginCollectionLogicalRowV1(input);
      if (decoded.status !== 'decoded') throw error('collection_content_unavailable');
      if (checkCurrent) await options.requireCurrent();
      return { resource, dataKey: historical ? null : dataKey, authoredBy, namesRow: decoded.namesRow === true, logical: { ownerAccountId: resource.ownerAccountId, access: resource.access,
        rowId: decoded.rowId, revision: decoded.revision, value: decoded.value } };
    } finally {
      reader?.dispose();
      if (historical) dataKey?.fill(0);
    }
  };
  const admitOwnerAndAudience = (admits: ItemRecipientAdmissionV1): ItemRecipientAdmissionV1 =>
    accountId => accountId === options.accountId || admits(accountId);
  const { sealOwnDataKey } = options.crypto;
  const prepareRecipientKeys = async (input: Pick<Parameters<typeof sealResourceRecipientKeyEnvelopesV1>[0],
    'dataKey' | 'recipients' | 'admits' | 'replaceExisting' | 'verifyRecipient'>) => {
    const homeId = await options.readHomeId?.();
    try {
      return await sealResourceRecipientKeyEnvelopesV1({ ...input, homeId: homeId ?? undefined,
        actor: { accountId: options.accountId, readXWingPublicKey: options.crypto.readOwnXWingPublicKey },
        purpose: 'collection', randomBytes: options.crypto.randomBytes, sealOwnDataKey });
    } catch (cause) {
      if (cause instanceof AccountRecipientKeyUnavailableError) throw error(cause.code);
      throw cause;
    }
  };
  /** One read of the record for a whole page. A record this device can't read admits nobody, so another device delivers. */
  const readAdmissions = () => {
    let shares: Promise<ItemSharesV1 | null> | undefined;
    return async (rowId: string, membersOf?: Parameters<typeof admitItemRecipientsV1>[2]): Promise<ItemRecipientAdmissionV1> =>
      admitItemRecipientsV1(await (shares ??= options.openShareRecord()
        .then(async host => host.mode === 'e2ee' ? await host.store.read() : null).catch(() => null)), recordId(rowId), membersOf);
  };
  /**
   * The owner's later-member repair, run when the owner reads the row: whoever the owner's record admits and the Home
   * still owes a key gets one, such as a member who joined the Team after the share. Everybody else keeps waiting.
   * The content has to name the row before its key goes to anybody. A failed repair never fails the read.
   */
  const prepareRecipients = async (
    opened: Awaited<ReturnType<typeof open>>,
    readCensus: (target: PluginCollectionSharingAddressV1) => Promise<PluginCollectionSharingCensusResponseV1>,
    admissions: (rowId: string) => Promise<ItemRecipientAdmissionV1>,
    reportUnavailable = true,
    verifyRecipient?: VerifyResourceRecipientV1,
  ) => {
    const { resource, dataKey } = opened;
    if (!dataKey || !opened.namesRow || resource.encryptionMode !== 'e2ee' || resource.ownerAccountId !== options.accountId) return;
    const target = address(resource.ownerAccountId, resource.rowId);
    try {
      await runResourceRecipientKeyPreparationV1({ purpose: 'collection', dataKey, openedDataEncryptionKey: resource.encryptedDataKey,
        randomBytes: options.crypto.randomBytes,
        readCensus: () => readCensus(target),
        validateIdentity: census => validateIdentity(census, target),
        prepare: async input => input.recipients.some(recipient => isResourceRecipientEnvelopeOwedV1(recipient))
          ? await prepareRecipientKeys({ ...input, verifyRecipient, admits: admitOwnerAndAudience(await admissions(resource.rowId)) }) : [],
        dataKeyChangedError: () => error('collection_revision_conflict'),
        commit: async body => parse(PluginCollectionSharingCommitKeysResponseV1Schema,
          await request(paths.commitKeys, { ...target, ...body }, 'mutation'), 'mutation'),
      });
    } catch (cause) {
      // The owner's next read can retry. Report a declined write without withholding the authorized row.
      if (reportUnavailable && cause && typeof cause === 'object'
        && 'code' in cause && cause.code === 'recipient_key_unavailable') {
        console.warn('Collection recipient key repair refused', cause.code);
      }
    }
  };
  /** The owner's press: the record loses somebody before the Home is asked, and gains somebody once it accepted. */
  const press = async <T extends object>(edit: ItemShareEditV1, callHome: (shares?: ItemSharesV1) => Promise<T>): Promise<T> => {
    const result = await pressItemShareV1({ itemKind: 'collection', ...edit }, {
      openRecord: options.openShareRecord, callHome, isThrownRefusal: isCollectionPressRefusal,
    });
    if ('errorCode' in result) throw error(result.errorCode);
    return result;
  };
  const withdraw = (edit: ItemShareEditV1, path: typeof paths.revokeGrant | typeof paths.revokeTeamGrants, body: unknown) =>
    press(edit, async () => parse(PluginCollectionSharingMutationResponseV1Schema, await request(path, body, 'mutation'), 'mutation'));
  const readResource = async (input: Readonly<{ ownerAccountId: string; rowId: string }>) => {
    const resource = parse(PluginCollectionSharingResourceV1Schema,
      await request(paths.get, { ...address(input.ownerAccountId, input.rowId), readerContext: contractRef }));
    validateIdentity(resource, input);
    return resource;
  };
  const read = async (input: Readonly<{ ownerAccountId: string; rowId: string }>, history?: ResourceKeyHistory) => {
    return open(await readResource(input), history);
  };
  const readCensus = async (target: PluginCollectionSharingAddressV1) =>
    parse(PluginCollectionSharingCensusResponseV1Schema, await request(paths.census, target));
  /** Owners refresh their own copy. Editors can save with the key in their admitted recipient copy. */
  const readForWrite = (target: PluginCollectionSharingAddressV1) => withResourceHistory(async history => {
    const resource = await readResource(target);
    const { encryptedDataKey } = resource;
    const mayUseHistory = resource.access === 'owner'
      || (options.accountMode === 'e2ee' && hasResourceAccessLevelV1(resource.access, 'edit'));
    const retained = history && mayUseHistory && encryptedDataKey ? await options.crypto.openKey(encryptedDataKey, history) : null;
    if (!encryptedDataKey || !retained?.historical || resource.access !== 'owner') {
      try {
        return await open(resource, undefined, true, encryptedDataKey && retained
          ? { envelope: encryptedDataKey, opened: { dataKey: retained.dataKey, authoredBy: retained.authoredBy } } : undefined);
      }
      catch (cause) {
        retained?.dataKey.fill(0);
        throw cause;
      }
    }
    try {
      if (!admitsPluginCollectionRowResourceKeyV1(contract, true, retained.authoredBy)) throw error('collection_content_unavailable');
      const [homeId, xWingPublicKey, census] = await Promise.all([options.readHomeId?.(), options.crypto.readOwnXWingPublicKey?.(), readCensus(target)]);
      validateIdentity(census, target);
      if (!homeId || !xWingPublicKey) throw error('collection_content_unavailable');
      const ownRecipient = await requireOwnAccountSealRecipientV1({ homeId, own: { accountId: options.accountId, xWingPublicKey },
        signedXWingRecipient: census.recipients.find(recipient => recipient.recipientAccountId === options.accountId)?.signedXWingRecipient });
      const refresh = { purpose: 'collection', dataKey: retained.dataKey, openedDataEncryptionKey: encryptedDataKey, ownRecipient,
        opensContent: resourceDataKey => decodePluginCollectionLogicalRowV1({ contract, row: resource.row, encryptionMode: 'e2ee', material: null,
          resourceDataKey, ownerAccountId: options.accountId, parseStoredLogicalValue: options.parseStoredLogicalValue }).status === 'decoded',
        randomBytes: options.crypto.randomBytes,
        commit: async body => parse(PluginCollectionSharingCommitKeysResponseV1Schema,
          await request(paths.commitKeys, { ...target, ...body }, 'mutation'), 'mutation'),
      } satisfies Omit<Parameters<typeof refreshOwnResourceKeyCopyV1>[0], 'authoredBy' | 'sealOwnDataKey'>;
      await refreshOwnResourceKeyCopyV1(retained.authoredBy === 'account'
        ? { ...refresh, authoredBy: 'account', sealOwnDataKey: async key => sealOwnDataKey(key) }
        : refresh);
    } catch (cause) {
      if (cause instanceof AccountRecipientKeyUnavailableError) throw error(cause.code);
      // Another of the owner's devices refreshed it first: the read below opens that copy, or refuses.
      if (!(cause && typeof cause === 'object' && 'code' in cause && cause.code === 'collection_revision_conflict')) throw cause;
    } finally { retained.dataKey.fill(0); }
    return read(target);
  });
  const encode = async (value: TValue, current: Readonly<{ resource: PluginCollectionSharingResourceV1; dataKey: Uint8Array | null }>) => {
    const writePolicy = current.resource.encryptionMode === 'e2ee' && !current.dataKey
      ? await options.crypto.readWritePolicy() : null;
    const rowKey: PluginCollectionRowKeyV1 = current.dataKey
      ? { resourceDataKey: current.dataKey, ownerAccountId: current.resource.ownerAccountId } : {};
    const encoded = encodePluginCollectionLogicalValueV1({ contract, value, isValidLogicalValue: options.isValidLogicalValue,
      encryptionMode: current.resource.encryptionMode, material: options.crypto.accountMaterial,
      writePolicy,
      ...rowKey, randomBytes: options.crypto.randomBytes });
    if (encoded.status !== 'encoded') throw error('collection_content_unavailable');
    return encoded;
  };
  return {
    repairOwedRecipients: async (items: readonly PluginCollectionOwedRecipientWorkV1[]) => {
      if (options.accountMode !== 'e2ee') return;
      const admissions = readAdmissions();
      const verifyRecipient = createResourceRecipientVerificationPassV1();
      for (const { census, rosters } of items) {
        try {
          validateIdentity(census, address(options.accountId, census.rowId));
          if (census.access !== 'owner' || census.encryptionMode !== 'e2ee') continue;
          const teams = new Map(rosters.flatMap(({ principal, accountIds }) => principal.kind === 'team' ? [[principal.teamId, accountIds] as const] : []));
          const groups = new Map(rosters.flatMap(({ principal, accountIds }) => principal.kind === 'group' ? [[principal.groupId, accountIds] as const] : []));
          const admits = await admissions(census.rowId, (kind, id) => kind === 'team' ? teams.get(id) : groups.get(id));
          if (!census.recipients.some(recipient => isResourceRecipientEnvelopeOwedV1(recipient)
            && (recipient.recipientAccountId === options.accountId || admits(recipient.recipientAccountId)))) continue;
          // Current custody only. The ordinary row opener proves the key against the row's encrypted identity.
          const opened = await read(census);
          try { await prepareRecipients(opened, async () => census, async () => admits, false, verifyRecipient); }
          finally { opened.dataKey?.fill(0); }
        } catch {
          // A later wake or owner read can finish this row. Other owed rows continue now.
        }
      }
    },
    get: (input: Readonly<{ ownerAccountId: string; rowId: string }>) => withResourceHistory(async history => {
      const opened = await read(input, history);
      await prepareRecipients(opened, readCensus, readAdmissions());
      return opened.logical;
    }),
    put: async (input: Readonly<{ ownerAccountId: string; value: TValue; expectedRevision: number }>) => {
      const rowId = parse(PluginCollectionRowIdV1Schema, input.value[contract.rowIdField]);
      const target = address(input.ownerAccountId, rowId);
      const current = await readForWrite(target);
      try {
        const encoded = await encode(input.value, current);
        const resource = parse(PluginCollectionSharingResourceV1Schema, await request(paths.put, { ...target,
          writerContext: contractRef, expectedRevision: input.expectedRevision, content: encoded.content, projection: encoded.projection }, 'mutation'), 'mutation');
        validateIdentity(resource, target);
        const envelope = current.resource.encryptedDataKey;
        return (await open(resource, undefined, false, envelope && current.dataKey
          ? { envelope, opened: { dataKey: current.dataKey, authoredBy: current.authoredBy } } : undefined)).logical;
      } finally { current.dataKey?.fill(0); }
    },
    /** The current key of the caller's own shared row, for their ordinary Collection write. */
    openOwnKeyForWrite: async (rowId: string) => (await readForWrite(address(options.accountId, rowId))).dataKey,
    sharedWithMe: (input: ListOptions = {}) => withResourceHistory(async history => {
      const result = await list(input);
      const recipientCensuses = new Map((result.recipientKeyCensuses ?? []).map(census =>
        [JSON.stringify([census.ownerAccountId, census.rowId]), census] as const));
      const admissions = readAdmissions();
      const rows = await Promise.all(result.resources.map(async resource => {
        const opened = await open(resource, history);
        const census = recipientCensuses.get(JSON.stringify([resource.ownerAccountId, resource.rowId]));
        if (census) await prepareRecipients(opened, async () => census, admissions);
        return {
          ...opened.logical,
          ...(resource.sharedWithTeamScope === undefined ? {} : { sharedWithTeamScope: resource.sharedWithTeamScope }),
        };
      }));
      return {
        rows,
        ...(result.identities === undefined ? {} : { identities: result.identities }),
        ...(result.nextCursor === null ? {} : { nextCursor: result.nextCursor }),
        ...(result.changeCursor === undefined ? {} : { changeCursor: result.changeCursor }),
      };
    }),
    sharedIdentities: async (input: ListOptions) => {
      const result = await list(input, 'identity');
      if (result.identities === undefined || result.resources.length > 0) throw error('collection_content_unavailable', 'failed');
      return { rows: [] as const, identities: result.identities, ...(result.nextCursor === null ? {} : { nextCursor: result.nextCursor }) };
    },
    listGrants: async (rowId: string) => {
      const target = address(options.accountId, rowId);
      const result = parse(PluginCollectionSharingGrantsResponseV1Schema, await request(paths.grants, target));
      validateIdentity(result, target);
      return { ownerAccountId: result.ownerAccountId, access: result.access, grants: result.grants };
    },
    revokeGrant: (rowId: string, input: Readonly<{ principal: PrincipalRefV1 }>) =>
      withdraw(unshareItemEditV1(recordId(rowId), input.principal), paths.revokeGrant,
        { ...address(options.accountId, rowId), principal: input.principal }),
    revokeTeamGrants: async (rowIds: readonly string[]) => {
      if (!rowIds.length) return { changed: false };
      const ids = new Set(rowIds.map(recordId));
      return withdraw(itemShareRemovalV1(record => removeItemTeamAudiencesV1(record, ids)), paths.revokeTeamGrants,
        { ...identity, ownerAccountId: options.accountId, rowIds });
    },
    setGrant: async (rowId: string, input: Readonly<{ principal: PrincipalRefV1; accessLevel: 'view' | 'edit'; expectedRevision: number; preserveHigherAccess?: true }>) => {
      const target = address(options.accountId, rowId);
      const current = await readForWrite(target);
      const edit = shareItemEditV1(recordId(rowId), input.principal);
      // A row without its own key was never shared, so an entry under its id belongs to a deleted row.
      return press(current.dataKey ? edit : { ...edit,
        narrow: record => editItemShareV1(record, recordId(rowId), () => ({ audience: EMPTY_ITEM_SHARE_AUDIENCE_V1 })) }, async shares => {
        const body: PluginCollectionSharingSetGrantRequestV1 = { ...target, principal: input.principal,
          accessLevel: input.accessLevel, expectedRevision: input.expectedRevision,
          ...(input.preserveHigherAccess ? { preserveHigherAccess: true } : {}) };
        if (current.resource.encryptionMode === 'e2ee') {
          const census = parse(PluginCollectionSharingCensusResponseV1Schema,
            await request(paths.census, { ...target, principal: input.principal }));
          validateIdentity(census, target);
          const chosen = admitItemRecipientsV1(shares ?? null, recordId(rowId));
          // A row whose content doesn't name it yet shares its key after its next save.
          const admits: ItemRecipientAdmissionV1 = accountId => accountId === options.accountId
            ? !current.dataKey || current.authoredBy === 'account'
            : (!current.dataKey || current.namesRow) && chosen(accountId);
          const dataKey = current.dataKey ?? options.crypto.randomBytes(ENCRYPTED_DATA_KEY_V1_BYTES);
          try {
            const prepared = await prepareRecipientKeys({ dataKey, recipients: census.recipients, admits, replaceExisting: !current.dataKey });
            if (current.dataKey) body.recipientKeyEnvelopes = prepared;
            else {
              const ownerKeyEnvelope = prepared.find(item => item.recipientAccountId === options.accountId);
              if (!ownerKeyEnvelope) throw error('recipient_key_unavailable');
              const encoded = await encode(current.logical.value, { resource: current.resource, dataKey });
              body.promotion = { expectedRevision: input.expectedRevision, content: encoded.content, ownerKeyEnvelope,
                recipientKeyEnvelopes: prepared.filter(item => item.recipientAccountId !== options.accountId) };
            }
          } finally { if (!current.dataKey) dataKey.fill(0); }
        }
        return parse(PluginCollectionSharingSetGrantResponseV1Schema, await request(paths.setGrant, body, 'mutation'), 'mutation');
      });
    },
  };
}
