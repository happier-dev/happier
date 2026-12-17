import axios from 'axios';
import { computeTeamCredentialSourceMemberKeyV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { createServerHttpRequestBodyItemBudgetV1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import type { TeamCredentialDirectMaterialPreparationResponseV1, TeamCredentialDirectMaterialUpsertRequestV1, TeamCredentialSourceBindingV1, TeamCredentialSourceMemberV1 } from '@happier-dev/protocol/teams';
import type { TeamCredentialDirectMaterialUpsertResponseV1 } from '@happier-dev/protocol/teams/credentials/directMaterialV1';
import { ProviderErrorV1Schema } from '@happier-dev/protocol/providers/errors';
import { TeamCredentialResourceErrorV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import type { TeamCredentialDirectMaterialReconcileOutputV1 } from '@happier-dev/protocol/teams';

import { logger } from '@/utils/logger';
import type { TeamCredentialSourceSnapshot } from '@/providers/broker/teamCredentialSourceSnapshot';
import { prepareTeamCredentialDirectMaterial } from './teamCredentialDirectMaterialProducer';
import { TeamCredentialDirectMaterialHttpContractError } from './teamCredentialDirectMaterialContractError';
import { QualifiedConnectedAccountMaterialError } from '../qualifiedConnectedAccountMaterialError';

type PreparationInput = Readonly<{
  teamId: string;
  resourceId: string;
  sourceMemberKey: string;
  cursor?: string;
  signal?: AbortSignal;
}>;

type ReconcileFailure = TeamCredentialDirectMaterialReconcileOutputV1['failures'][number]['reason'];

export type TeamCredentialDirectMaterialReconcileResult =
  | Readonly<{ ok: true; prepared: number }>
  | Readonly<{
      ok: false;
      reason: ReconcileFailure;
      prepared: number;
    }>;

const NON_AUTHORITATIVE_MATERIAL_ERROR_CODES = new Set<string>([
  'connected_account_runtime_not_current',
  'account_encryption_mode_unavailable',
  'credential_snapshot_revision_mismatch',
  'credential_content_unavailable',
  'configuration_content_unavailable',
]);

/**
 * Machine-local inability to read a connected-account source (missing/reloading
 * plugin on a secondary custodian daemon, unknown local encryption mode, local
 * decryption failure, concurrent read race, or transient transport/5xx error)
 * does not prove the shared credential was revoked and must not withdraw an
 * existing Home publication.
 */
function shouldWithdrawOnSourceResolutionError(error: unknown): boolean {
  if (error instanceof QualifiedConnectedAccountMaterialError) {
    return !NON_AUTHORITATIVE_MATERIAL_ERROR_CODES.has(error.code);
  }
  if (axios.isAxiosError(error)) {
    const status = error.response?.status;
    if (status === undefined || status === 408 || status === 429 || status >= 500) {
      return false;
    }
  }
  return true;
}

/**
 * Reconstructs the derived recipient projection from the Home's current
 * census. The Home owns audience/key/resource admission; the source adapter
 * owns plaintext and sourceVersion. This orchestration owns neither decision.
 */
export async function reconcileTeamCredentialDirectMaterial(input: Readonly<{
  teamId: string;
  resourceId: string;
  sourceMemberKey: string;
  fetchPreparation(input: PreparationInput): Promise<TeamCredentialDirectMaterialPreparationResponseV1>;
  resolveSourceSnapshot(input: Readonly<{
    source: TeamCredentialSourceBindingV1;
    sourceMember: TeamCredentialSourceMemberV1;
    sourceCredentialIncarnation: string | null;
    signal?: AbortSignal;
  }>): Promise<TeamCredentialSourceSnapshot | null>;
  upsert(input: TeamCredentialDirectMaterialUpsertRequestV1): Promise<TeamCredentialDirectMaterialUpsertResponseV1>;
  withdrawPublication(input: Readonly<{
    sourceMemberKey: string;
    expectedResourceRevision: number;
    expectedPublishedSourceVersion: string;
  }>): Promise<Readonly<{ ok: boolean }>>;
  signal?: AbortSignal;
}>): Promise<TeamCredentialDirectMaterialReconcileResult> {
  let cursor: string | undefined;
  let prepared = 0;
  do {
    try {
      input.signal?.throwIfAborted();
      const readPage = () => input.fetchPreparation({
        teamId: input.teamId,
        resourceId: input.resourceId,
        sourceMemberKey: input.sourceMemberKey,
        cursor,
        ...(input.signal ? { signal: input.signal } : {}),
      });
      const page = await readPage();
      if (
        page.teamId !== input.teamId
        || page.resourceId !== input.resourceId
        || computeTeamCredentialSourceMemberKeyV1(page.sourceMember) !== input.sourceMemberKey
      ) {
        return { ok: false, reason: 'source_changed', prepared };
      }
      let publishedSourceVersion = page.publishedSourceVersion;
      const withdrawPublication = async () => {
        if (publishedSourceVersion === null || input.signal?.aborted) return;
        try {
          const withdrawn = await input.withdrawPublication({
            sourceMemberKey: input.sourceMemberKey,
            expectedResourceRevision: page.resourceRevision,
            expectedPublishedSourceVersion: publishedSourceVersion,
          });
          if (withdrawn.ok) return;
        } catch {
          // A withdrawal failure cannot replace the original refusal.
        }
        logger.debug('[DAEMON RUN] Team credential direct-material withdrawal failed');
      };
      let sourceSnapshot: TeamCredentialSourceSnapshot | null;
      try {
        sourceSnapshot = await input.resolveSourceSnapshot({
          source: page.source,
          sourceMember: page.sourceMember,
          sourceCredentialIncarnation: page.sourceCredentialIncarnation,
          ...(input.signal ? { signal: input.signal } : {}),
        });
      } catch (error) {
        if (input.signal?.aborted) return { ok: false, reason: 'cancelled', prepared };
        if (shouldWithdrawOnSourceResolutionError(error)) {
          await withdrawPublication();
        }
        const providerError = ProviderErrorV1Schema.safeParse(error);
        const reason = error instanceof QualifiedConnectedAccountMaterialError && error.code === 'access_only_expiry_unavailable'
          ? error.code
          : providerError.success ? providerError.data.code : 'source_unavailable';
        return { ok: false, reason, prepared };
      }
      if (!sourceSnapshot) {
        await withdrawPublication();
        return { ok: false, reason: 'source_unavailable', prepared };
      }
      if (computeTeamCredentialSourceMemberKeyV1(sourceSnapshot.currentness.sourceMember) !== input.sourceMemberKey) {
        return { ok: false, reason: 'source_changed', prepared };
      }
      if (!await sourceSnapshot.currentness.isCurrent()) {
        await withdrawPublication();
        return { ok: false, reason: 'source_changed', prepared };
      }
      const fail = async (reason: ReconcileFailure): Promise<TeamCredentialDirectMaterialReconcileResult> => {
        if (reason !== 'cancelled' && (
          publishedSourceVersion !== sourceSnapshot.currentness.sourceVersion
          || !await sourceSnapshot.currentness.isCurrent()
        )) await withdrawPublication();
        return { ok: false, reason, prepared };
      };
      let items: TeamCredentialDirectMaterialUpsertRequestV1['items'] = [];
      let budget = createServerHttpRequestBodyItemBudgetV1({ items });
      const preparedRecipients = new Map(page.recipients.map(recipient => [recipient.recipientAccountId, recipient]));
      const flush = async (): Promise<ReconcileFailure | null> => {
        if (!items.length) return null;
        let response: TeamCredentialDirectMaterialUpsertResponseV1;
        try {
          // Confirm the local capture, then read current Home recipient
          // bindings before any sealed bytes leave this Machine. Home owns
          // the final recipient/resource/source CAS for the whole write.
          if (!await sourceSnapshot.currentness.isCurrent()) return 'source_changed';
          const current = await readPage();
          if (current.teamId !== page.teamId || current.resourceId !== page.resourceId
            || current.homeServerIdentityId !== page.homeServerIdentityId || current.resourceRevision !== page.resourceRevision
            || computeTeamCredentialSourceMemberKeyV1(current.sourceMember) !== input.sourceMemberKey
            || current.sourceCredentialIncarnation !== page.sourceCredentialIncarnation
            || current.publishedSourceVersion !== publishedSourceVersion) return 'source_changed';
          const currentRecipients = new Map(current.recipients.map(recipient => [recipient.recipientAccountId, recipient]));
          for (const item of items) {
            const recipient = currentRecipients.get(item.recipientAccountId);
            if (!recipient || recipient.recipientMode !== item.recipientMode
              || recipient.recipientContentPublicKeyFingerprint !== item.recipientContentPublicKeyFingerprint
              || recipient.recipientContentPublicKey !== preparedRecipients.get(item.recipientAccountId)?.recipientContentPublicKey
              || recipient.expectedStoredSourceVersion !== item.expectedStoredSourceVersion) return 'source_changed';
          }
          input.signal?.throwIfAborted();
          response = await input.upsert({ items });
        } catch (error) {
          if (!input.signal?.aborted && error instanceof TeamCredentialDirectMaterialHttpContractError) throw error;
          if (input.signal?.aborted) return 'cancelled';
          const refusal = TeamCredentialResourceErrorV1Schema.safeParse(error);
          return refusal.success ? refusal.data.error : 'source_unavailable';
        }
        if (response.results.length !== items.length) throw new TeamCredentialDirectMaterialHttpContractError();
        let reason: ReconcileFailure | null = null;
        for (const [index, result] of response.results.entries()) {
          const item = items[index]!;
          if (result.recipientAccountId !== item.recipientAccountId || result.sourceMemberKey !== item.sourceMemberKey) {
            throw new TeamCredentialDirectMaterialHttpContractError();
          }
          if (result.status === 'stored') {
            if (result.sourceVersion !== item.sourceVersion) throw new TeamCredentialDirectMaterialHttpContractError();
            publishedSourceVersion = result.sourceVersion;
            prepared++;
          } else {
            reason ??= result.reason;
          }
        }
        items = [];
        budget = createServerHttpRequestBodyItemBudgetV1({ items });
        return reason;
      };
      // A missing/stale census, not a whole-audience repair (child 06
      // L10D-R13): a tuple the Home reports current for the version this
      // snapshot would produce is already delivered, and re-sealing it would
      // only publish a Team change that restarts this reconciliation.
      const recipientsToPrepare = page.recipients.filter((recipient) => !(
        recipient.storedTupleCurrent && page.publishedSourceVersion === sourceSnapshot.currentness.sourceVersion
      ));
      const preparedResults = await Promise.all(recipientsToPrepare.map((recipient) => (
        prepareTeamCredentialDirectMaterial({
          sourceSnapshot,
          expected: {
            sourceMember: page.sourceMember,
            publishedSourceVersion,
            expectedResourceRevision: page.resourceRevision,
            expectedStoredSourceVersion: recipient.expectedStoredSourceVersion,
            recipientMode: recipient.recipientMode,
            recipientContentPublicKeyFingerprint: recipient.recipientContentPublicKeyFingerprint,
            ...(recipient.signedXWingRecipient ? { signedXWingRecipient: recipient.signedXWingRecipient } : {}),
            ...(recipient.recipientEd25519Pk ? { recipientEd25519Pk: recipient.recipientEd25519Pk } : {}),
            ...(recipient.recipientContentPublicKey
              ? { recipientContentPublicKey: Buffer.from(recipient.recipientContentPublicKey, 'base64') }
              : {}),
          },
          homeServerIdentityId: page.homeServerIdentityId,
          teamId: page.teamId,
          resourceId: page.resourceId,
          recipientAccountId: recipient.recipientAccountId,
          ...(input.signal ? { signal: input.signal } : {}),
        })
      )));
      for (const result of preparedResults) {
        if (!result.ok) return await fail(result.reason);
        // The preparation page already owns the item-count limit. Respect
        // the HTTP body limit as well when credentials are large.
        let item = result.item.expectedPublishedSourceVersion === publishedSourceVersion
          ? result.item
          : { ...result.item, expectedPublishedSourceVersion: publishedSourceVersion };
        if (!budget.tryAdmit(item)) {
          const reason = await flush();
          if (reason) return await fail(reason);
          item = { ...item, expectedPublishedSourceVersion: publishedSourceVersion };
          if (!budget.tryAdmit(item)) return await fail('upload_failed');
        }
        items.push(item);
      }
      const reason = await flush();
      if (reason) return await fail(reason);
      cursor = page.nextCursor ?? undefined;
    } catch (error) {
      if (!input.signal?.aborted && error instanceof TeamCredentialDirectMaterialHttpContractError) throw error;
      return input.signal?.aborted
        ? { ok: false, reason: 'cancelled', prepared }
        : { ok: false, reason: 'source_unavailable', prepared };
    }
  } while (cursor);
  return { ok: true, prepared };
}
