/**
 * Mounts the Design canvas editor for one opened Work inside the plugin's hosted page, over the `design.*` Actions.
 *
 * One edit per gesture: the editor applies it locally with the scene reducer so the canvas never waits,
 * then sends the same batch to `layers/edit` with the revisions it was made against. A committed, un-rebased write
 * keeps the local state; a rebased write or any refusal reopens the Work once (the head is the owner's), and the
 * refusal's message is shown as it was given.
 */
import { createRoot, type Root } from 'react-dom/client';

import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';
import { ArtifactDocumentV1Schema, ArtifactRevisionV1Schema, DESIGN_WORK_ARTIFACT_KIND_V1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { DiscussionCreateResultV1Schema, DiscussionListResultV1Schema, DiscussionPostResultV1Schema,
  DiscussionReadResultV1Schema, type DiscussionOpenedMessageV1, type DiscussionReadInputV1 } from '@happier-dev/plugin-sdk/actions';

import { CanvasEditDecisionInputV1Schema, DocEditDecisionResultV1Schema } from '@happier-dev/plugin-sdk/actions';
import { DiscussionMessageRefV1Schema } from '@happier-dev/plugin-sdk/actions';

import type { DesignHistoryActions } from './editor/DesignWorkHistory.js';
import { listDesignProjects, type DesignProjectChoice } from './editor/DesignWorkTitle.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import { projectDesignDiscussionMessage, projectDesignDiscussionRead } from '../actions/designCommentActions.js';
import type { DesignBreakpointProjection } from '../artifacts/designSystemV1.js';
import { DESIGN_CODE_EXPORT_FORMATS } from '../artifacts/designExport.js';
import {
  createDesignPackageAssetV1, decodeDesignPackageV1, DESIGN_PACKAGE_MIME_V1, mergeDesignWorkMedia,
} from '../artifacts/designPackageV1.js';
import { importDesignHtml } from '../artifacts/designMarkup.js';
import { createDesignLayerHistory, designHistoryOverlaps, type DesignHistoryDirection, type DesignLayerHistoryEntry } from './editor/designLayerHistory.js';
import type { DesignLayerInsertTarget } from './editor/designLayerCommands.js';
import {
  DesignLayerEditV1Schema,
  DesignWorkV1Schema,
  editDesignWorkLayers,
  type DesignLayerEditV1,
  type DesignLayerTreeV1,
  type DesignWorkV1,
} from '../artifacts/designWorkV1.js';
import type { connectMountedDesignRender } from '../render/mountedDesignRender.js';
import { DEFAULT_DESIGN_RENDER_MODE } from '../render/resolveDesignRenderScene.js';
import {
  DesignCanvasEditor,
  type DesignEditorChrome,
  type DesignShareChoice,
} from './editor/DesignCanvasEditor.js';
import { designNextViewports, designWorkWithEffectiveViewports, type DesignFramePlacement } from './editor/designWorkProjection.js';
import { createDesignPresenceStore, DesignDiscussionDemand, DesignPresenceSource, designPresenceViewers, type DesignPresenceSnapshot } from './editor/designCollaboration.js';
import { DesignMixDraftObserver } from './editor/designEditorParts.js';
import { designMixApplyInput, type DesignMixPart } from './editor/designNavigation.js';

type ExecuteAction = (
  actionId: string,
  input: JsonValue,
  options: { signal: AbortSignal },
) => Promise<unknown>;

export type DesignEditorMountInput = Readonly<{
  element: HTMLElement;
  executeAction: ExecuteAction;
  signal: AbortSignal;
  /** The hosted page's existing Artifact byte carrier for PNG, JPEG, and WebP insertion. */
  binary?: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload' | 'releaseRead'>;
  serverId: string;
  /** The `work/read` result: artifact id, revision, header and the decoded Work. */
  opened: Readonly<{
    artifactId: string;
    revision: ArtifactRevisionV1;
    title: string;
    /** The Project the Work is linked to (`header.projectKey`); absent for a Work linked to none. */
    projectKey?: string;
    work: DesignWorkV1;
    media?: ReturnType<typeof decodeDesignPackageV1>;
    breakpointProjection?: DesignBreakpointProjection;
    canEdit?: boolean;
  }>;
  reopen?(): Promise<DesignEditorMountInput['opened']>;
  chrome: DesignEditorChrome;
  mountedRender?: NonNullable<ReturnType<typeof connectMountedDesignRender>>;
  onStatus: (message: string) => void;
  openShare?(artifactId: string): Promise<void>;
  openWorkShare?(): Promise<void>;
  /** The host's pushed room for this work (`hostApi.watchPresence`); absent where the host does not offer it. */
  watchPresence?: (
    location: Readonly<{ kind: 'artifact'; artifactId: string }>,
    listener: (snapshot: DesignPresenceSnapshot) => void,
    options: { signal: AbortSignal },
  ) => Promise<{ dispose(): void } | Disposable>;
  watchDiscussion?(
    discussionId: string,
    onInvalidated: () => void,
    options: { signal: AbortSignal },
  ): Promise<{ dispose(): void | Promise<void> }>;
  /** The viewer's own Account (left out of the room stack). */
  selfAccountId?: string | null;
  /** The Session a Details pane belongs to: where Ask agent sends a thread. */
  sessionId?: string | null;
  /** The viewer can edit this work (decides proposals); viewers comment and ask agents only. */
  canEdit?: boolean;
  appearance?: 'light' | 'dark';
  editorOptions?: Pick<Parameters<typeof DesignCanvasEditor>[0], 'focusNodeId' | 'showLevels' | 'initialSelection' | 'initialTool' | 'initialMix' | 'onImplement' | 'onRegenerate' | 'onBack'>;
  applyMix?(work: DesignWorkV1, pinned: Parameters<typeof designMixApplyInput>[1], parts: readonly DesignMixPart[], prompt: string): Promise<void>;
  onProposalThread?(thread: ReturnType<typeof DiscussionMessageRefV1Schema.parse> | null): void;
  onMixDraft?(parts: readonly DesignMixPart[], prompt: string): void;
  figmaImport?: Readonly<{
    projectKey?: string;
    projectSourceId?: string;
    onImported(artifactId: string, diagnostics: readonly unknown[]): void | Promise<void>;
  }>;
  readOnly?: boolean;
  /**
   * A frozen public preview (`design_preview.v1`): drawn read-only and outside the live room, so the mount never joins
   * presence and never reads the Work's discussions. The page decides it once, from the opened Artifact's kind.
   */
  frozenPreview?: boolean;
}>;

/** The chrome a hosted page picks from its width and target: phones get the touch canvas, Sessions the Details pane. */
export function designEditorChrome(
  width: number,
  target: 'project' | 'session' | 'app',
): DesignEditorChrome {
  if (width < 600) return 'touch';
  return target === 'session' ? 'details' : 'studio';
}

export function mountDesignEditor(input: DesignEditorMountInput): () => void {
  const ref = { serverId: input.serverId, artifactId: input.opened.artifactId };
  const options = { signal: input.signal };
  let committed: DesignWorkV1 | undefined = input.opened.work;
  let work = input.opened.work;
  let revision = input.opened.revision;
  let media = input.opened.media;
  let breakpointProjection = input.opened.breakpointProjection;
  let canEdit = input.opened.canEdit ?? input.canEdit ?? false;
  let title = input.opened.title;
  let projectKey = input.opened.projectKey;
  let displayBasis: DesignWorkV1 | undefined;
  let displayWork = work;
  const imageUrls = new Map<string, string>();
  const releaseImages = () => {
    for (const url of imageUrls.values()) URL.revokeObjectURL(url);
    imageUrls.clear();
  };
  const resolveAsset = (id: string) => {
    const asset = media?.assets.get(id);
    if (!asset?.mime.startsWith('image/')) return null;
    const existing = imageUrls.get(id);
    if (existing) return existing;
    const url = URL.createObjectURL(new Blob([asset.bytes.slice().buffer], { type: asset.mime }));
    imageUrls.set(id, url);
    return url;
  };
  const readFonts = () => media?.fontFaces.flatMap(face => {
    const asset = media?.assets.get(face.assetId);
    return asset ? [{ ...face, bytes: asset.bytes }] : [];
  });
  let fonts = readFonts();
  let root: Root | null = createRoot(input.element);
  let pending = Promise.resolve();
  let writes = 0;
  const layerHistory = createDesignLayerHistory();
  const editable = () => canEdit && !input.readOnly && !input.frozenPreview;
  const presence = createDesignPresenceStore();
  const observationLifetime = new AbortController();
  const observationSignal = AbortSignal.any([input.signal, observationLifetime.signal]);
  type Discussion = {
    first: DiscussionOpenedMessageV1;
    messages: Map<string, ReturnType<typeof projectDesignDiscussionMessage>>;
    throughSeq?: number;
    projection: ReturnType<typeof projectDesignDiscussionRead>;
  };
  const discussions = new Map<string, Discussion>();
  let selectedThread: ReturnType<typeof DiscussionMessageRefV1Schema.parse> | undefined;
  let cursor: string | null = null;
  let loadingPage = false;
  const emptyProjection = { comments: [] as NonNullable<Parameters<typeof DesignCanvasEditor>[0]['comments']>,
    proposals: [] as NonNullable<Parameters<typeof DesignCanvasEditor>[0]['proposals']> };
  let projected: typeof emptyProjection | undefined = emptyProjection;
  let projectedWork = work;
  let projectedBodyVersion = revision.bodyVersion;
  const discussionDemand = { openThread };
  const pagedDiscussionDemand = { openThread, loadMore: loadMoreDiscussions };

  function projectDiscussion(discussion: Discussion) {
    const messages = [...discussion.messages.values()].sort((left, right) => left.row.seq - right.row.seq);
    discussion.projection = projectDesignDiscussionRead(discussion.first, messages, ref, work, revision);
    projected = undefined;
  }

  function addDiscussion(first: DiscussionOpenedMessageV1) {
    if (discussions.has(first.discussionId)) return;
    const message = projectDesignDiscussionMessage(first);
    const discussion: Discussion = { first, messages: new Map([[first.id, message]]), projection: projectDesignDiscussionRead(first, [message], ref, work, revision) };
    discussions.set(first.discussionId, discussion);
    projected = undefined;
  }

  async function loadDiscussions() {
    if (loadingPage || !root || input.signal.aborted) return;
    loadingPage = true;
    try {
      const page = DiscussionListResultV1Schema.parse(await input.executeAction(DESIGN_ACTION_IDS.commentsList, {
        ref, ...(cursor === null ? {} : { cursor }),
      }, { signal: observationSignal }));
      if (!root || input.signal.aborted || page.serverId !== ref.serverId) return;
      for (const thread of page.discussions) {
        const canvas = thread.anchor?.kind === 'canvas' ? thread.anchor.canvas : null;
        if (canvas?.ref.serverId === ref.serverId && canvas.ref.artifactId === ref.artifactId && thread.firstMessage) {
          addDiscussion(thread.firstMessage);
        }
      }
      cursor = page.nextCursor;
    } catch (error) {
      if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'Design discussions could not be read.');
    } finally {
      loadingPage = false;
      if (root && !input.signal.aborted) render();
    }
  }

  function openThread(discussionId: string) {
    const opened = discussions.get(discussionId);
    if (!opened) return;
    const discussion = opened;
    selectedThread = discussion.first.messageRef;
    input.onProposalThread?.(selectedThread);
    const lifetime = new AbortController();
    const signal = AbortSignal.any([observationSignal, lifetime.signal]);
    const active = () => root && !signal.aborted && discussions.get(discussionId) === discussion;
    let dispose: (() => void | Promise<void>) | undefined;
    let reading = false;
    let invalidated = false;

    async function refresh() {
      if (!active()) return;
      if (reading) { invalidated = true; return; }
      reading = true;
      let afterSeq = discussion.throughSeq;
      if (afterSeq !== undefined) {
        // A decision updates the proposal in place. The host watch does not identify changed rows.
        for (const { row } of discussion.messages.values()) {
          if (row.docEditProposalDispositionV1?.state === 'open') afterSeq = Math.min(afterSeq, row.seq - 1);
        }
      }
      let selection: DiscussionReadInputV1 = { discussionId, ...(afterSeq === undefined ? {} : { afterSeq }) };
      let throughSeq: number | undefined;
      const messages: DiscussionOpenedMessageV1[] = [];
      try {
        for (;;) {
          const page = DiscussionReadResultV1Schema.parse(await input.executeAction('discussion.read', selection, { signal }));
          if (!active() || page.serverId !== ref.serverId || page.discussionId !== discussionId) return;
          throughSeq ??= page.messageSeq;
          messages.push(...page.messages);
          const oldest = page.messages[0]?.seq;
          const newest = page.messages.at(-1)?.seq;
          if (afterSeq === undefined && page.hasMoreOlder && oldest !== undefined) {
            selection = { discussionId, beforeSeq: oldest, throughSeq };
          } else if (afterSeq !== undefined && newest !== undefined && newest < throughSeq) {
            selection = { discussionId, afterSeq: newest, throughSeq };
          } else break;
        }
        for (const message of messages) {
          const present = discussion.messages.get(message.id)?.row;
          // A lookup started before a local decision can return its earlier open state.
          if (present?.docEditProposalDispositionV1 && present.docEditProposalDispositionV1.state !== 'open'
              && message.docEditProposalDispositionV1?.state === 'open') continue;
          discussion.messages.set(message.id, projectDesignDiscussionMessage(message));
        }
        discussion.throughSeq = Math.max(discussion.throughSeq ?? 0, throughSeq ?? 0);
        if (messages.length) { projectDiscussion(discussion); render(); }
      } catch (error) {
        if (active()) input.onStatus(error instanceof Error ? error.message : 'This discussion could not be opened.');
      } finally {
        reading = false;
        if (invalidated) { invalidated = false; void refresh(); }
      }
    }

    const finish = (subscription: { dispose(): void | Promise<void> }) => {
      void Promise.resolve().then(() => subscription.dispose()).catch(error => {
        if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'This discussion observation could not be closed.');
      });
    };
    if (input.watchDiscussion) {
      void input.watchDiscussion(discussionId, () => { void refresh(); }, { signal }).then(subscription => {
        if (active()) dispose = () => finish(subscription);
        else finish(subscription);
      }).catch(error => {
        if (active()) input.onStatus(error instanceof Error ? error.message : 'This discussion could not be watched.');
      }).then(refresh);
    } else {
      void refresh();
    }
    return () => { lifetime.abort(); void dispose?.(); };
  }
  function loadMoreDiscussions() { if (cursor) void loadDiscussions(); }
  function resolveThread(discussionId: string) {
    void input.executeAction('discussion.archive', { discussionId }, options).then(() => {
      if (!root || input.signal.aborted) return;
      discussions.delete(discussionId);
      if (selectedThread?.discussion.discussionId === discussionId) {
        selectedThread = undefined;
        input.onProposalThread?.(null);
      }
      projected = undefined;
      render();
    }).catch(error => input.onStatus(error instanceof Error ? error.message : 'The discussion could not be resolved.'));
  }

  let disposePresence: (() => void) | null = null;
  if (input.watchPresence && !input.frozenPreview) {
    void input.watchPresence({ kind: 'artifact', artifactId: ref.artifactId }, (snapshot) => {
      if (root && !input.signal.aborted) presence.set(designPresenceViewers(snapshot, input.selfAccountId ?? null));
    }, { signal: observationSignal }).then((subscription) => {
      const dispose = () => ('dispose' in subscription ? subscription.dispose() : (subscription as Disposable)[Symbol.dispose]());
      if (!root) dispose();
      else disposePresence = dispose;
    }, (error: unknown) => {
      if (root && !observationSignal.aborted) input.onStatus(error instanceof Error ? error.message : 'Who is here could not be shown.');
    });
  }

  /** A layer of a frame, pinned to the exact revision it was seen at (`CanvasNodeRefV1`). */
  function nodeRef(target: Readonly<{ frameId: string; nodeId: string }>) {
    const frame = work.frames[target.frameId];
    return {
      v: 1, ref, baseRevision: revision, frameId: target.frameId, frameRevision: frame?.frameRevision ?? 1, nodeId: target.nodeId,
      ...(frame?.viewportId ? { viewportId: frame.viewportId } : {}), ...(frame?.modeId ? { modeId: frame.modeId } : {}),
    };
  }
  function applyPostedMessage(result: unknown) {
    const post = DiscussionPostResultV1Schema.parse(result);
    if (post.serverId !== ref.serverId) return;
    const discussion = discussions.get(post.message.discussionId);
    if (!discussion) return;
    discussion.messages.set(post.message.id, projectDesignDiscussionMessage(post.message));
    // Only extend a covered window when the acknowledgement is the next sequence.
    if (discussion.throughSeq !== undefined && post.message.seq === discussion.throughSeq + 1) discussion.throughSeq = post.message.seq;
    projectDiscussion(discussion);
  }
  function comment(actionId: string, target: Readonly<{ frameId: string; nodeId: string }>, text: string, parent: unknown, extra: Record<string, JsonValue>) {
    const content = { v: 1, parts: [{ t: 'text', text }] };
    return input.executeAction(actionId, {
      target: nodeRef(target), localId: globalThis.crypto.randomUUID(), content, ...(parent ? { parentMessageRef: parent as JsonValue } : {}), ...extra,
    } as unknown as JsonValue, options).then(result => {
      if (!root || input.signal.aborted || isPluginActionApprovalRequestCreated(result)) return;
      const created = parent ? undefined : DiscussionCreateResultV1Schema.parse(result);
      if (created) {
        if (created.serverId !== ref.serverId) return;
        addDiscussion(created.firstMessage);
      } else applyPostedMessage(result);
      input.onStatus('');
      render();
      return created?.firstMessage.messageRef;
    }).catch((error: unknown) => {
      if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'The comment was not posted.');
    });
  }
  async function askAgent(target: { frameId: string; nodeId: string }, text: string, parent: unknown) {
    if (!input.sessionId) return;
    const created = !parent && text ? await comment(DESIGN_ACTION_IDS.commentsReply, target, text, null, {}) : undefined;
    const committedParent = parent ?? created;
    if (committedParent && root && !input.signal.aborted) {
      await comment(DESIGN_ACTION_IDS.commentsAskAgent, target, parent && text ? text : 'Please look at this.',
        committedParent, { sessionId: input.sessionId });
    }
    return created?.discussion.discussionId;
  }

  function mix(parts: readonly DesignMixPart[], prompt: string) {
    const pinned = { ref, revision };
    if (input.applyMix) {
      void input.applyMix(work, pinned, parts, prompt).catch(error => input.onStatus(error instanceof Error ? error.message : 'The Design mix could not be applied.'));
      return;
    }
    const applied = designMixApplyInput(work, pinned, parts, prompt, {
      ...(selectedThread ? { proposal: { parentMessageRef: selectedThread, localId: globalThis.crypto.randomUUID() } } : {}),
    });
    if (!applied) {
      input.onStatus('Pick parts from at least two variants to mix them.');
      return;
    }
    enqueue(async () => {
      const result = await input.executeAction(DESIGN_ACTION_IDS.mixApply, applied as unknown as JsonValue, options);
      if (!root || input.signal.aborted || isPluginActionApprovalRequestCreated(result)) return;
      if (isRecord(result) && result.kind === 'proposed') {
        applyPostedMessage(result.result);
        input.onStatus('The mix was proposed in the Design discussion.');
      } else await reopen();
    });
  }

  function decideProposal(proposalRef: unknown, decision: 'accept' | 'decline') {
    const action = CanvasEditDecisionInputV1Schema.parse(decision === 'accept' ? { decision, proposalRef, expectedRevision: revision } : { decision, proposalRef });
    async function applyDecision() {
      const result = await input.executeAction(DESIGN_ACTION_IDS.proposalsDecide, action, options);
      if (!root || input.signal.aborted || isPluginActionApprovalRequestCreated(result)) return;
      const { proposalRef, docEditProposalDispositionV1 } = DocEditDecisionResultV1Schema.parse(result);
      const discussion = discussions.get(proposalRef.discussion.discussionId);
      const message = discussion?.messages.get(proposalRef.messageId);
      if (!discussion || !message) return docEditProposalDispositionV1;
      discussion.messages.set(message.row.id, { ...message, row: { ...message.row, docEditProposalDispositionV1 } });
      projectDiscussion(discussion);
      return docEditProposalDispositionV1;
    }
    if (decision === 'accept') enqueue(async () => {
      const disposition = await applyDecision();
      if (disposition?.state === 'accepted') await reopen();
    });
    else void applyDecision().then(disposition => { if (disposition) render(); }).catch(error => {
      if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'The proposal could not be decided.');
    });
  }

  async function publishPreview() {
    const result = await input.executeAction(DESIGN_ACTION_IDS.previewPublish, { ref, expectedRevision: revision }, options);
    if (isPluginActionApprovalRequestCreated(result)) return;
    if (!isRecord(result) || !isRecord(result.ref) || result.ref.serverId !== ref.serverId || typeof result.ref.artifactId !== 'string'
      || result.ref.artifactId === ref.artifactId) throw new Error('The frozen Design preview could not be published.');
    if (root && !input.signal.aborted) await input.openShare?.(result.ref.artifactId);
  }

  /** How this viewer can share: decided once from what the page offers, drawn by the editor's Share menu. */
  const reportShare = (operation: () => Promise<void>) => () => {
    void operation().catch(error => {
      if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'Sharing could not be opened.');
    });
  };
  const shareChoices: DesignShareChoice[] = [
    ...(input.openWorkShare ? [{ id: 'work', label: 'Share Work', icon: 'users' as const,
      description: 'Invite people to view or edit this live Work.', onSelect: reportShare(input.openWorkShare) }] : []),
    ...(input.openShare ? [{ id: 'preview', label: 'Publish frozen preview', icon: 'link' as const,
      description: 'A read-only link pinned to this version.', onSelect: reportShare(publishPreview) }] : []),
  ];

  /** A scene write that waits for approval is not a failure: say so, and the reopened Work shows what landed. */
  function awaitingApproval(result: unknown, what: string) {
    if (!isPluginActionApprovalRequestCreated(result)) return false;
    input.onStatus(`Approve the request to finish adding the ${what}.`);
    return true;
  }

  async function createPage(snapshot: DesignWorkV1) {
    const pageId = globalThis.crypto.randomUUID();
    const result = await input.executeAction(DESIGN_ACTION_IDS.pages, {
      ref, expectedRevision: revision, roots: [...snapshot.roots, pageId],
      nodes: { ...snapshot.nodes, [pageId]: { kind: 'screen', title: `Page ${snapshot.roots.length + 1}`, children: [] } },
    }, options);
    if (awaitingApproval(result, 'page')) return null;
    revision = readRevision(result);
    return pageId;
  }

  /** One page through the write queue; resolves with it once the reopened Work shows it (the editor opens it). */
  function addPage() {
    let pageId: string | undefined;
    return enqueue(async snapshot => {
      pageId = await createPage(snapshot) ?? undefined;
      await reopen();
    }).then(() => (pageId && work.nodes[pageId] ? pageId : undefined));
  }

  /** A frame on a page (the Work's first page is made first when it has none), optionally seeded with layers. */
  function createFrame(pageId: string | null, layerTree?: DesignLayerTreeV1) {
    const frameId = globalThis.crypto.randomUUID();
    return enqueue(async snapshot => {
      const parentId = pageId !== null && snapshot.nodes[pageId] ? pageId : await createPage(snapshot);
      if (parentId === null) return reopen();
      const result = await input.executeAction(DESIGN_ACTION_IDS.frame, {
        ref, expectedRevision: revision, frame: { frameId, layerTree: layerTree ?? { roots: [], nodes: {} }, stylesheet: '', styles: {} },
        title: `Frame ${Object.keys(snapshot.frames).length + 1}`, parentId,
      } as unknown as JsonValue, options);
      awaitingApproval(result, 'frame');
      await reopen();
    }).then(() => (work.frames[frameId] ? frameId : undefined));
  }

  function addViewport() {
    enqueue(async snapshot => {
      // The same next-width decision the editor's Add viewport label reads; the personal overlay is never persisted.
      const viewports = designNextViewports(snapshot, breakpointProjection && { ...breakpointProjection, personalBreakpoints: [] });
      await input.executeAction(DESIGN_ACTION_IDS.viewports, { ref, expectedRevision: revision, viewports }, options);
      await reopen();
    });
  }

  function present(placements: readonly DesignFramePlacement[], modeId: string | null) {
    if (!input.mountedRender || !root || input.signal.aborted || writes > 0 || !committed) return;
    const snapshot = committed;
    input.mountedRender.publish(snapshot, placements.flatMap(({ frameId, viewport }) => {
      const frame = snapshot.frames[frameId];
      return frame ? [{ ref, revision, frameId, frameRevision: frame.frameRevision, viewportId: viewport.id,
        modeId: modeId ?? DEFAULT_DESIGN_RENDER_MODE }] : [];
    }), media && fonts ? { resolveAsset, fonts, assets: media.assets, fontFaces: media.fontFaces } : undefined, breakpointProjection);
  }

  async function importFigma(file: File) {
    const placement = input.figmaImport;
    if (!placement) return;
    try {
      input.onStatus('Importing Figma…');
      const source: JsonValue = file.name.toLowerCase().endsWith('.fig')
        ? { kind: 'fig-file', base64: encodeBase64(new Uint8Array(await file.arrayBuffer())) }
        : { kind: 'figma-rest-json', text: await file.text() };
      input.signal.throwIfAborted();
      const { projectKey, projectSourceId } = placement;
      const result = await input.executeAction(DESIGN_ACTION_IDS.importFigma, { source,
        ...(projectKey ? { projectKey } : {}), ...(projectSourceId ? { projectSourceId } : {}),
      }, options);
      input.signal.throwIfAborted();
      if (!isRecord(result) || typeof result.artifactId !== 'string' || !Array.isArray(result.diagnostics)) {
        throw new Error('The imported Design work could not be opened.');
      }
      await placement.onImported(result.artifactId, result.diagnostics);
    } catch (error) {
      if (!input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'The Figma file could not be imported.');
    }
  }

  const readCode: Parameters<typeof DesignCanvasEditor>[0]['readCode'] = async (frameId, format, modeId, viewportId, nodeId) => {
    const frameFormat = DESIGN_CODE_EXPORT_FORMATS.some(candidate => candidate === format);
    const result = await input.executeAction(
      frameFormat ? DESIGN_ACTION_IDS.exportCode : DESIGN_ACTION_IDS.exportTokens,
      {
        ref, format, ...(input.readOnly ? { revision } : {}),
        ...(frameFormat ? { frameId, ...(modeId ? { modeId } : {}), ...(viewportId ? { viewportId } : {}), ...(nodeId ? { nodeId } : {}) } : {}),
      },
      options,
    );
    if (!isRecord(result) || typeof result.code !== 'string') throw new Error('The export could not be generated.');
    return result.code;
  };

  const history: DesignHistoryActions = {
    async list(signal) {
      const current = revision;
      const result = await input.executeAction('artifact.revisions.list', { artifactId: ref.artifactId, projection: 'headers' },
        { signal: AbortSignal.any([options.signal, signal]) });
      if (!isRecord(result) || !Array.isArray(result.revisions)) throw new Error('Design version history is unavailable.');
      const versions = result.revisions.flatMap(row =>
        isRecord(row) && typeof row.bodyVersion === 'number' && row.bodyVersion < current.bodyVersion ? [row.bodyVersion] : []);
      return { current, versions };
    },
    async read(selected) {
      const result = await input.executeAction(DESIGN_ACTION_IDS.read, { ref, revision: selected }, options);
      if (!isRecord(result) || !isRecord(result.header)) throw new Error('This Design version is unavailable.');
      const snapshot = DesignWorkV1Schema.parse(result.work);
      return { title: typeof result.header.title === 'string' ? result.header.title : input.opened.title,
        frames: Object.keys(snapshot.frames).length };
    },
    async restore(expectedRevision, bodyVersion) {
      let restored = false;
      await enqueue(async () => {
        const result = await input.executeAction(DESIGN_ACTION_IDS.restore, { ref, expectedRevision, bodyVersion }, options);
        if (isPluginActionApprovalRequestCreated(result)) return;
        readRevision(result);
        await reopen();
        restored = true;
      });
      return restored;
    },
  };

  function render() {
    if (displayBasis !== work) {
      displayBasis = work;
      displayWork = designWorkWithEffectiveViewports(work, breakpointProjection);
    }
    if (!projected) {
      const projection = Array.from(discussions.values(), discussion => discussion.projection);
      projected = { comments: projection.flatMap(item => item.thread ? [item.thread] : []), proposals: projection.flatMap(item => item.proposals) };
    }
    const body = (
      <DesignDiscussionDemand.Provider value={cursor && !loadingPage ? pagedDiscussionDemand : discussionDemand}>
        <DesignMixDraftObserver.Provider value={input.onMixDraft ?? null}>
          <DesignCanvasEditor
            work={displayWork}
            {...input.editorOptions}
            {...(input.appearance ? { appearance: input.appearance } : {})}
            title={title}
            {...(canEdit && !input.readOnly ? { place: {
              projectKey,
              listProjects: (signal: AbortSignal) => listDesignProjects(input.executeAction, input.serverId, signal),
              onRename: (next: string) => updateWork({ title: next }),
              onPlace: (project: DesignProjectChoice | null) => updateWork(project
                ? { projectKey: project.projectKey, ...(project.sourceId ? { projectSourceId: project.sourceId } : {}) }
                : { projectKey: null }),
            } } : {})}
            chrome={input.chrome}
            preferences={safeLocalStorage()}
            resolveAsset={resolveAsset}
            fonts={fonts}
            {...(input.mountedRender ? { onPresentedFrames: present } : {})}
            onEdit={edit}
            onEditError={input.onStatus}
            readCode={readCode}
            {...(input.figmaImport && !input.readOnly ? { onImportFigma: (file: File) => { void importFigma(file); } } : {})}
            exportRevision={revision.bodyVersion}
            {...(input.frozenPreview ? { frozenPreview: { revision: revision.bodyVersion } } : {})}
            comments={projected.comments}
            proposals={projected.proposals}
            {...(shareChoices.length ? { share: shareChoices } : {})}
            canEdit={editable()}
            {...(editable() ? {
              history,
              canUndo: Boolean(layerHistory.peek('undo')),
              canRedo: Boolean(layerHistory.peek('redo')),
              onUndo: () => replay('undo'),
              onRedo: () => replay('redo'),
              onInsertImage: insertImage,
              onDecideProposal: (proposal: Parameters<NonNullable<Parameters<typeof DesignCanvasEditor>[0]['onDecideProposal']>>[0], decision: 'accept' | 'decline') =>
                decideProposal(proposal.ref, decision),
              onCreatePage: addPage,
              onCreateFrame: createFrame,
              onAddViewport: addViewport,
              onSetTokens: (modeId: string, tokens: Readonly<Record<string, string>>) => enqueue(async () => {
                await input.executeAction(DESIGN_ACTION_IDS.setTokens, { ref, expectedRevision: revision, modeId, tokens: { ...tokens } }, options);
                await reopen();
              }),
            } : {})}
            onResolveThread={resolveThread}
            onComment={(target, text, parent) => comment(DESIGN_ACTION_IDS.commentsReply, target, text, parent, {})}
            {...(input.sessionId ? { onAskAgent: askAgent } : {})}
            onMix={mix}
          />
        </DesignMixDraftObserver.Provider>
      </DesignDiscussionDemand.Provider>
    );
    root?.render(<DesignPresenceSource.Provider value={presence}>{body}</DesignPresenceSource.Provider>);
  }

  function readRevision(result: unknown) {
    return ArtifactRevisionV1Schema.parse(isRecord(result) ? result.revision : undefined);
  }

  async function reopen(error?: unknown, accepted?: { frameId: string; frameRevision: number }) {
    const previous = committed;
    committed = undefined;
    function accept(snapshot: DesignWorkV1) {
      const confirmed = accepted && snapshot.frames[accepted.frameId]?.frameRevision === accepted.frameRevision;
      layerHistory.invalidate(entry => designHistoryOverlaps(entry, previous, snapshot, confirmed ? accepted.frameId : undefined));
      committed = snapshot;
    }
    if (!root || input.signal.aborted) return;
    if (error)
      input.onStatus(
        error instanceof Error ? error.message : 'The edit was not saved.',
      );
    if (input.reopen) {
      const opened = await input.reopen();
      if (!root || input.signal.aborted) return;
      accept(opened.work);
      revision = opened.revision;
      media = opened.media;
      breakpointProjection = opened.breakpointProjection;
      title = opened.title;
      projectKey = opened.projectKey;
      displayBasis = undefined;
      canEdit = opened.canEdit ?? canEdit;
      releaseImages();
      fonts = readFonts();
      return;
    }
    const result = await input.executeAction(
      DESIGN_ACTION_IDS.read,
      { ref },
      options,
    );
    if (!isRecord(result)) return;
    const snapshot = DesignWorkV1Schema.parse(result.work);
    revision = readRevision(result);
    accept(snapshot);
    if (isRecord(result.header)) {
      if (typeof result.header.title === 'string') title = result.header.title;
      projectKey = typeof result.header.projectKey === 'string' ? result.header.projectKey : undefined;
    }
  }

  /** Name and Project are header facts of the Work: one `work/update` through the same write queue as every edit. */
  function updateWork(patch: Readonly<{ title?: string; projectKey?: string | null; projectSourceId?: string }>) {
    if (patch.title !== undefined) title = patch.title;
    if (patch.projectKey !== undefined) projectKey = patch.projectKey ?? undefined;
    render();
    enqueue(async () => {
      const result = await input.executeAction(DESIGN_ACTION_IDS.update, { ref, expectedRevision: revision, ...patch }, options);
      if (isPluginActionApprovalRequestCreated(result)) {
        input.onStatus('Approve the request to finish updating this design.');
        return reopen();
      }
      revision = readRevision(result);
    });
  }

  function enqueue(write: (snapshot: DesignWorkV1) => Promise<void>) {
    input.mountedRender?.retire();
    writes++;
    pending = pending.then(async () => {
      if (!root || input.signal.aborted) return;
      if (!committed) await reopen();
      if (committed) await write(committed);
    }).catch(reopen).catch(error => {
      if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'The work could not be reopened.');
    }).finally(() => {
      writes--;
      if (writes === 0 && committed) {
        work = committed;
        if (projectedWork !== work || projectedBodyVersion !== revision.bodyVersion) {
          projectedWork = work;
          projectedBodyVersion = revision.bodyVersion;
          for (const discussion of discussions.values()) projectDiscussion(discussion);
        }
        render();
      }
    });
    return pending;
  }

  async function writeLayers(snapshot: DesignWorkV1, frameId: string, expectedFrameRevision: number,
    operations: DesignLayerEditV1[], replaying?: { direction: DesignHistoryDirection; entry: DesignLayerHistoryEntry },
    optimistic?: DesignWorkV1) {
    if (!editable()) return false;
    try {
      const result = await input.executeAction(DESIGN_ACTION_IDS.edit, {
        ref, expectedRevision: revision, frameId, expectedFrameRevision,
        mutationId: globalThis.crypto.randomUUID(), operations: operations as unknown as JsonValue,
      }, options);
      if (!root || input.signal.aborted) return false;
      if (awaitingApproval(result, 'layer edit')) {
        await reopen();
        return false;
      }
      if (!isRecord(result) || typeof result.frameRevision !== 'number') throw new Error('The saved layer edit could not be read.');
      const nextRevision = readRevision(result);
      if (result.rebased === false) {
        committed = optimistic ?? editDesignWorkLayers(snapshot, frameId, operations, nextRevision.bodyVersion).work;
        revision = nextRevision;
      } else {
        await reopen(undefined, { frameId, frameRevision: result.frameRevision });
        if (committed?.frames[frameId]?.frameRevision !== result.frameRevision) return false;
      }
      // Only the acknowledged inverse is replayable, including IDs materialized by the Action.
      const inverse = DesignLayerEditV1Schema.array().safeParse(isRecord(result.result) ? result.result.inverse : undefined);
      if (inverse.success && inverse.data.length) {
        layerHistory.record({ frameId, inverse: inverse.data }, replaying);
      } else {
        layerHistory.invalidate(entry => entry.frameId === frameId);
      }
      input.onStatus('');
      return true;
    } catch (error) {
      layerHistory.invalidate(entry => entry.frameId === frameId);
      throw error;
    }
  }

  function edit(frameId: string, operations: DesignLayerEditV1[]) {
    const frame = work.frames[frameId];
    if (!frame || !editable()) return;
    const draftBasis = work;
    const draftVersion = revision.bodyVersion + 1;
    let local: DesignWorkV1;
    try {
      local = editDesignWorkLayers(draftBasis, frameId, operations, draftVersion).work;
    } catch (error) {
      input.onStatus(error instanceof Error ? error.message : 'The edit is invalid.');
      return;
    }
    enqueue(async snapshot => {
      if (!snapshot.frames[frameId]) return reopen();
      const optimistic = snapshot === draftBasis && revision.bodyVersion + 1 === draftVersion ? local : undefined;
      await writeLayers(snapshot, frameId, frame.frameRevision, operations, undefined, optimistic);
    });
    work = local;
    render();
  }

  function replay(direction: DesignHistoryDirection) {
    if (!editable() || !layerHistory.peek(direction)) return;
    return enqueue(async snapshot => {
      const entry = layerHistory.peek(direction);
      if (!entry || !editable()) return;
      const frame = snapshot.frames[entry.frameId];
      if (!frame) return reopen();
      await writeLayers(snapshot, entry.frameId, frame.frameRevision, entry.inverse, { direction, entry });
    });
  }

  async function insertImage(file: File, target?: DesignLayerInsertTarget): Promise<readonly string[] | undefined> {
    if (!editable()) return;
    const frameId = target?.frameId ?? Object.keys(work.frames)[0];
    if (!frameId) {
      input.onStatus('Open a frame to insert an image.');
      return;
    }
    let inserted: readonly string[] | undefined;
    try {
      const mime = file.type;
      if (mime !== 'image/png' && mime !== 'image/jpeg' && mime !== 'image/webp' && mime !== 'image/svg+xml') {
        throw new Error('Choose a PNG, JPEG, WebP, or SVG image.');
      }
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!root || input.signal.aborted) return;
      let layerTree: DesignLayerTreeV1;
      const raster = mime !== 'image/svg+xml';
      const asset = raster ? createDesignPackageAssetV1(mime, bytes) : undefined;
      if (asset) {
        if (!isStudioRasterImage(mime, bytes)) throw new Error('The image does not match its file type.');
        const id = globalThis.crypto.randomUUID();
        layerTree = { roots: [id], nodes: { [id]: {
          kind: 'element', namespace: 'html', tag: 'img', children: [], attributes: { alt: file.name }, styles: {}, assetId: asset.assetId,
        } } };
      } else {
        layerTree = importDesignHtml(new TextDecoder('utf-8', { fatal: true }).decode(bytes), { rejectUnsafe: true });
        const content = layerTree.roots.filter(id => {
          const node = layerTree.nodes[id]!;
          return node.kind !== 'text' || node.text.trim();
        });
        const [svg] = content;
        const node = svg ? layerTree.nodes[svg] : undefined;
        if (!svg || node?.kind !== 'element' || node.namespace !== 'svg' || node.tag !== 'svg' || content.length !== 1) {
          throw new Error('Choose a safe SVG image.');
        }
        for (const id of layerTree.roots) if (id !== svg) delete layerTree.nodes[id];
        layerTree.roots = [svg];
      }
      const operations: DesignLayerEditV1[] = [{ op: 'insert_layers', parentId: target?.parentId ?? null, layerTree }];
      await enqueue(async snapshot => {
        if (!editable()) return;
        const frame = snapshot.frames[frameId];
        if (!frame) throw new Error('The selected frame is missing.');
        // Verify the tree insertion before retaining binary media in the Work.
        editDesignWorkLayers(snapshot, frameId, operations, revision.bodyVersion + 1);
        const withAsset = asset && !snapshot.assets.includes(asset.assetId)
          ? await storeImageAsset(snapshot, asset) : snapshot;
        if (withAsset && await writeLayers(withAsset, frameId, frame.frameRevision, operations)) inserted = layerTree.roots;
      });
    } catch (error) {
      if (root && !input.signal.aborted) input.onStatus(error instanceof Error ? error.message : 'The image could not be inserted.');
    }
    return inserted;
  }

  async function storeImageAsset(snapshot: DesignWorkV1, asset: ReturnType<typeof createDesignPackageAssetV1>) {
    const binary = input.binary;
    if (!binary) throw new Error('Image transfer is unavailable on this Design surface.');
    // The host binds a staged upload to the Artifact revision opened in this guest.
    const opened = await input.executeAction('artifact.get', { artifactId: ref.artifactId }, options);
    const artifact = ArtifactDocumentV1Schema.parse(isRecord(opened) ? opened.artifact : undefined);
    const expectedRevision = artifact.revision;
    if (artifact.artifactId !== ref.artifactId || artifact.header.kind !== DESIGN_WORK_ARTIFACT_KIND_V1 || expectedRevision.bodyVersion !== revision.bodyVersion ||
        expectedRevision.headerVersion !== revision.headerVersion) throw new Error('The Design work changed. Open the latest version to continue.');
    if (media) void binary.releaseRead({ artifactId: ref.artifactId, revision: expectedRevision }).catch(() => undefined);
    const merged = mergeDesignWorkMedia(snapshot, media, { assets: [asset], faces: [] });
    const { bytes, snapshot: withAsset } = merged;
    const result = await binary.withStagedUpload({ artifactId: ref.artifactId, expectedRevision, bytes, mime: DESIGN_PACKAGE_MIME_V1 },
      uploadHandle => input.executeAction('artifact.update', {
        artifactId: ref.artifactId, expectedRevision, header: artifact.header, uploadHandle,
      }, options), options);
    if (awaitingApproval(result, 'image')) return undefined;
    revision = readRevision(result);
    media = { snapshot: JSON.stringify(withAsset), assets: merged.assets, fontFaces: merged.fontFaces,
      mimeByAssetId: new Map([...merged.assets].map(([id, asset]) => [id, asset.mime])) };
    committed = withAsset;
    return withAsset;
  }

  render();
  if (!input.frozenPreview) void loadDiscussions();
  return () => {
    observationLifetime.abort();
    disposePresence?.();
    disposePresence = null;
    input.mountedRender?.retire();
    root?.unmount();
    root = null;
    releaseImages();
  };
}

function isStudioRasterImage(mime: string, bytes: Uint8Array): boolean {
  const matches = (signature: readonly number[], offset = 0) => signature.every((byte, index) => bytes[index + offset] === byte);
  if (mime === 'image/png') return matches([137, 80, 78, 71, 13, 10, 26, 10]);
  if (mime === 'image/jpeg') return matches([255, 216, 255]);
  return mime === 'image/webp' && matches([82, 73, 70, 70]) && matches([87, 69, 66, 80], 8);
}

function safeLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
