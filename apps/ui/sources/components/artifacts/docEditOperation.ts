import * as React from 'react';

import type { ArtifactActionsClient } from './artifactActionsClient';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ArtifactRevisionV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';

/** What a held operation is: a person's decision on a proposal, or Undo of an accepted one. */
export type DocEditOperationKind = 'accept' | 'decline' | 'undo';

/** `approvalId` is null while the Action is in flight and set once it is waiting on an approval. */
export type HeldDocEditOperation = Readonly<{ kind: DocEditOperationKind; approvalId: string | null }>;

type DocEditOperation = HeldDocEditOperation | Readonly<{
  kind: 'undo'; approvalId: null; restoredRevision: ArtifactRevisionV1;
}>;

const held = new Map<string, DocEditOperation>();
const keyListeners = new Map<string, Set<() => void>>();
const NOOP_UNSUBSCRIBE = () => {};

function notifyKey(key: string): void {
  const listeners = keyListeners.get(key);
  if (!listeners) return;
  for (const listener of [...listeners]) listener();
}

export function subscribeDocEditOperation(key: string, listener: () => void): () => void {
  let listeners = keyListeners.get(key);
  if (!listeners) {
    listeners = new Set();
    keyListeners.set(key, listeners);
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) keyListeners.delete(key);
  };
}

/** One proposal, one Home Account: a card, its compact notice and a remounted card share this key. */
export const docEditOperationKey = (scope: ServerAccountScope, proposalMessageId: string) =>
  `${scope.serverId}:${scope.accountId}:${proposalMessageId}`;

/**
 * The one admission for a proposal's Accept, Decline and Undo. Custody is held (process-local, like the
 * approval continuation it feeds) from the press until the Action settles, so a second entry point, a Back
 * to the same card or a remounted card cannot create a second request for the same intent.
 */
export function admitDocEditOperation(key: string, kind: DocEditOperationKind): boolean {
  if (held.has(key)) return false;
  held.set(key, { kind, approvalId: null });
  notifyKey(key);
  return true;
}

export function readDocEditOperation(key: string): DocEditOperation | null {
  return held.get(key) ?? null;
}

/** The Action is waiting on this approval; the mounted card observes it through the approval continuation. */
export function holdDocEditApproval(key: string, approvalId: string): void {
  const current = held.get(key);
  if (!current) return;
  held.set(key, { ...current, approvalId });
  notifyKey(key);
}

export function releaseDocEditOperation(key: string): void {
  if (held.delete(key)) notifyKey(key);
}

/** Keep the acknowledged Undo result for the card, its notice and a reopened thread alike. */
export function settleDocEditUndo(key: string, restoredRevision: ArtifactRevisionV1): void {
  held.set(key, { kind: 'undo', approvalId: null, restoredRevision });
  notifyKey(key);
}

export function useDocEditOperation(key: string | null): DocEditOperation | null {
  const subscribe = React.useCallback(
    (listener: () => void) => (key === null ? NOOP_UNSUBSCRIBE : subscribeDocEditOperation(key, listener)),
    [key],
  );
  const getSnapshot = React.useCallback(
    () => (key === null ? null : held.get(key) ?? null),
    [key],
  );
  return React.useSyncExternalStore(subscribe, getSnapshot);
}

export function resetDocEditOperationsForTests(): void {
  held.clear();
  for (const key of [...keyListeners.keys()]) notifyKey(key);
}

/** A restore immediately after acceptance is durable evidence that this edit was undone.
 * Later restores of the same source version do not identify this proposal's Undo. */
function restoredDocEditVersion(base: number, accepted: number | null,
  bodyVersion: number | undefined, restoredFromBodyVersion: number | undefined): number | null {
  return accepted !== null && bodyVersion === accepted + 1 && restoredFromBodyVersion === base
    ? bodyVersion : null;
}

export function useDocEditRestoredVersion(client: ArtifactActionsClient, artifactId: string,
  baseBodyVersion: number, acceptedBodyVersion: number | null,
  currentArtifact: Readonly<{ revision: ArtifactRevisionV1; provenance?: ArtifactRevisionProvenanceV1 }> | null): number | null {
  const [checked, setChecked] = React.useState<Readonly<{
    client: ArtifactActionsClient; artifactId: string; baseBodyVersion: number;
    acceptedBodyVersion: number; bodyVersion: number | null;
  }> | null>(null);
  const settled = checked?.client === client && checked.artifactId === artifactId
    && checked.baseBodyVersion === baseBodyVersion && checked.acceptedBodyVersion === acceptedBodyVersion;
  const known = settled ? checked.bodyVersion : null;
  // History archives superseded bodies only. Until another edit, the restore fact belongs to the head.
  const restoredHead = restoredDocEditVersion(baseBodyVersion, acceptedBodyVersion,
    currentArtifact?.revision.bodyVersion, currentArtifact?.provenance?.restoredFromBodyVersion);
  const admittedBodyVersion = currentArtifact?.revision.bodyVersion;
  React.useEffect(() => {
    if (settled || acceptedBodyVersion === null || admittedBodyVersion === undefined) return;
    if (restoredHead !== null) {
      setChecked({ client, artifactId, baseBodyVersion, acceptedBodyVersion, bodyVersion: restoredHead });
      return;
    }
    // Undo can only be body accepted+1. While that body is still the head, its admitted
    // provenance already answers the question; history contains only superseded bodies.
    if (admittedBodyVersion <= acceptedBodyVersion + 1) return;
    let live = true;
    void client.listRevisions(artifactId).then(outcome => {
      if (!live || !outcome.ok) return;
      const revisions: readonly Readonly<{ bodyVersion: number; provenance?: ArtifactRevisionProvenanceV1 }>[] = outcome.value.revisions;
      const revision = revisions.find(row => restoredDocEditVersion(baseBodyVersion,
        acceptedBodyVersion, row.bodyVersion, row.provenance?.restoredFromBodyVersion) !== null);
      // Once accepted+1 is superseded in history, its provenance is immutable across later edits.
      setChecked({ client, artifactId, baseBodyVersion, acceptedBodyVersion, bodyVersion: revision?.bodyVersion ?? null });
    });
    return () => { live = false; };
  }, [acceptedBodyVersion, admittedBodyVersion, artifactId, baseBodyVersion, client, restoredHead, settled]);
  return restoredHead ?? known;
}
