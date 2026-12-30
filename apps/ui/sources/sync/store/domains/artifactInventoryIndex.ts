import { deriveApprovalArtifactQueryHintsV1, isApprovalArtifactSubjectIndexedKindV1,
  readApprovalArtifactSubjectIndexedKindV1, type ApprovalArtifactStateV1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { ACCOUNT_NOTICE_ARTIFACT_KIND_V1, USAGE_NOTICE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/activity/usageNoticeArtifactV1';
import { deploymentNoticeEnvironmentIndexedKindV1, readDeploymentNoticeIndexedKindV1 } from '@happier-dev/protocol/activity/accountNoticeArtifactKindsV1';
import type { DecryptedArtifact } from '../../domains/artifacts/artifactTypes';
import { doesArtifactInventorySelectionMatchHeader, INBOX_APPROVAL_STATES, isApprovalSessionInventorySelection,
  isApprovalStateInventorySelection, readArtifactBrowserMembership,
  type ArtifactInventorySelection } from '../../domains/artifacts/artifactInventory';

/** Header-query membership, not body admission or authority. Only Artifact ingress writes it. */
export type ArtifactInventoryIndex = ReadonlyMap<string, ReadonlySet<string>>;

const key = (dimension: 'kind' | 'state' | 'session' | 'subject', value: string) => `${dimension}\0${value}`;
const browserKey = 'browser';
const EMPTY_MEMBERSHIPS: readonly string[] = Object.freeze([]);

function sameMemberships(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function memberships(artifact: DecryptedArtifact | undefined): readonly string[] {
  if (!artifact) return EMPTY_MEMBERSHIPS;
  const header = artifact.rawHeader ?? artifact.header;
  const keys: string[] = [];
  if (header) {
    if (typeof header.kind === 'string') keys.push(key('kind', header.kind));
    const noticeSubject = readDeploymentNoticeIndexedKindV1(header);
    // An indexed read can establish absence only for rows whose writer published the index.
    if (noticeSubject !== null && artifact.kindHint === noticeSubject) {
      keys.push(key('kind', noticeSubject));
      const environmentSubject = deploymentNoticeEnvironmentIndexedKindV1(noticeSubject);
      if (environmentSubject !== null && environmentSubject !== noticeSubject) keys.push(key('kind', environmentSubject));
    }
    const hints = deriveApprovalArtifactQueryHintsV1(header);
    if (hints.approvalState !== null) keys.push(key('state', hints.approvalState));
    if (hints.approvalSessionId !== null) keys.push(key('session', hints.approvalSessionId));
    if (hints.approvalState !== null && !artifact.draft) {
      const subjectKind = readApprovalArtifactSubjectIndexedKindV1(header);
      if (subjectKind !== null) keys.push(key('subject', subjectKind));
    }
  }
  if (readArtifactBrowserMembership(artifact) === true) keys.push(browserKey);
  return keys;
}

/** Filed approval headers for one subject, newest update first; never opens bodies. */
export function selectApprovalSubjectRows(state: Readonly<{
  artifacts: Readonly<Record<string, DecryptedArtifact>>;
  artifactInventoryIndex: ArtifactInventoryIndex;
}>, indexedKind: string, statuses: readonly ApprovalArtifactStateV1[]): readonly DecryptedArtifact[] {
  return Object.values(selectArtifactInventoryRows(state, { kinds: [indexedKind], approvalStates: statuses }))
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

/** The named review link needs only the newest filed open ID. */
export function selectNewestOpenApprovalSubjectId(state: Parameters<typeof selectApprovalSubjectRows>[0], indexedKind: string): string | null {
  const membership = isApprovalArtifactSubjectIndexedKindV1(indexedKind)
    ? key('subject', indexedKind)
    : key('state', 'open');
  const bucket = state.artifactInventoryIndex.get(membership);
  if (!bucket || bucket.size === 0) return null;
  const selection: ArtifactInventorySelection = { kinds: [indexedKind], approvalStates: ['open'] };
  let newest: DecryptedArtifact | undefined;
  for (const id of bucket) {
    const row = state.artifacts[id];
    if (!row) continue;
    if (!doesArtifactInventorySelectionMatchHeader(selection, row.rawHeader ?? row.header ?? {})) continue;
    if (
      !newest
      || row.createdAt > newest.createdAt
      || (row.createdAt === newest.createdAt && row.updatedAt > newest.updatedAt)
    ) {
      newest = row;
    }
  }
  return newest?.id ?? null;
}

/** Patch only changed identities, preserving every unaffected query bucket. */
export function projectArtifactInventoryIndex(index: ArtifactInventoryIndex,
  before: Readonly<Record<string, DecryptedArtifact>>, after: Readonly<Record<string, DecryptedArtifact>>,
  changedIds: Iterable<string>): ArtifactInventoryIndex {
  let next = index;
  for (const id of changedIds) {
    const previous = memberships(before[id]);
    const current = memberships(after[id]);
    if (sameMemberships(previous, current)) continue;
    for (const membership of new Set([...previous, ...current])) {
      const present = current.includes(membership);
      const bucket = next.get(membership);
      if ((bucket?.has(id) ?? false) === present) continue;
      if (next === index) next = new Map(index);
      const ids = !bucket || bucket === index.get(membership) ? new Set(bucket) : bucket as Set<string>;
      if (present) ids.add(id); else ids.delete(id);
      if (ids.size === 0) (next as Map<string, ReadonlySet<string>>).delete(membership);
      else (next as Map<string, ReadonlySet<string>>).set(membership, ids);
    }
  }
  return next;
}

const EMPTY_IDS: readonly string[] = Object.freeze([]);

function selectionMembershipKeys(selection: ArtifactInventorySelection): readonly string[] {
  return selection === 'browserListed' ? [browserKey]
    : selection === 'inboxOpen' ? [...INBOX_APPROVAL_STATES.map(state => key('state', state)), key('kind', ACCOUNT_NOTICE_ARTIFACT_KIND_V1), key('kind', USAGE_NOTICE_ARTIFACT_KIND_V1)]
    : isApprovalSessionInventorySelection(selection) ? selection.approvalSessionIds.map(id => key('session', id))
    : isApprovalStateInventorySelection(selection) ? selection.kinds.every(isApprovalArtifactSubjectIndexedKindV1)
      ? selection.kinds.map(kind => key('subject', kind)) : selection.approvalStates.map(state => key('state', state))
    : selection.map(kind => key('kind', kind));
}

/** Candidate artifact IDs for one indexed selection, without reading `state.artifacts`. */
export function selectArtifactInventoryIds(
  index: ArtifactInventoryIndex,
  selection: ArtifactInventorySelection,
): readonly string[] {
  const keys = selectionMembershipKeys(selection);
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const membership of keys) {
    for (const id of index.get(membership) ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
  }
  return ids.length === 0 ? EMPTY_IDS : ids;
}

/** A selected census reconciles only that query's admitted members, never Account history. */
export function selectArtifactInventoryRows(state: Readonly<{
  artifacts: Readonly<Record<string, DecryptedArtifact>>;
  artifactInventoryIndex: ArtifactInventoryIndex;
}>, selection?: ArtifactInventorySelection): Readonly<Record<string, DecryptedArtifact>> {
  if (selection === undefined) return state.artifacts;
  const keys = selectionMembershipKeys(selection);
  const selected: Record<string, DecryptedArtifact> = {};
  for (const membership of keys) for (const id of state.artifactInventoryIndex.get(membership) ?? []) {
    if (Object.hasOwn(selected, id)) continue;
    const artifact = state.artifacts[id];
    if (!artifact) continue;
    if (selection === 'browserListed'
      || doesArtifactInventorySelectionMatchHeader(selection, artifact.rawHeader ?? artifact.header ?? {})) selected[id] = artifact;
  }
  return selected;
}
