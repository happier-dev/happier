import { DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { canWriteArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { retireNativeAccountCovers } from '../../runtime/files/nativeCacheFileSink';
import { THEME_ARTIFACT_KIND } from '@happier-dev/protocol/account/settings/themeProfileArtifact';
import { WORK_BOARD_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { settleMountedWidgetAreaLayoutDeletion } from '../../domains/widgets/widgetAreaLayoutSelection';
import { projectArtifactOwnerFacts, readArtifactOwnerKey } from '../../domains/artifacts/artifactOwnerAccess';
import type { DecryptedArtifact } from '../../domains/artifacts/artifactTypes';
import type { ArtifactInventoryPublication, ArtifactInventorySelection } from '../../domains/artifacts/artifactInventory';
import { doesArtifactInventoryViewMatchRow, isArtifactRowClassified, readArtifactBrowserMembership, isApprovalSessionInventorySelection, isApprovalStateInventorySelection } from '../../domains/artifacts/artifactInventory';
import { patchInboxArtifactOrder, readInboxArtifactEntry, type InboxArtifactEntry, type InboxArtifactOrderChange } from '../../domains/artifacts/inboxArtifacts';
import type { ListedOpenApproval, OpenApprovalInboxEntry } from '../../domains/artifacts/approvalArtifactAdmission';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactKindV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { StoreGet, StoreSet } from './_shared';
import type { ServerAccountScope } from '../../domains/scope/serverAccountScope';
import { reconcileFailedApprovalDismissals, retireFailedApprovalDismissals } from '../../domains/state/failedApprovalUiState';
import { hasOpenApprovalInboxCandidate, isFailedApprovalReceiptCandidate, readFailedApprovalReceiptPlace, readApprovalArtifactHeaderSessionIds, readDiscussionRequesterApprovalFact, readOpenApprovalInboxAdmission,
  readWorkflowPublicationApprovalRunId } from '../../domains/artifacts/approvalArtifactAdmission';
import { projectArtifactInventoryIndex, selectArtifactInventoryRows, type ArtifactInventoryIndex } from './artifactInventoryIndex';
import { projectWidgetAreaLayoutPublications, type WidgetAreaLayoutPublications } from './widgetAreaLayoutPublications';
import { markChangedStorageKeys } from '../../domains/state/storageSubscriptions';

const APPROVAL_ARTIFACT_KIND_SET: ReadonlySet<string> = new Set(Object.values(APPROVAL_ARTIFACT_KINDS_V1));

type ApprovalArtifactGroups = Record<string, Record<string, DecryptedArtifact>>;

/** Patch only the relationships of the admitted changed row. Home matching remains live at read time. */
function patchApprovalArtifactGroups(
  groups: ApprovalArtifactGroups,
  baseline: ApprovalArtifactGroups,
  id: string,
  previousKeys: readonly string[],
  nextKeys: readonly string[],
  artifact: DecryptedArtifact | null,
  projection: 'session' | 'discussion' | 'workflow',
  removedGroups: Set<string>,
  changedGroupKeys: Set<string>,
): ApprovalArtifactGroups {
  for (const key of new Set([...previousKeys, ...nextKeys])) {
    const current = groups[key];
    const next = artifact && nextKeys.includes(key) ? artifact : null;
    if (next ? current?.[id] === next : !current?.[id]) continue;
    const previous = current?.[id];
    // Session readers consume the admitted request/relationship, not freshness or
    // grant-enrichment carriers. Decisions still read the current Artifact by id.
    // Discussion receipts consume the full revision record and never use this projection.
    if (projection !== 'discussion' && previous && next && previous.header === next.header && previous.body === next.body
      && previous.sessions === next.sessions && previous.sourceServerId === next.sourceServerId
      && previous.draft === next.draft && previous.isDecrypted === next.isDecrypted) continue;
    if (groups === baseline) groups = { ...groups };
    const rows = !current || current === baseline[key] ? { ...current } : current;
    if (next) rows[id] = next;
    else {
      delete rows[id];
      removedGroups.add(key);
    }
    groups[key] = rows;
    changedGroupKeys.add(key);
  }
  return groups;
}

const ARTIFACT_RETAINED_SLICE_KEYS = ['header', 'rawHeader', 'sessions', 'body', 'provenance', 'storageIdentity'] as const;

function retainArtifactSlices(
  previous: DecryptedArtifact | undefined,
  incoming: DecryptedArtifact,
  knownSameRawHeader = false,
): DecryptedArtifact {
  if (!previous?.isDecrypted || !incoming.isDecrypted) return incoming;
  let retained = incoming;
  for (let i = 0; i < ARTIFACT_RETAINED_SLICE_KEYS.length; i += 1) {
    const key = ARTIFACT_RETAINED_SLICE_KEYS[i]!;
    const value = previous[key];
    const incomingValue = incoming[key];
    if (value === incomingValue || value === null || typeof value !== 'object') continue;
    if (key === 'rawHeader' && knownSameRawHeader) {
      if (retained === incoming) retained = { ...incoming };
      (retained as unknown as Record<string, unknown>)[key] = value;
      continue;
    }
    if (!sameStrictJsonValue(value, incomingValue)) continue;
    if (retained === incoming) retained = { ...incoming };
    (retained as unknown as Record<string, unknown>)[key] = value;
  }
  return retained;
}

function retainOpenedContent(
  previous: DecryptedArtifact | undefined,
  incoming: DecryptedArtifact,
): Readonly<{ artifact: DecryptedArtifact; sameRawHeader: boolean }> {
  const incomingOwner = readArtifactOwnerKey(incoming), previousOwner = previous && readArtifactOwnerKey(previous);
  if (!previous?.isDecrypted || !incoming.isDecrypted
    || incoming.bodyVersion === undefined || incoming.bodyVersion !== previous.bodyVersion
    || incoming.headerVersion !== previous.headerVersion || incoming.storageMode !== previous.storageMode
    || incoming.access === undefined || (previous.access !== undefined && incoming.access !== previous.access)
    || incomingOwner === undefined || (previousOwner !== undefined && incomingOwner !== previousOwner)) {
    return { artifact: incoming, sameRawHeader: false };
  }
  const sameRawHeader = sameStrictJsonValue(incoming.rawHeader, previous.rawHeader);
  if (!sameRawHeader) return { artifact: incoming, sameRawHeader: false };

  const sameCustody = incoming.storageMode === 'plain' || (incoming.storageMode === 'e2ee'
    && incoming.storageIdentity !== undefined && previous.storageIdentity !== undefined
    && incoming.storageIdentity.contentKeyEnvelope === previous.storageIdentity.contentKeyEnvelope
    && incoming.storageIdentity.provenanceKeyEnvelope === previous.storageIdentity.provenanceKeyEnvelope);
  if (!sameCustody) return { artifact: incoming, sameRawHeader: true };
  // Omitted attribution was not demanded by this background index. An explicit
  // undefined from a reader that opened it still clears removed private metadata.
  const retainBody = incoming.body === undefined && previous.body !== undefined;
  // First HTTP grant enrichment confirms body access, not omitted private attribution.
  // Known grant changes still invalidate all retained content above.
  const retainProvenance = incoming.access === previous.access && incomingOwner === previousOwner
    && canWriteArtifactRevisionProvenanceV1(incoming) === canWriteArtifactRevisionProvenanceV1(previous)
    && !Object.hasOwn(incoming, 'provenance') && Object.hasOwn(previous, 'provenance');
  const retainAdmission = incoming.body === undefined && previous.evictedOpenApprovalAdmission !== undefined;
  if (!retainBody && !retainProvenance && !retainAdmission) return { artifact: incoming, sameRawHeader: true };
  return {
    artifact: { ...incoming, ...(retainBody ? { body: previous.body,
      ...(previous.reviewContentValidator ? { reviewContentValidator: previous.reviewContentValidator } : {}) } : {}),
      ...(retainProvenance ? { provenance: previous.provenance, ...(Object.hasOwn(previous, 'detailsOpened') ? { detailsOpened: previous.detailsOpened } : {}) } : {}),
      ...(retainAdmission ? { evictedOpenApprovalAdmission: previous.evictedOpenApprovalAdmission } : {}) },
    sameRawHeader: true,
  };
}

function reconcileArtifacts(
  previous: Record<string, DecryptedArtifact>,
  incoming: readonly DecryptedArtifact[],
  /** This read asked the Home for accepted versions, so a row without them has none to tell. */
  asksForAcceptance = false,
): Readonly<{ artifacts: Record<string, DecryptedArtifact>; changedIds: readonly string[] }> {
  let next = previous;
  const changedIds = new Set<string>();
  for (const incomingArtifact of incoming) {
    const before = next[incomingArtifact.id];
    // HTTP body/list reads can finish after a newer socket settlement. Admit
    // revisions here for every writer, so an older snapshot cannot reopen it.
    if (before && (incomingArtifact.headerVersion < before.headerVersion
      || (incomingArtifact.bodyVersion !== undefined && before.bodyVersion !== undefined
        && incomingArtifact.bodyVersion < before.bodyVersion))) continue;
    // Content-only socket events have no grant projection. Only HTTP/grant
    // producers can replace known access; content must neither erase nor grant it.
    const missingKnownOwner = before && readArtifactOwnerKey(incomingArtifact) === undefined && readArtifactOwnerKey(before) !== undefined;
    const missingKnownAccess = before && (
      (incomingArtifact.access === undefined && before.access !== undefined)
      || missingKnownOwner
      || (incomingArtifact.sourceServerId === undefined && before.sourceServerId !== undefined)
    );
    const withKnownAccess = missingKnownAccess ? {
      ...incomingArtifact,
      ...(before.access !== undefined ? { access: incomingArtifact.access ?? before.access } : {}),
      ...(missingKnownOwner ? projectArtifactOwnerFacts(before) : {}),
      ...(before.sourceServerId !== undefined ? { sourceServerId: incomingArtifact.sourceServerId ?? before.sourceServerId } : {}),
    } : incomingArtifact;
    const retainSize = before?.storedSizeBytes !== undefined && withKnownAccess.storedSizeBytes === undefined
      && withKnownAccess.headerVersion === before.headerVersion && withKnownAccess.bodyVersion === before.bodyVersion
      && readArtifactOwnerKey(withKnownAccess) === readArtifactOwnerKey(before) && withKnownAccess.storageMode === before.storageMode;
    const opened = retainOpenedContent(before, retainSize
      ? { ...withKnownAccess, storedSizeBytes: before.storedSizeBytes } : withKnownAccess);
    const retained = retainArtifactSlices(before, opened.artifact, opened.sameRawHeader);
    // Opening a result, its picture and a newer save read the row without its accepted versions. Those stay
    // accepted, for as long as the same reader may see the same person's result.
    const artifact = !asksForAcceptance && before?.isDecrypted && retained.isDecrypted
      && before.acceptedVersions !== undefined && retained.acceptedVersions === undefined
      && retained.access === before.access && retained.storageMode === before.storageMode
      && readArtifactOwnerKey(retained) === readArtifactOwnerKey(before)
      ? { ...retained, acceptedVersions: before.acceptedVersions } : retained;
    if (sameStrictJsonValue(before, artifact)) continue;
    if (next === previous) next = { ...previous };
    next[artifact.id] = artifact;
    changedIds.add(artifact.id);
  }
  return { artifacts: next, changedIds: [...changedIds] };
}

function skillRevision(artifact: DecryptedArtifact | undefined): string | undefined {
  return artifact && !artifact.draft && artifact.header?.kind === 'prompt_bundle.v2'
    && artifact.header.bundleSchemaId === 'skills.skill_md_v1'
    ? `${artifact.id}@${artifact.headerVersion}:${artifact.bodyVersion ?? 0}` : undefined;
}

function inventoryUnready(artifact: DecryptedArtifact | undefined): boolean {
  if (!artifact || artifact.draft) return false;
  const kind = artifact.rawHeader?.kind ?? artifact.header?.kind ?? artifact.kindHint;
  // A known other kind cannot change Skills membership. Unknown opaque rows
  // may be bundles and keep the library's currentness check conservative.
  return (typeof kind !== 'string' || kind === 'prompt_bundle.v2')
    && (!artifact.isDecrypted || !artifact.rawHeader || artifact.access === undefined);
}

function browserUnready(artifact: DecryptedArtifact | undefined): boolean {
  return artifact !== undefined && readArtifactBrowserMembership(artifact) !== false && !isArtifactRowClassified(artifact);
}

function approvalArtifactCandidate(artifact: DecryptedArtifact | undefined): DecryptedArtifact | null {
  const kind = artifact?.header?.kind;
  return artifact && !artifact.draft && typeof kind === 'string' && APPROVAL_ARTIFACT_KIND_SET.has(kind) ? artifact : null;
}

/** Publish narrow inventory inputs at the same ingress as the admitted Artifact rows. */
function projectArtifactInventory(state: ArtifactsDomain, artifacts: Record<string, DecryptedArtifact>, changedIds: Iterable<string>) {
  let revisions = state.artifactSkillRevisions;
  let retainedContentIds: Set<string> | undefined;
  let unreadyCount = state.artifactInventoryUnreadyCount;
  let browserLoaded = state.artifactBrowserLoaded;
  let workflowApprovals = state.artifactWorkflowPublicationArtifactsByRunId;
  let unclassifiedWorkflowApprovals = state.artifactUnclassifiedWorkflowPublicationArtifacts;
  const removedWorkflowGroups = new Set<string>();
  const changedWorkflowGroups = new Set<string>();
  let inbox = state.artifactInboxEntries;
  const inboxOrderChanges: InboxArtifactOrderChange[] = [];
  let openApprovals = state.artifactOpenApprovalEntries;
  let listedApprovals = state.artifactListedOpenApprovals;
  let discussionAttention = state.artifactDiscussionAttentionEntries;
  let incompleteInbox = state.artifactIncompleteInboxArtifacts;
  let browser = state.artifactBrowserArtifacts;
  let prompts = state.artifactPromptLibraryArtifacts;
  let themes = state.artifactThemeLibraryArtifacts;
  let workBoards = state.artifactWorkBoardArtifacts;
  let sessionApprovals = state.artifactApprovalArtifactsBySessionId;
  let discussionApprovals = state.artifactApprovalArtifactsByDiscussionId;
  const removedSessionGroups = new Set<string>();
  const removedDiscussionGroups = new Set<string>();
  const changedSessionGroups = new Set<string>();
  const changedDiscussionGroups = new Set<string>();
  const changedRevisions: string[] = [];
  const changedUnclassifiedWorkflow: string[] = [];
  const changedInbox: string[] = [];
  const changedOpenApprovals: string[] = [];
  const changedListedApprovals: string[] = [];
  const changedDiscussionAttention: string[] = [];
  const changedIncompleteInbox: string[] = [];
  const changedBrowser: string[] = [];
  const changedPrompts: string[] = [];
  const changedThemes: string[] = [];
  const changedWorkBoards: string[] = [];
  for (const id of changedIds) {
    const artifact = artifacts[id];
    const hasContent = Boolean(artifact && !artifact.draft && (artifact.body !== undefined || artifact.provenance !== undefined));
    if (hasContent !== state.artifactRetainedContentIds.has(id)) {
      retainedContentIds ??= new Set(state.artifactRetainedContentIds);
      if (hasContent) retainedContentIds.add(id); else retainedContentIds.delete(id);
    }
    const beforeApproval = approvalArtifactCandidate(state.artifacts[id]);
    const approval = approvalArtifactCandidate(artifact);
    if (approval || beforeApproval) {
      sessionApprovals = patchApprovalArtifactGroups(sessionApprovals, state.artifactApprovalArtifactsBySessionId, id,
        beforeApproval ? readApprovalArtifactHeaderSessionIds(beforeApproval) : [],
        approval ? readApprovalArtifactHeaderSessionIds(approval) : [], approval, 'session', removedSessionGroups, changedSessionGroups);
      const beforeDiscussion = beforeApproval ? readDiscussionRequesterApprovalFact(beforeApproval)?.discussion.discussionId : undefined;
      const discussion = approval ? readDiscussionRequesterApprovalFact(approval)?.discussion.discussionId : undefined;
      discussionApprovals = patchApprovalArtifactGroups(discussionApprovals, state.artifactApprovalArtifactsByDiscussionId, id,
        beforeDiscussion ? [beforeDiscussion] : [], discussion ? [discussion] : [], approval, 'discussion', removedDiscussionGroups, changedDiscussionGroups);
    }
    const inboxEntry = artifact ? readInboxArtifactEntry(artifact) : null;
    const openApproval = inboxEntry?.openApproval ?? null;
    if (openApproval || openApprovals[id]) {
      if (openApprovals === state.artifactOpenApprovalEntries) openApprovals = { ...openApprovals };
      if (openApproval) openApprovals[id] = openApproval; else delete openApprovals[id];
      changedOpenApprovals.push(id);
    }
    const listed = inboxEntry?.listedApproval ?? null;
    if (listed || listedApprovals[id]) {
      if (listedApprovals === state.artifactListedOpenApprovals) listedApprovals = { ...listedApprovals };
      if (listed) listedApprovals[id] = listed; else delete listedApprovals[id];
      changedListedApprovals.push(id);
    }
    const attention = listed?.discussionAttention ? listed : null;
    if (attention || discussionAttention[id]) {
      if (discussionAttention === state.artifactDiscussionAttentionEntries) discussionAttention = { ...discussionAttention };
      if (attention) discussionAttention[id] = attention; else delete discussionAttention[id];
      changedDiscussionAttention.push(id);
    }
    const incomplete = inboxEntry && !inboxEntry.complete ? artifact : null;
    if (incomplete || incompleteInbox[id]) {
      if (incompleteInbox === state.artifactIncompleteInboxArtifacts) incompleteInbox = { ...incompleteInbox };
      if (incomplete) incompleteInbox[id] = incomplete; else delete incompleteInbox[id];
      changedIncompleteInbox.push(id);
    }
    if (inboxEntry || inbox[id]) {
      if (inbox === state.artifactInboxEntries) inbox = { ...inbox };
      inboxOrderChanges.push({ previous: state.artifactInboxEntries[id], next: inboxEntry ?? undefined });
      if (inboxEntry) inbox[id] = inboxEntry; else delete inbox[id];
      changedInbox.push(id);
    }
    const browserRow = artifact && doesArtifactInventoryViewMatchRow('browserListed', artifact) ? artifact : null;
    if (browserRow || browser[id]) {
      if (browser === state.artifactBrowserArtifacts) browser = { ...browser };
      if (browserRow) browser[id] = browserRow; else delete browser[id];
      changedBrowser.push(id);
    }
    const promptRow = artifact && doesArtifactInventoryViewMatchRow('promptLibrary', artifact) ? artifact : null;
    if (promptRow || prompts[id]) {
      if (prompts === state.artifactPromptLibraryArtifacts) prompts = { ...prompts };
      if (promptRow) prompts[id] = promptRow; else delete prompts[id];
      changedPrompts.push(id);
    }
    const themeHeader = artifact?.rawHeader ?? artifact?.header;
    const themeRow = artifact?.isDecrypted && !artifact.draft && themeHeader?.kind === THEME_ARTIFACT_KIND ? artifact : null;
    const previousTheme = themes[id];
    const sameThemeHeader = previousTheme && themeRow && previousTheme.header === themeRow.header
      && previousTheme.rawHeader === themeRow.rawHeader && previousTheme.ownerAccountId === themeRow.ownerAccountId
      && previousTheme.access === themeRow.access && previousTheme.sourceServerId === themeRow.sourceServerId;
    if (!sameThemeHeader && (themeRow || previousTheme)) {
      if (themes === state.artifactThemeLibraryArtifacts) themes = { ...themes };
      if (themeRow) themes[id] = { isDecrypted: true, id: themeRow.id, title: themeRow.title,
        header: themeRow.header, rawHeader: themeRow.rawHeader, headerVersion: themeRow.headerVersion,
        bodyVersion: themeRow.bodyVersion, seq: themeRow.seq, createdAt: themeRow.createdAt, updatedAt: themeRow.updatedAt,
        sourceServerId: themeRow.sourceServerId, ownerAccountId: themeRow.ownerAccountId, access: themeRow.access };
      else delete themes[id];
      changedThemes.push(id);
    }
    const workBoardRow = artifact?.header?.kind === WORK_BOARD_ARTIFACT_KIND_V1 ? artifact : null;
    const previousWorkBoard = workBoards[id];
    const sameWorkBoardRevision = previousWorkBoard && workBoardRow
      && previousWorkBoard.header === workBoardRow.header
      && previousWorkBoard.rawHeader === workBoardRow.rawHeader
      && previousWorkBoard.headerVersion === workBoardRow.headerVersion
      && previousWorkBoard.bodyVersion === workBoardRow.bodyVersion;
    if (!sameWorkBoardRevision && (workBoardRow || previousWorkBoard)) {
      if (workBoards === state.artifactWorkBoardArtifacts) workBoards = { ...workBoards };
      if (workBoardRow) workBoards[id] = workBoardRow; else delete workBoards[id];
      changedWorkBoards.push(id);
    }
    const beforeRunId = readWorkflowPublicationApprovalRunId(state.artifacts[id]);
    const runId = readWorkflowPublicationApprovalRunId(artifact);
    workflowApprovals = patchApprovalArtifactGroups(workflowApprovals, state.artifactWorkflowPublicationArtifactsByRunId, id,
      typeof beforeRunId === 'string' ? [beforeRunId] : [], typeof runId === 'string' ? [runId] : [],
      artifact ?? null, 'workflow', removedWorkflowGroups, changedWorkflowGroups);
    const unclassified = runId === undefined ? artifact : undefined;
    if (unclassifiedWorkflowApprovals[id] !== unclassified) {
      if (unclassifiedWorkflowApprovals === state.artifactUnclassifiedWorkflowPublicationArtifacts) {
        unclassifiedWorkflowApprovals = { ...unclassifiedWorkflowApprovals };
      }
      if (unclassified) unclassifiedWorkflowApprovals[id] = unclassified;
      else delete unclassifiedWorkflowApprovals[id];
      changedUnclassifiedWorkflow.push(id);
    }
    const revision = skillRevision(artifacts[id]);
    if (revision !== revisions[id]) {
      if (revisions === state.artifactSkillRevisions) revisions = { ...revisions };
      if (revision === undefined) delete revisions[id]; else revisions[id] = revision;
      changedRevisions.push(id);
    }
    unreadyCount += Number(inventoryUnready(artifacts[id])) - Number(inventoryUnready(state.artifacts[id]));
    // A row already in the browser can become unreadable without changing whether its inventory was read.
    if (browserLoaded && !state.artifactBrowserArtifacts[id] && browserUnready(artifact)) browserLoaded = false;
  }
  // Relationship removals share this synchronous publication. Retire each
  // touched bucket only after its complete changed-id batch has applied.
  for (const [groups, removedGroups] of [[sessionApprovals, removedSessionGroups], [discussionApprovals, removedDiscussionGroups],
    [workflowApprovals, removedWorkflowGroups]] as const) {
    for (const key of removedGroups) if (Object.keys(groups[key]!).length === 0) delete groups[key];
  }
  if (revisions !== state.artifactSkillRevisions) markChangedStorageKeys(revisions, state.artifactSkillRevisions, changedRevisions);
  if (sessionApprovals !== state.artifactApprovalArtifactsBySessionId) markChangedStorageKeys(sessionApprovals, state.artifactApprovalArtifactsBySessionId, changedSessionGroups);
  if (discussionApprovals !== state.artifactApprovalArtifactsByDiscussionId) markChangedStorageKeys(discussionApprovals, state.artifactApprovalArtifactsByDiscussionId, changedDiscussionGroups);
  if (workflowApprovals !== state.artifactWorkflowPublicationArtifactsByRunId) markChangedStorageKeys(workflowApprovals, state.artifactWorkflowPublicationArtifactsByRunId, changedWorkflowGroups);
  if (unclassifiedWorkflowApprovals !== state.artifactUnclassifiedWorkflowPublicationArtifacts) markChangedStorageKeys(unclassifiedWorkflowApprovals, state.artifactUnclassifiedWorkflowPublicationArtifacts, changedUnclassifiedWorkflow);
  if (inbox !== state.artifactInboxEntries) markChangedStorageKeys(inbox, state.artifactInboxEntries, changedInbox);
  if (openApprovals !== state.artifactOpenApprovalEntries) markChangedStorageKeys(openApprovals, state.artifactOpenApprovalEntries, changedOpenApprovals);
  if (listedApprovals !== state.artifactListedOpenApprovals) markChangedStorageKeys(listedApprovals, state.artifactListedOpenApprovals, changedListedApprovals);
  if (discussionAttention !== state.artifactDiscussionAttentionEntries) markChangedStorageKeys(discussionAttention, state.artifactDiscussionAttentionEntries, changedDiscussionAttention);
  if (incompleteInbox !== state.artifactIncompleteInboxArtifacts) markChangedStorageKeys(incompleteInbox, state.artifactIncompleteInboxArtifacts, changedIncompleteInbox);
  if (browser !== state.artifactBrowserArtifacts) markChangedStorageKeys(browser, state.artifactBrowserArtifacts, changedBrowser);
  if (prompts !== state.artifactPromptLibraryArtifacts) markChangedStorageKeys(prompts, state.artifactPromptLibraryArtifacts, changedPrompts);
  if (themes !== state.artifactThemeLibraryArtifacts) markChangedStorageKeys(themes, state.artifactThemeLibraryArtifacts, changedThemes);
  if (workBoards !== state.artifactWorkBoardArtifacts) markChangedStorageKeys(workBoards, state.artifactWorkBoardArtifacts, changedWorkBoards);
  return { artifactSkillRevisions: revisions, artifactInventoryUnreadyCount: unreadyCount, artifactBrowserLoaded: browserLoaded,
    artifactRetainedContentIds: retainedContentIds ?? state.artifactRetainedContentIds,
    artifactInventoryIndex: projectArtifactInventoryIndex(state.artifactInventoryIndex, state.artifacts, artifacts, changedIds),
    artifactWidgetAreaLayoutPublications: projectWidgetAreaLayoutPublications(state.artifactWidgetAreaLayoutPublications, state.artifacts, artifacts, changedIds),
    artifactApprovalArtifactsBySessionId: sessionApprovals,
    artifactApprovalArtifactsByDiscussionId: discussionApprovals,
    artifactInboxEntries: inbox, artifactInboxOrder: patchInboxArtifactOrder(state.artifactInboxOrder, inboxOrderChanges),
    artifactOpenApprovalEntries: openApprovals,
    artifactListedOpenApprovals: listedApprovals,
    artifactDiscussionAttentionEntries: discussionAttention, artifactIncompleteInboxArtifacts: incompleteInbox,
    artifactBrowserArtifacts: browser, artifactPromptLibraryArtifacts: prompts, artifactThemeLibraryArtifacts: themes,
    artifactWorkBoardArtifacts: workBoards,
    artifactWorkflowPublicationArtifactsByRunId: workflowApprovals,
    artifactUnclassifiedWorkflowPublicationArtifacts: unclassifiedWorkflowApprovals };
}

export type ArtifactsDomain = {
  artifacts: Record<string, DecryptedArtifact>;
  artifactRetainedContentIds: ReadonlySet<string>;
  /** Changed-id query membership; selected refreshes never enumerate the retained Account map. */
  artifactInventoryIndex: ArtifactInventoryIndex;
  artifactWidgetAreaLayoutPublications: WidgetAreaLayoutPublications;
  /** Raw approval relationship buckets, maintained from changed ids by the Artifact owner. */
  artifactApprovalArtifactsBySessionId: ApprovalArtifactGroups;
  artifactApprovalArtifactsByDiscussionId: ApprovalArtifactGroups;
  /** Selection membership is projected once at admission, never by whole-inventory subscribers. */
  artifactBrowserArtifacts: Record<string, DecryptedArtifact>;
  artifactPromptLibraryArtifacts: Record<string, DecryptedArtifact>;
  /** Theme headers only; body hydration retains this list input identity. */
  artifactThemeLibraryArtifacts: Record<string, DecryptedArtifact>;
  /** Work board artifacts only; unrelated artifact mutations retain this input identity. */
  artifactWorkBoardArtifacts: Record<string, DecryptedArtifact>;
  artifactInboxEntries: Record<string, InboxArtifactEntry>;
  /** The same entries newest first, merged per applied page; retained entries are never re-sorted. */
  artifactInboxOrder: readonly InboxArtifactEntry[];
  /** Private C1 health relationships, keyed by authenticated Home/Account/Environment. */
  /** Strictly admitted open requests; notices and settled receipt changes retain this identity. */
  artifactOpenApprovalEntries: Record<string, OpenApprovalInboxEntry>;
  /** Listed open requests (header facts; body admission once read): the Inbox list's approval rows. */
  artifactListedOpenApprovals: Record<string, ListedOpenApproval>;
  /** Actual Discussion links only (header list facts); unrelated open requests retain this input identity. */
  artifactDiscussionAttentionEntries: Record<string, ListedOpenApproval>;
  /** Incomplete admissions only; completed open requests never restart body selection. */
  artifactIncompleteInboxArtifacts: Record<string, DecryptedArtifact>;
  /** Header-selected Run relationships; strict body admission remains at the approval owner. */
  artifactWorkflowPublicationArtifactsByRunId: ApprovalArtifactGroups;
  /** Only legacy headers without a classified Run relation still need discovery bodies. */
  artifactUnclassifiedWorkflowPublicationArtifacts: Record<string, DecryptedArtifact>;
  /** Content revisions only; unrelated Artifacts and body hydration retain this identity. */
  artifactSkillRevisions: Record<string, string>;
  /** Potential Skill bundles (including unknown rows) whose membership/access is not yet readable. */
  artifactInventoryUnreadyCount: number;
  /** A complete Account inventory was published; targeted body reads do not set this. */
  artifactsLoaded: boolean;
  /** Exhausted readable browser membership; never certifies private kinds or full Account membership. */
  artifactBrowserLoaded: boolean;
  /** Open approval membership and notice membership; never certifies settled approvals. */
  artifactInboxLoaded: boolean;
  artifactInboxPartial: boolean;
  /** Exact header memberships completed by the same inventory owner; never implies full membership. */
  artifactInventoryKindsLoaded: readonly string[];
  /** Exhausted scoped reads with locked structural rows: renderable, never complete classification. */
  artifactInventoryKindsPartial: readonly string[];
  applyArtifacts: (artifacts: DecryptedArtifact[], inventoryReadStartedWith?: Readonly<Record<string, DecryptedArtifact>>,
    inventorySelection?: ArtifactInventorySelection, publication?: ArtifactInventoryPublication) => void;
  addArtifact: (artifact: DecryptedArtifact) => void;
  updateArtifact: (artifact: DecryptedArtifact) => void;
  evictArtifactContent: (ids: readonly string[]) => void;
  deleteArtifact: (artifactId: string, reason?: 'deleted' | 'unavailable') => void;
};

export function createArtifactsDomain<S extends ArtifactsDomain & { profileScope?: ServerAccountScope | null }>({
  set,
  get,
}: {
  set: StoreSet<S>;
  get: StoreGet<S>;
}): ArtifactsDomain {
  return {
    artifacts: {},
    artifactRetainedContentIds: new Set<string>(),
    artifactInventoryIndex: new Map(),
    artifactWidgetAreaLayoutPublications: { byArtifactId: new Map(), bySurface: new Map() },
    artifactApprovalArtifactsBySessionId: {},
    artifactApprovalArtifactsByDiscussionId: {},
    artifactBrowserArtifacts: {},
    artifactPromptLibraryArtifacts: {},
    artifactThemeLibraryArtifacts: {},
    artifactWorkBoardArtifacts: {},
    artifactInboxEntries: {},
    artifactInboxOrder: [],
    artifactOpenApprovalEntries: {},
    artifactListedOpenApprovals: {},
    artifactDiscussionAttentionEntries: {},
    artifactIncompleteInboxArtifacts: {},
    artifactWorkflowPublicationArtifactsByRunId: {},
    artifactUnclassifiedWorkflowPublicationArtifacts: {},
    artifactSkillRevisions: {},
    artifactInventoryUnreadyCount: 0,
    artifactsLoaded: false,
    artifactBrowserLoaded: false,
    artifactInboxLoaded: false,
    artifactInboxPartial: false,
    artifactInventoryKindsLoaded: [],
    artifactInventoryKindsPartial: [],
    applyArtifacts: (artifacts, inventoryReadStartedWith, inventorySelection, publication = 'inventory') =>
      set((state) => {
        const inventoryKinds = typeof inventorySelection === 'string' || isApprovalSessionInventorySelection(inventorySelection)
          || isApprovalStateInventorySelection(inventorySelection) ? undefined : inventorySelection;
        // The immutable map captured before the read distinguishes a missing
        // inventory member from a socket/create/update that raced that read.
        const admitted = inventoryReadStartedWith ? artifacts.filter(artifact =>
          !(inventoryReadStartedWith[artifact.id] && !state.artifacts[artifact.id])) : artifacts;
        const merged = reconcileArtifacts(state.artifacts, admitted, inventorySelection === 'browserListed');
        let reconciled = merged.artifacts;
        const retiredIds: string[] = [];
        const changedIds = new Set(merged.changedIds);
        const complete = inventoryReadStartedWith !== undefined && publication === 'inventory';
        const exhausted = inventoryReadStartedWith !== undefined && publication !== 'partial';
        const members = inventoryReadStartedWith && exhausted ? new Set(artifacts.map(artifact => artifact.id)) : null;
        const observesBrowser = inventorySelection === undefined || inventorySelection === 'browserListed';
        let browserOpaqueSurvivor = false;
        if (inventoryReadStartedWith && members) {
          for (const [id, artifact] of Object.entries(selectArtifactInventoryRows(state, inventorySelection))) {
            if (!members.has(id) && artifact === inventoryReadStartedWith[id]) {
              if (reconciled === state.artifacts) reconciled = { ...reconciled };
              delete reconciled[id];
              retiredIds.push(id);
              if (state.profileScope && (artifact.rawHeader?.kind ?? artifact.header?.kind ?? artifact.kindHint) === DESIGN_WORK_ARTIFACT_KIND_V1) {
                retireNativeAccountCovers(state.profileScope, id);
              }
              changedIds.add(id);
            }
          }
          // Unknown retained rows may be browser members without being selected
          // for absence reconciliation. Private approval history is not a browser input.
          if (observesBrowser) browserOpaqueSurvivor = Object.keys(state.artifactBrowserArtifacts)
            .some(id => browserUnready(reconciled[id]));
        }
        if (complete && members && inventorySelection === undefined) {
          reconcileFailedApprovalDismissals(state.profileScope, id => members.has(id) || Object.hasOwn(reconciled, id));
        } else if (complete && retiredIds.length > 0) retireFailedApprovalDismissals(state.profileScope, retiredIds);
        const loaded = state.artifactsLoaded || (complete && inventorySelection === undefined);
        const inboxLoaded = inventorySelection === 'inboxOpen' && exhausted
          ? complete : state.artifactInboxLoaded;
        const inboxPartial = inventorySelection === 'inboxOpen' && exhausted
          ? !complete : state.artifactInboxPartial;
        const projected = projectArtifactInventory(state, reconciled, changedIds);
        let browserLoaded = projected.artifactBrowserLoaded;
        if (inventoryReadStartedWith && observesBrowser) {
          if (publication === 'unreadable') browserLoaded = false;
          else if (complete) browserLoaded = artifacts.every(isArtifactRowClassified)
            && !browserOpaqueSurvivor;
        }
        const previousKinds = state.artifactInventoryKindsLoaded;
        const opaqueKinds = inventoryReadStartedWith !== undefined && publication === 'unreadable' ? inventoryKinds : undefined;
        const loadedKinds = complete && inventoryKinds?.some(kind => !previousKinds.includes(kind))
          ? [...new Set([...previousKinds, ...inventoryKinds])].sort() : previousKinds;
        const classifiedKinds = opaqueKinds && previousKinds.some(kind => opaqueKinds.includes(kind))
          ? loadedKinds.filter(kind => !opaqueKinds.includes(kind)) : loadedKinds;
        const previousPartial = state.artifactInventoryKindsPartial;
        const partialKinds = opaqueKinds && opaqueKinds.some(kind => !previousPartial.includes(kind))
          ? [...new Set([...previousPartial, ...opaqueKinds])].sort()
          : complete && inventoryKinds && previousPartial.some(kind => inventoryKinds.includes(kind))
            ? previousPartial.filter(kind => !inventoryKinds.includes(kind)) : previousPartial;
        if (reconciled === state.artifacts && loaded === state.artifactsLoaded && browserLoaded === state.artifactBrowserLoaded
          && inboxLoaded === state.artifactInboxLoaded && inboxPartial === state.artifactInboxPartial && classifiedKinds === previousKinds
          && partialKinds === previousPartial) return state;
        if (reconciled !== state.artifacts) {
          markChangedStorageKeys(reconciled, state.artifacts, changedIds);
        }
        return {
          ...state,
          artifacts: reconciled,
          ...projected,
          artifactsLoaded: loaded,
          artifactBrowserLoaded: browserLoaded,
          artifactInboxLoaded: inboxLoaded,
          artifactInboxPartial: inboxPartial,
          artifactInventoryKindsLoaded: classifiedKinds,
          artifactInventoryKindsPartial: partialKinds,
        };
      }),
    addArtifact: (artifact) =>
      set((state) => {
        const updated = reconcileArtifacts(state.artifacts, [artifact]);
        if (updated.artifacts === state.artifacts) return state;
        markChangedStorageKeys(updated.artifacts, state.artifacts, updated.changedIds);
        return {
          ...state,
          artifacts: updated.artifacts,
          ...projectArtifactInventory(state, updated.artifacts, updated.changedIds),
        };
      }),
    updateArtifact: (artifact) =>
      set((state) => {
        const updated = reconcileArtifacts(state.artifacts, [artifact]);
        if (updated.artifacts === state.artifacts) return state;
        markChangedStorageKeys(updated.artifacts, state.artifacts, updated.changedIds);
        return {
          ...state,
          artifacts: updated.artifacts,
          ...projectArtifactInventory(state, updated.artifacts, updated.changedIds),
        };
      }),
    evictArtifactContent: ids =>
      set(state => {
        const evicted = ids.filter(id => state.artifactRetainedContentIds.has(id));
        if (evicted.length === 0) return state;
        const artifacts = { ...state.artifacts };
        const actuallyEvicted: string[] = [];
        for (const id of evicted) {
          const artifact = artifacts[id];
          if (!artifact) continue;
          // Dropping private bytes cannot change a rejected approval into a provisional open entry.
          let evictedOpenApprovalAdmission = artifact.evictedOpenApprovalAdmission;
          if (artifact.body !== undefined && hasOpenApprovalInboxCandidate(artifact)) {
            const approval = readOpenApprovalInboxAdmission(artifact);
            evictedOpenApprovalAdmission = approval.disposition === 'unreadable' ? 'unreadable'
              : approval.disposition === 'not_presented' ? approval.reason : undefined;
          } else if (artifact.body !== undefined && isFailedApprovalReceiptCandidate(artifact)) {
            evictedOpenApprovalAdmission = readFailedApprovalReceiptPlace(artifact) ?? undefined;
          }
          artifacts[id] = { ...artifact, body: undefined, provenance: undefined, detailsOpened: undefined, evictedOpenApprovalAdmission };
          actuallyEvicted.push(id);
        }
        if (actuallyEvicted.length === 0) return state;
        markChangedStorageKeys(artifacts, state.artifacts, actuallyEvicted);
        return { ...state, artifacts, ...projectArtifactInventory(state, artifacts, actuallyEvicted) };
      }),

    deleteArtifact: (artifactId, reason = 'deleted') => {
      const current = get();
      retireFailedApprovalDismissals(current.profileScope, [artifactId]);
      const row = current.artifacts[artifactId];
      const kind = row?.rawHeader?.kind ?? row?.header?.kind ?? row?.kindHint;
      // The image can have survived an App restart even if the row has not been opened yet.
      if (current.profileScope && (kind === undefined || kind === DESIGN_WORK_ARTIFACT_KIND_V1)) {
        retireNativeAccountCovers(current.profileScope, artifactId);
      }
      if (!Object.prototype.hasOwnProperty.call(current.artifacts, artifactId)) return;
      // A failed read retires a local row without changing the person's selected layout.
      if (reason === 'deleted') settleMountedWidgetAreaLayoutDeletion(artifactId);
      set((state) => {
        const { [artifactId]: _, ...remainingArtifacts } = state.artifacts;
        markChangedStorageKeys(remainingArtifacts, state.artifacts, [artifactId]);

        return {
          ...state,
          artifacts: remainingArtifacts,
          ...projectArtifactInventory(state, remainingArtifacts, [artifactId]),
        };
      });
    },
  };
}
