import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { DiscussionCreateResultV1Schema, DiscussionPostResultV1Schema, isPluginActionApprovalRequestCreated,
  prepareCanvasDiscussionMutationV1, SESSION_INPUT_HANDOFF_ACTION_ID_V1, type CanvasDiscussionNoteV1 } from '@happier-dev/plugin-sdk/actions';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { ArtifactRevisionV1, CanvasNodeRefV1 } from '@happier-dev/plugin-sdk/resources';
import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import { FlowSheet } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';

import type { DesignRepoRef, DesignRepoSaveBasis } from '../actions/designRepoContracts.js';
import type { DesignWorkV1 } from '../artifacts/designWorkV1.js';
import { buildDesignCommentParts, DESIGN_COLLABORATION_CSS, DesignCommentPopover, designCommentInputText,
  type DesignCommentExpressionHost, type DesignCommentInput, type DesignCommentSubmissionResult, type DesignCommentThread, type DesignTellDrawing, type ReadDesignTellAgentName, designTellAgentNameReader } from './editor/designCollaboration.js';
import { DESIGN_EDITOR_CSS } from './editor/designEditorCss.js';
import { DesignIcon } from './editor/designIcons.js';
import { designFeedbackDraftKey, designFeedbackDraftTarget, designMarkupDraftKey, designPanelMarkupScene, readDesignMarkupDraft, reconcileDesignMarkupApproval, reconcileDesignMarkupHandoff, sameDesignMarkupDrawing, type DesignDraftDevice } from './editor/designMarkupDrafts.js';
import { captureDesignMarkup, observeDesignMarkupApproval, sendDesignMarkup, type SavedMarkupScene, type WaitForDesignMarkupApproval } from './editor/designMarkupHandoff.js';
import { designFramePlacements, designLayerName } from './editor/designWorkProjection.js';
import { DesignStylesheet } from './DesignStylesheet.js';
import { designMarkupApprovalInbox, errorMessage, failureText, isDesignCommentOutcomeUnknown, presentDesignHandoff, readDesignHandoff, type DesignHandoff, type PresentDesignFailure } from './designMessages.js';
import { designSelectionAttachment, designUiContext } from './designWorkIntents.js';
import { say } from './designText.js';

type ExecuteAction = (actionId: string, input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>;
type FeedbackTarget = Readonly<{ frameId: string; nodeId: string }>;
type RepoFeedbackTarget = FeedbackTarget & Readonly<{
  ref: DesignRepoRef; repoSaveBasis: DesignRepoSaveBasis; frameRevision: number; viewportId?: string; modeId?: string;
}>;

/** A layer of a frame, pinned to the exact revision it was seen at (`CanvasNodeRefV1`). */
export function designCanvasNodeRef(work: DesignWorkV1, basis: Readonly<{ ref: CanvasNodeRefV1['ref']; revision: ArtifactRevisionV1 }>,
  target: FeedbackTarget): CanvasNodeRefV1 {
  const frame = work.frames[target.frameId];
  return {
    v: 1, ref: basis.ref, baseRevision: basis.revision, frameId: target.frameId, frameRevision: frame?.frameRevision ?? 1, nodeId: target.nodeId,
    ...(frame?.viewportId ? { viewportId: frame.viewportId } : {}), ...(frame?.modeId ? { modeId: frame.modeId } : {}),
  };
}

/** Feedback for the agent through the Session's input handoff: sent to this Session, or opened as a draft in a new one. */
export async function tellDesignAgent(executeAction: ExecuteAction, feedback: Readonly<{
  serverId: string; sessionId?: string; title: string; work: DesignWorkV1; target: CanvasNodeRefV1 | RepoFeedbackTarget; note: string;
}>, { signal, host }: { signal: AbortSignal; host?: Parameters<typeof presentDesignHandoff>[0] }) {
  const { serverId, sessionId, title, work, target, note } = feedback;
  const tellSession = sessionId ? { serverId, sessionId } : undefined;
  const frame = work.frames[target.frameId];
  const location = frame ? designLayerName(frame, target.nodeId) : say('plugins.design.ui.canvas', 'Canvas');
  const artifact = 'baseRevision' in target;
  const selection = {
    ref: target.ref,
    ...(artifact ? { expectedRevision: target.baseRevision } : { repoSaveBasis: target.repoSaveBasis }),
    frameId: target.frameId, expectedFrameRevision: target.frameRevision, nodeIds: [target.nodeId],
    ...(target.viewportId ? { viewportId: target.viewportId } : {}), ...(target.modeId ? { modeId: target.modeId } : {}),
  };
  const handoff = await presentDesignHandoff(host, readDesignHandoff(await executeAction(SESSION_INPUT_HANDOFF_ACTION_ID_V1, {
    v: 1,
    ...(tellSession
      ? { sessionChoice: { kind: 'existing', session: { selector: 'sessions', addresses: [tellSession] } }, delivery: 'send' }
      : { sessionChoice: { kind: 'new' }, newSession: { kind: 'new', seed: { currentUiContext: designUiContext({
          title, reference: target.ref, revision: artifact ? target.baseRevision.bodyVersion : target.repoSaveBasis,
          detail: artifact ? { target } : selection }) } }, delivery: 'compose' }),
    input: { text: `Feedback on "${title}", ${location}: ${note}`,
      ...(sessionId || !artifact ? { attachments: [designSelectionAttachment(selection)] } : {}) },
    idempotencyKey: `design-feedback:${globalThis.crypto.randomUUID()}`,
  }, { signal })), signal);
  return { accepted: handoff.delivered && (handoff.newDraftOpened === true || handoff.sendResult !== undefined), handoff, tellSession };
}

/** One comment, prepared once per draft so that posting it again is the same comment. */
export function prepareDesignComment(target: CanvasDiscussionNoteV1['target'], draft: DesignCommentInput, parent: unknown,
  serverId: string, localId: string, itemEncryptionMode?: 'plain' | 'e2ee',
  publicReview?: CanvasDiscussionNoteV1['content']['publicReview']): ReturnType<typeof prepareCanvasDiscussionMutationV1> {
  return prepareCanvasDiscussionMutationV1({
    target, localId,
    content: { v: 1, parts: buildDesignCommentParts(draft, localId), ...(publicReview ? { publicReview } : {}) },
    ...(parent ? { parentMessageRef: parent } : itemEncryptionMode ? { expectedItemEncryptionMode: itemEncryptionMode } : {}),
  }, serverId);
}

/** Posts a prepared comment: a new thread, a reply, or a request now waiting for approval. */
export async function postDesignComment(executeAction: ExecuteAction, action: ReturnType<typeof prepareDesignComment>, parent: unknown,
  options: { signal: AbortSignal }) {
  const result = await executeAction(action.actionId, projectNativeJsonValueForTransport(action.input), options);
  if (isPluginActionApprovalRequestCreated(result)) return { kind: 'approval' as const };
  return parent ? { kind: 'reply' as const, post: DiscussionPostResultV1Schema.parse(result) }
    : { kind: 'thread' as const, created: DiscussionCreateResultV1Schema.parse(result) };
}

/** The Work a card-wide note is about: the frame the card shows, at the revision it shows. */
export type DesignFeedbackSubject = Readonly<{
  ref: CanvasNodeRefV1['ref'];
  revision: ArtifactRevisionV1;
  frameId: string;
  title: string;
  work: DesignWorkV1;
  rasterMedia?: SavedMarkupScene['rasterMedia'];
  storageMode?: 'plain' | 'e2ee';
}>;

type AttachedDrawing = Readonly<{
  image: Awaited<ReturnType<typeof captureDesignMarkup>>;
  draft: Awaited<ReturnType<typeof readDesignMarkupDraft>>;
  device: DesignDraftDevice;
  scene: string;
  saveFailed?: boolean;
  approvalOutcome?: DesignHandoff;
}>;

function drawingLoadFailure(error: unknown) {
  return { error: errorMessage(error, say('plugins.design.ui.theMarkupCouldNotBe', 'The markup could not be sent.')) };
}

async function loadDrawing(
  subject: DesignFeedbackSubject, device: DesignDraftDevice, scene: string, draft: AttachedDrawing['draft'],
): Promise<AttachedDrawing | undefined> {
  if (!draft.strokes.length) return undefined;
  const { frameId, revision, work, title, rasterMedia } = subject;
  const image = await captureDesignMarkup(document, { work, title, revision: revision.bodyVersion, rasterMedia },
    designFramePlacements(work, frameId), draft.strokes, draft.view ?? { modeOverride: null });
  return { draft, image, device, scene };
}

/**
 * Feedback without a new round, from a transcript card: the canvas's own composer (`DesignCommentPopover`, its sheet
 * placement) in the host's flow sheet, about the whole frame. Tell the agent goes to this Session; Comment on design
 * pins a comment on the frame for everyone who can open the Work.
 */
export function DesignFeedbackSheet(props: Readonly<{
  presentation: Pick<RenderContext, 'hostApi' | 'surface'> & { expressionHost: DesignCommentExpressionHost };
  subject: DesignFeedbackSubject | undefined;
  waitForMarkupApproval?: WaitForDesignMarkupApproval;
  waitForHandoffApproval?: WaitForDesignMarkupApproval;
  sessionId: string;
  executeAction: ExecuteAction;
  presentFailure?: PresentDesignFailure;
  signal: AbortSignal;
  onPosted?(): void;
  onClose(): void;
}>) {
  const { subject, signal } = props;
  const { hostApi } = props.presentation;
  const [drawing, setDrawing] = useState<undefined | 'loading' | { error: string } | AttachedDrawing>(
    () => subject && typeof hostApi.deviceState === 'function' ? 'loading' : undefined,
  );
  useEffect(() => {
    if (!subject || typeof hostApi.deviceState !== 'function') return;
    let closed = false;
    const { frameId, ref, revision } = subject;
    const device = { request: hostApi.deviceState.bind(hostApi), key: designMarkupDraftKey(ref.serverId, 'artifact', ref.artifactId, revision) };
    const scene = designPanelMarkupScene(frameId);
    void readDesignMarkupDraft(device, scene)
      .then(draft => closed || signal.aborted ? undefined : loadDrawing(subject, device, scene, draft))
      .catch(drawingLoadFailure)
      .then(loaded => { if (!closed && !signal.aborted) setDrawing(loaded); });
    return () => { closed = true; };
  }, [hostApi, subject, signal]);

  const attached = drawing && drawing !== 'loading' && 'image' in drawing ? drawing : undefined;
  const receipt = attached?.draft.approvalPending;
  const submittedDraft = attached?.draft;
  const device = attached?.device;
  const scene = attached?.scene;
  const waitForMarkupApproval = props.waitForMarkupApproval;
  const waitForTellApproval = props.waitForHandoffApproval ?? waitForMarkupApproval;
  const observeTellApproval = useMemo((): TellApprovalObserver | undefined =>
    waitForTellApproval && ((approval, observer, sendSession) =>
      observeDesignMarkupApproval(waitForTellApproval, hostApi, approval, AbortSignal.any([signal, observer]), sendSession)),
  [hostApi, signal, waitForTellApproval]);
  useEffect(() => {
    if (!subject || !receipt || !submittedDraft || !device || !scene || !waitForMarkupApproval) return;
    const controller = new AbortController();
    const observer = AbortSignal.any([signal, controller.signal]);
    const updateDrawing = (update: (current: AttachedDrawing) => AttachedDrawing | { error: string } | undefined) => {
      if (observer.aborted) return;
      setDrawing(current => current && current !== 'loading' && 'image' in current
        && current.device === device && current.draft.approvalPending === receipt ? update(current) : current);
    };
    const reconcileDraft = async (draft: AttachedDrawing['draft'], approvalOutcome?: DesignHandoff, saveFailed?: boolean) => {
      if (!sameDesignMarkupDrawing(draft, submittedDraft)) {
        const loaded = await loadDrawing(subject, device, scene, draft).catch(drawingLoadFailure);
        updateDrawing(() => loaded);
        return;
      }
      updateDrawing(current => ({ ...current, draft, approvalOutcome, saveFailed: saveFailed ?? current.saveFailed }));
    };
    const observe = async () => {
      const result = await observeDesignMarkupApproval(waitForMarkupApproval, hostApi, receipt, observer);
      if (!result.settled) {
        updateDrawing(current => ({ ...current, approvalOutcome: { ...result.handoff, delivered: false,
          outcome: designMarkupApprovalInbox(result.handoff.outcome) } }));
        return;
      }
      const { draft, matched, saveFailed } = await reconcileDesignMarkupApproval(device, scene, receipt, result, observer);
      await reconcileDraft(draft, draft.approvalPending ? undefined : result.handoff, matched ? saveFailed : undefined);
    };
    void observe().catch(() => updateDrawing(current => ({ ...current,
      approvalOutcome: { delivered: false, outcome: designMarkupApprovalInbox() } })));
    return () => controller.abort();
  }, [device, hostApi, receipt, scene, signal, submittedDraft, subject, waitForMarkupApproval]);
  const frame = subject?.work.frames[subject.frameId];
  const rootId = frame?.layerTree.roots[0];
  if (!subject || !frame || !rootId) return null;
  const target = designCanvasNodeRef(subject.work, subject, { frameId: subject.frameId, nodeId: rootId });
  const where = subject.title.trim() || say('plugin.design.name', 'Design');
  const removeDrawing = () => setDrawing(undefined);
  const tellDrawing: DesignTellDrawing | undefined = drawing === 'loading' ? { kind: 'loading' }
    : drawing && ('image' in drawing
      ? { kind: 'ready', pngBase64: drawing.image.pngBase64, note: drawing.draft.note,
        waitingForApproval: Boolean(drawing.draft.approvalPending), saveFailed: drawing.saveFailed,
        approvalOutcome: drawing.approvalOutcome, onRemove: removeDrawing }
      : { kind: 'failed', message: drawing.error, onRemove: removeDrawing });
  async function tell(draft: DesignCommentInput): Promise<DesignCommentSubmissionResult> {
    const note = designCommentInputText(draft).trim();
    if (!subject) return { accepted: false };
    if (attached) {
      const drawing = attached;
      if (drawing.approvalOutcome) setDrawing({ ...drawing, approvalOutcome: undefined });
      let latest: typeof drawing.draft;
      try {
        latest = await readDesignMarkupDraft(drawing.device, drawing.scene);
      } catch (error) {
        const handoff = { delivered: false,
          outcome: errorMessage(error, say('plugins.design.ui.theMarkupCouldNotBe', 'The markup could not be sent.')) };
        setDrawing({ ...drawing, approvalOutcome: handoff });
        return { accepted: false, handoff };
      }
      if (latest.approvalPending) {
        setDrawing({ ...drawing, draft: { ...drawing.draft, approvalPending: latest.approvalPending }, approvalOutcome: undefined });
        return { accepted: false, handoff: readDesignHandoff(latest.approvalPending) };
      }
      const handoff = await sendDesignMarkup(props.executeAction, hostApi, {
        title: where, artifactId: subject.ref.artifactId, reference: { ...subject.ref, kind: 'artifact' },
        note: [drawing.draft.note.trim(), note].filter(Boolean).join('\n\n'), strokes: drawing.draft.strokes, image: drawing.image,
        redesignSessionId: props.sessionId,
      }, signal, props.presentFailure);
      const { draft: current, matched, saveFailed } = await reconcileDesignMarkupHandoff(drawing.device, drawing.scene, drawing.draft, handoff, latest);
      if (!matched) {
        setDrawing(sameDesignMarkupDrawing(current, drawing.draft)
          ? { ...drawing, draft: current, approvalOutcome: undefined }
          : await loadDrawing(subject, drawing.device, drawing.scene, current).catch(drawingLoadFailure));
        return { accepted: false };
      }
      setDrawing({ ...drawing, draft: current, approvalOutcome: current.approvalPending ? undefined : handoff, saveFailed });
      return { accepted: false, handoff };
    }
    if (!note) return { accepted: false };
    try {
      return await tellDesignAgent(props.executeAction, { serverId: subject.ref.serverId, sessionId: props.sessionId,
        title: where, work: subject.work, target, note }, { signal, host: hostApi });
    } catch (error) {
      return { accepted: false, handoff: { delivered: false,
        outcome: await failureText(error, say('plugins.design.ui.theFeedbackWasNotSent', 'The feedback was not sent.'), props.presentFailure, signal) } };
    }
  }
  return <DesignCommentSheet presentation={props.presentation} where={where} target={target}
    itemEncryptionMode={subject.storageMode} executeAction={props.executeAction} signal={signal}
    presentFailure={props.presentFailure} tellDrawing={tellDrawing} onTellAgent={tell} readTellAgentName={designTellAgentNameReader(hostApi, props.sessionId)}
    observeTellApproval={observeTellApproval} onPosted={props.onPosted} onClose={props.onClose} />;
}

type FeedbackPresentation = Pick<RenderContext, 'hostApi' | 'surface'> & { expressionHost: DesignCommentExpressionHost };

export function DesignFeedbackFlowSheet(props: Readonly<{
  presentation: FeedbackPresentation;
  title: string;
  onClose(): void;
  children: ReactNode;
}>) {
  return (
    <PluginUiProvider hostApi={props.presentation.hostApi} context={props.presentation.surface}>
      <FlowSheet open onOpenChange={open => { if (!open) props.onClose(); }} title={props.title}>
        <div className="dce">
          <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_COLLABORATION_CSS} />
          {props.children}
        </div>
      </FlowSheet>
    </PluginUiProvider>
  );
}

type TellApprovalObserver = ComponentProps<typeof DesignCommentPopover>['observeTellApproval'];

type CommittedComment = Exclude<Awaited<ReturnType<typeof postDesignComment>>, { kind: 'approval' }>;

type DesignCommentComposerProps = Readonly<{
  presentation: FeedbackPresentation;
  where: string;
  target: CanvasDiscussionNoteV1['target'];
  itemEncryptionMode?: 'plain' | 'e2ee';
  executeAction: ExecuteAction;
  presentFailure?: PresentDesignFailure;
  signal: AbortSignal;
  tellDrawing?: DesignTellDrawing;
  onTellAgent?(draft: DesignCommentInput): Promise<DesignCommentSubmissionResult>;
  readTellAgentName?: ReadDesignTellAgentName | undefined;
  observeTellApproval?: TellApprovalObserver;
  onCommitted?(result: CommittedComment): void;
  canComment?: boolean;
  thread?: DesignCommentThread | null;
  focusedMessageId?: string;
  onThreadCreated?(threadId: string): void;
  onCommentSettled?(): void;
  onClose(): void;
}>;

export function DesignCommentSheet(props: DesignCommentComposerProps & { onPosted?(): void }) {
  return <DesignFeedbackFlowSheet presentation={props.presentation}
    title={say('plugins.design.ui.feedbackOn', 'Feedback on {where}', { where: props.where })} onClose={props.onClose}>
    <DesignCommentComposer {...props} onCommitted={props.onPosted} onCommentSettled={props.onClose} />
  </DesignFeedbackFlowSheet>;
}

export function DesignCommentComposer(props: DesignCommentComposerProps) {
  const { target, where, signal, thread } = props;
  const { hostApi } = props.presentation;
  const draftRequest = useMemo(() => hostApi.deviceState?.bind(hostApi), [hostApi]);
  const prepared = useRef<{ key: string; action: ReturnType<typeof prepareDesignComment> }>(undefined);
  const [posted, setPosted] = useState<{ tone: 'failed' | 'waiting'; text: string }>();
  const close = () => { setPosted(undefined); props.onClose(); };
  async function comment(draft: DesignCommentInput, itemEncryptionMode: 'plain' | 'e2ee' | undefined, _linkReplyTo: string | undefined,
    localId: string, commentTarget?: CanvasDiscussionNoteV1['target']): Promise<DesignCommentSubmissionResult> {
    setPosted(undefined);
    try {
      const key = JSON.stringify([localId, itemEncryptionMode]);
      const parent = thread?.parent;
      if (prepared.current?.key !== key) prepared.current = { key,
        action: prepareDesignComment(commentTarget ?? target, draft, parent, target.ref.serverId, localId, itemEncryptionMode) };
      const result = await postDesignComment(props.executeAction, prepared.current.action, parent, { signal });
      if (result.kind === 'approval') {
        setPosted({ tone: 'waiting', text: say('plugins.design.ui.approveTheRequestToPost', 'Approve the request to post this comment.') });
        return { accepted: false };
      }
      prepared.current = undefined;
      props.onCommitted?.(result);
      return { accepted: true, ...(result.kind === 'thread' ? { threadId: result.created.discussion.id } : {}) };
    } catch (error) {
      setPosted({ tone: 'failed', text: await failureText(error, say('plugins.design.ui.theCommentWasNotPosted', 'The comment was not posted.'),
        props.presentFailure, signal, itemEncryptionMode ? 'pinnedCreate' : 'comment') });
      return { accepted: false, outcomeUnknown: isDesignCommentOutcomeUnknown(error) };
    }
  }
  return (
    <>
      <DesignCommentPopover thread={thread ?? null} where={where} placement="sheet" style={{}} canComment={props.canComment ?? true}
        {...(props.onTellAgent ? { tell: { inSession: true, readAgentName: props.readTellAgentName }, onAskAgent: props.onTellAgent, tellDrawing: props.tellDrawing } : {})}
        expressionHost={props.presentation.expressionHost}
        observeTellApproval={props.observeTellApproval}
        itemEncryptionMode={props.itemEncryptionMode} accountEncryptionMode={props.presentation.surface.accountEncryptionMode}
        draftDevice={draftRequest && designFeedbackDraftTarget({ request: draftRequest, key: designFeedbackDraftKey(target.ref) },
          'frameId' in target ? target : null, thread?.id ?? null)}
        focusedMessageId={props.focusedMessageId}
        readCommentTarget={() => target}
        onReply={comment} onThreadCreated={props.onThreadCreated} onCommentSettled={props.onCommentSettled} onClose={close} />
      {posted ? <div className="dce-thread sheet"><p className={`tell ${posted.tone}`} role={posted.tone === 'failed' ? 'alert' : 'status'}>
        <DesignIcon name="alert" size={13} /><span>{posted.text}</span></p></div> : null}
    </>
  );
}
