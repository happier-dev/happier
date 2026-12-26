import type { TargetActionApprovalRequestV1 } from '@happier-dev/protocol';
import { approvalArtifactBodyMatchesHeaderV1, buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createApprovalRequestArtifact } from '@happier-dev/protocol/approvals/approvalRequestTransition';
import { admitTargetActionApprovalTransition, settleTargetActionApprovalReplayInputs, type TargetActionApprovalTransitionOptions } from '@happier-dev/protocol/approvals/targetActionApprovalRequestTransition';
import type { createAccountArtifactStore } from '@/api/artifacts/accountArtifactStore';

type ArtifactStore = Pick<ReturnType<typeof createAccountArtifactStore>, 'read' | 'readMany' | 'readForUpdate' | 'create' | 'list'>;
type ArtifactUpdateBasis = NonNullable<Awaited<ReturnType<ArtifactStore['readForUpdate']>>>;

function readTargetActionApprovalArtifact(header: Readonly<Record<string, unknown>>, body: unknown): TargetActionApprovalRequestV1 | null {
  if (typeof body !== 'string') return null;
  const parsed = approvalArtifactBodyMatchesHeaderV1(header, body);
  return parsed?.family === 'target_action' ? parsed.request : null;
}

type TargetActionApprovalCreated = Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>;
type TargetActionApprovalWritten = Readonly<{ ok: true } | { ok: false; errorCode: string; error: string }>;

type TargetActionApprovalLifecycle = Readonly<{
  targetActionApprovalsCreate(input: Readonly<{ request: TargetActionApprovalRequestV1;
    onReady?: (created: TargetActionApprovalCreated) => void }>): Promise<TargetActionApprovalCreated>;
  targetActionApprovalsGet(input: Readonly<{ artifactId: string }>): Promise<TargetActionApprovalRequestV1 | null>;
  targetActionApprovalsUpdate(input: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1;
    transition?: TargetActionApprovalTransitionOptions }>, admittedBasis?: ArtifactUpdateBasis): Promise<TargetActionApprovalWritten>;
  createTargetActionExecutionUpdater(artifactId: string): (request: TargetActionApprovalRequestV1) => Promise<TargetActionApprovalWritten>;
}>;

/** Target approvals share one creation, read, transition and settlement owner. */
export function createTargetActionApprovalLifecycle(input: Readonly<{
  accountArtifactStore: ArtifactStore;
  getAccountId(): string | null;
  newId(): string;
  prepareRequesterRecipient(artifactId: string, subject: TargetActionApprovalRequestV1['requesterConfirmation']): Promise<void>;
}>): TargetActionApprovalLifecycle {
  const { accountArtifactStore } = input;
  const writeTransition = async (artifactId: string, request: TargetActionApprovalRequestV1, previous?: ArtifactUpdateBasis,
    options?: TargetActionApprovalTransitionOptions) => {
    const current = previous ?? await accountArtifactStore.readForUpdate(artifactId);
    if (!current) return { ok: false as const, errorCode: 'not_found', error: 'artifact_not_found' };
    const existing = readTargetActionApprovalArtifact(current.artifact.header, current.artifact.body);
    if (!existing) return { ok: false as const, errorCode: 'subject_mismatch', error: 'target_action_approval_subject_mismatch' };
    const transition = admitTargetActionApprovalTransition(existing, request, options);
    if (!transition.ok) return transition;
    if (transition.unchanged) return { ok: true as const, next: null };
    const receipt = settleTargetActionApprovalReplayInputs(request);
    return await current.update({ header: buildTargetActionApprovalArtifactHeaderV1(receipt), body: JSON.stringify(receipt) });
  };
  const isDefiniteVersionConflict = (updated: Awaited<ReturnType<typeof writeTransition>>) =>
    !updated.ok && updated.errorCode === 'version_mismatch' && 'writeCommitted' in updated && updated.writeCommitted === false;
  const targetActionApprovalsUpdate = async ({ artifactId, request, transition }: Readonly<{
    artifactId: string; request: TargetActionApprovalRequestV1; transition?: TargetActionApprovalTransitionOptions;
  }>,
    admittedBasis?: ArtifactUpdateBasis) => {
    let updated = await writeTransition(artifactId, request, admittedBasis, transition);
    if (admittedBasis && isDefiniteVersionConflict(updated)) updated = await writeTransition(artifactId, request, undefined, transition);
    return updated.ok ? { ok: true as const } : updated;
  };

  const createTargetActionExecutionUpdater = (artifactId: string) => {
    let claim: ArtifactUpdateBasis | undefined;
    return async (request: TargetActionApprovalRequestV1) => {
      const previous = claim;
      claim = undefined;
      const updated = await writeTransition(artifactId, request, previous);
      if (updated.ok) {
        // Only the acknowledged execution claim survives into the same invocation's receipt write.
        if (request.status === 'executing') claim = updated.next ?? undefined;
        return { ok: true as const };
      }
      if (previous && isDefiniteVersionConflict(updated)) {
        // Another writer advanced the Artifact. Re-admit the transition against the new revision.
        return await targetActionApprovalsUpdate({ artifactId, request });
      }
      return updated;
    };
  };
  return {
    targetActionApprovalsCreate: async ({ request, onReady }: Readonly<{ request: TargetActionApprovalRequestV1;
      onReady?: (created: Readonly<{ artifactId: string; request: TargetActionApprovalRequestV1 }>) => void }>) => {
      let ready = false;
      const { readMany } = accountArtifactStore;
      const res = await createApprovalRequestArtifact({ request, accountId: input.getAccountId(), newId: input.newId,
        read: artifactId => accountArtifactStore.read(artifactId, { ownerOnly: true, prepareRecipients: false }),
        ...(readMany ? { readMany: (ids: readonly string[]) => readMany(ids, { ownerOnly: true }) } : {}),
        create: async (artifactId, header, body, idScope) => {
          onReady?.({ artifactId, request });
          ready = true;
          const created = await accountArtifactStore.create({ artifactId, header, body, idScope, includeAcknowledgedContent: true });
          return created.acknowledged;
        } });
      if (!ready) onReady?.(res);
      await input.prepareRequesterRecipient(res.artifactId, request.requesterConfirmation);
      return res;
    },
    targetActionApprovalsGet: async ({ artifactId }: Readonly<{ artifactId: string }>) => {
      const artifact = await accountArtifactStore.read(artifactId, { prepareRecipients: false });
      return artifact ? readTargetActionApprovalArtifact(artifact.header, artifact.body) : null;
    },
    targetActionApprovalsUpdate,
    createTargetActionExecutionUpdater,
  };
}
