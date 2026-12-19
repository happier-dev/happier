import { z } from 'zod/mini';
import { REMOTE_HOST_ROWS_ROUTE_V1, REMOTE_HOST_ACCOUNT_KV_KEY_V1, RemoteHostCatalogRowMutationV1Schema,
  RemoteHostCatalogRowReadResponseV1Schema, RemoteHostCatalogRowMutationResponseV1Schema,
  assertRemoteHostCatalogContentForModeV1, readRemoteHostCatalogRecordV1,
  type RemoteHostCatalogRowMutationV1, type RemoteHostCatalogRowMutationResponseV1,
} from '@happier-dev/protocol/remoteHosts/remoteHostRecordV1';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretPromoteInputV1Schema, SavedSecretCatalogReferenceCensusV1Schema,
  type SharedSavedSecretCreateInputV1, type SavedSecretCatalogReferenceCensusV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { listSavedSecretReferenceCatalogRefsV1 } from '@happier-dev/protocol/account/settings/savedSecretMutationOwner';
import type { Fastify } from '@/app/api/types';
import { createAccountScopedHttpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { requirePresentUser } from '@/app/api/utils/requirePresentUser';
import { AccountRouteAuthenticationForbiddenResponseSchema } from '@/app/api/utils/enableAuthentication';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { inReadSnapshot, inTx, transactionResult, type TransactionResult, type Tx } from '@/storage/inTx';
import { afterAccountChangePublication } from '@/app/changes/markAccountChanged';
import { acquireAccountEncryptionTransitionFenceInTx } from '@/app/encryption/accountEncryptionTransition';
import { AccountSettingsPublicationConflict } from '@/app/accountSettings/writeAccountSettingsInTx';
import { readUserKvMutationConflict } from '@/app/kv/kvMutate';
import { decodeSavedSecretResourceEnvelopes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { acquireSavedSecretCreationAccountsInTx, promoteSavedSecretResourceInTx, SavedSecretResourceTransactionAbort,
  type SavedSecretResourceServiceError } from '@/app/account/savedSecrets/savedSecretResourceService';
import type { TeamOperationAuthenticationContext } from '@/app/teams/actorContext';
import { readRemoteHostCatalogRowInTx, mutateRemoteHostCatalogRowInTx } from './remoteHostRows';

async function resourcePacketFailureInTx(tx: Tx, accountId: string, mutation: RemoteHostCatalogRowMutationV1,
  error: SavedSecretResourceServiceError): Promise<RemoteHostCatalogRowMutationResponseV1> {
  const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, accountId, "content", { includeSettings: true });
  if (fence.status === 'account_not_found') return { status: 'account-not-found' };
  if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent', reason: fence.reason };
  if (error === 'settings_conflict') return { status: 'settings-conflict', revision: fence.account.settingsVersion };
  const row = await readRemoteHostCatalogRowInTx(tx, { accountId });
  if (row.status !== 'present' && row.status !== 'absent' && row.status !== 'deleted') return row;
  if (error === 'references_conflict') {
    const revision = row.status === 'absent' ? 'absent' : row.revision;
    return revision !== mutation.expectedRevision ? { status: 'conflict', revision: revision === 'absent' ? -1 : revision }
      : { status: 'references-conflict' };
  }
  return { status: error === 'settings_invalid' ? 'invalid-stored-content' : 'references-invalid', reason: error };
}

async function promoteRemoteHostPacketInTx(tx: Tx, input: Readonly<{
  accountId: string; authentication?: TeamOperationAuthenticationContext;
  mutation: RemoteHostCatalogRowMutationV1; resources: readonly SharedSavedSecretCreateInputV1[];
  referenceCensus?: SavedSecretCatalogReferenceCensusV1;
}>): Promise<RemoteHostCatalogRowMutationResponseV1 | TransactionResult<RemoteHostCatalogRowMutationResponseV1>> {
  await acquireSavedSecretCreationAccountsInTx(tx, { accountId: input.accountId, resources: input.resources });
  const fence = await acquireAccountEncryptionTransitionFenceInTx(tx, input.accountId, "content");
  if (fence.status === 'account_not_found') return { status: 'account-not-found' };
  if (fence.status === 'account_inconsistent') return { status: 'account-inconsistent', reason: fence.reason };
  const accountMode = fence.account.currentness.encryptionMode;
  try { assertRemoteHostCatalogContentForModeV1(input.mutation.content, accountMode); }
  catch { return { status: 'account-mode-mismatch' }; }
  const row = await readRemoteHostCatalogRowInTx(tx, input);
  if (row.status !== 'present' && row.status !== 'absent' && row.status !== 'deleted') return row;
  let resourceRefs: string[] = [];
  if (input.mutation.expectedRevision !== 'absent' && row.status === 'present') {
    // An opaque existing catalog requires the client's complete OLD witness.
    // Next references cannot be substituted for that capture.
    if (row.content.t === 'encrypted') {
      if (!input.referenceCensus) return { status: 'references-invalid' };
    } else {
      const record = readRemoteHostCatalogRecordV1(row.content.v);
      if (record.status !== 'ready') return { status: 'invalid-stored-content' };
      resourceRefs = [...new Set(listSavedSecretReferenceCatalogRefsV1({ profileRecords: [], remoteHostRecords: record.hosts })
        .map(reference => reference.secretId))];
    }
  }
  if (input.referenceCensus && (input.referenceCensus.accountMode !== accountMode
    || input.referenceCensus.remoteHosts?.revision !== input.mutation.expectedRevision)) return { status: 'references-conflict' };
  const [first, ...additional] = input.resources;
  if (!first) return { status: 'references-invalid' };
  const parsed = SharedSavedSecretPromoteInputV1Schema.safeParse({ ...first, additionalSavedSecretResources: additional,
    nextSettings: null, profileMutations: [], remoteHostMutation: input.mutation,
    referenceCensus: input.referenceCensus ?? { scope: 'catalogs', accountMode, catalogs: {},
      remoteHosts: { revision: input.mutation.expectedRevision, resourceRefs } } });
  if (!parsed.success) return { status: 'references-invalid' };
  const keyEnvelopes = decodeSavedSecretResourceEnvelopes(parsed.data.keyEnvelopes);
  const resources = (parsed.data.additionalSavedSecretResources ?? []).map(resource => {
    const decoded = decodeSavedSecretResourceEnvelopes(resource.keyEnvelopes);
    return decoded ? { ...resource, keyEnvelopes: decoded } : null;
  });
  if (!keyEnvelopes || resources.some(resource => resource === null)) return { status: 'references-invalid' };
  const result = await promoteSavedSecretResourceInTx(tx, { ...parsed.data, accountId: input.accountId,
    authentication: input.authentication, keyEnvelopes,
    additionalSavedSecretResources: resources.filter((resource): resource is NonNullable<typeof resource> => resource !== null) });
  if (!result.ok) return resourcePacketFailureInTx(tx, input.accountId, input.mutation, result.error);
  if (result.value.remoteHostRevision === undefined) throw new Error('Remote host promotion omitted its committed revision');
  const revision = result.value.remoteHostRevision;
  let cursor: number | undefined;
  afterAccountChangePublication(tx, async publishedTx => {
    const account = await publishedTx.account.findUniqueOrThrow({ where: { id: input.accountId }, select: { seq: true } });
    cursor = account.seq;
  });
  return transactionResult(() => {
    if (cursor === undefined) throw new Error('Remote host promotion cursor is unavailable before terminal publication');
    return { status: 'updated' as const, revision, cursor };
  });
}

const remoteHostsEntityTagOnSend = createAccountScopedHttpEntityTagOnSend('remote-hosts:v1');

/** Catalog packets use authenticated identity, not public KV or caller-supplied Accounts. */
export function registerRemoteHostCatalogRoutes(app: Fastify): void {
  const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') };
  app.get(REMOTE_HOST_ROWS_ROUTE_V1, { preHandler: app.authenticate, onSend: remoteHostsEntityTagOnSend, config,
    schema: { response: { 200: asServerProtocolZod(RemoteHostCatalogRowReadResponseV1Schema), 304: z.undefined() } },
  }, async (request, reply) => reply.send(await inReadSnapshot(tx => readRemoteHostCatalogRowInTx(tx, { accountId: request.userId }), { singleStatementRead: true })));
  app.post(REMOTE_HOST_ROWS_ROUTE_V1, { preHandler: [app.authenticate, async (request, reply) => {
    if (request.body.savedSecretResources?.length) return requirePresentUser(request, reply);
  }], config,
    schema: { body: z.strictObject({ mutation: asServerProtocolZod(RemoteHostCatalogRowMutationV1Schema),
      savedSecretResources: z.optional(z.array(SharedSavedSecretCreateInputV1Schema)),
      referenceCensus: z.optional(SavedSecretCatalogReferenceCensusV1Schema) }),
      response: { 200: asServerProtocolZod(RemoteHostCatalogRowMutationResponseV1Schema),
        403: AccountRouteAuthenticationForbiddenResponseSchema } },
  }, async (request, reply) => {
    const authentication = readTeamOperationAuthenticationFromRequest(request);
    try {
      return reply.send(await inTx(async tx => request.body.savedSecretResources?.length
        ? await promoteRemoteHostPacketInTx(tx, { accountId: request.userId, authentication,
          mutation: request.body.mutation, resources: request.body.savedSecretResources, referenceCensus: request.body.referenceCensus })
        : await mutateRemoteHostCatalogRowInTx(tx, { accountId: request.userId, authentication, ...request.body.mutation }), {
          // Reference-free catalogs are admitted behind their existing Account
          // fence; promotion and shared resource captures retain SSI.
          ...((request.body.savedSecretResources?.length ?? 0) > 0 || request.body.mutation.referencedSavedSecretRevisions.length > 0
            ? { isolationLevel: "Serializable" as const } : {}),
        }));
    } catch (error) {
      const conflict = await readUserKvMutationConflict(error);
      if (conflict) return reply.send(conflict.key === REMOTE_HOST_ACCOUNT_KV_KEY_V1
        ? { status: 'conflict', revision: conflict.version } : { status: 'references-conflict' });
      if (error instanceof AccountSettingsPublicationConflict) return reply.send(error.result.status === 'version_mismatch'
        ? { status: 'settings-conflict', revision: error.result.currentVersion } : { status: 'invalid-stored-content' });
      // The canonical batch abort must leave the transaction before mapping its result.
      if (!(error instanceof SavedSecretResourceTransactionAbort)) throw error;
      return reply.send(await inTx(tx => resourcePacketFailureInTx(tx, request.userId, request.body.mutation, error.error)));
    }
  });
}
