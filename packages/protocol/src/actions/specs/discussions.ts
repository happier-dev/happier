import { readRecord } from '../../inputs/inputRecords.js';
import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import { z } from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { defineActionSpecs } from './definition.js';
import type { ApprovalPresentationContext, PreNormalizedActionSpec } from './definition.js';
import { DISCUSSION_ACTION_INPUT_SCHEMAS_V1, DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1, DiscussionCreateInputV1Schema, type DiscussionActionInputSchemasV1, type DiscussionActionOutputSchemasV1 } from '../../discussions/actions.js';
import { readApprovalAgentReference } from '../actionApprovalValueReferences.js';
import type { DiscussionActionIdV1 } from '../../discussions/actionIds.js';
import { DISCUSSION_HTTP_PATHS_V1 } from '../../discussions/api.js';
import { sameStrictJsonValue } from '../../json/strictJsonValue.js';
import { isDiscussionTaskReturnLocalId, readDiscussionMessagePartsV1, readDiscussionReturnedEditions, readReturnedTaskEditionPart } from '../../discussions/content.js';
import { SessionExecutionTargetV1Schema } from '../../sessions/creation/sessionExecutionTargetV1.js';
import { ArtifactCreateIdV1Schema } from '../../artifacts/artifactIdV1.js';
import { DISCUSSION_ARCHIVE_CLI_PROJECTION, DISCUSSION_CREATE_CLI_PROJECTION, DISCUSSION_GET_CLI_PROJECTION, DISCUSSION_LIST_CLI_PROJECTION, DISCUSSION_POST_CLI_PROJECTION, DISCUSSION_READ_CLI_PROJECTION, DISCUSSION_READ_STATE_SET_CLI_PROJECTION, DISCUSSION_RENAME_CLI_PROJECTION, DISCUSSION_RESTORE_CLI_PROJECTION } from './discussionCli.js';

function isMountedCanvasDiscussionWithoutInvitations(input: unknown): boolean {
  const parsed = DiscussionCreateInputV1Schema.safeParse(input);
  if (!parsed.success) return false;
  const { anchor, participants, firstMessage } = parsed.data;
  // The Home authorizes the canvas source and disclosure in the create transaction.
  return anchor?.kind === 'canvas' && !participants?.length && !firstMessage.mentionedSessionIds?.length
    && !readDiscussionMessagePartsV1(firstMessage.content)
      .some(part => part.t === 'mention' && part.participant.kind === 'session');
}

/** A canvas comment that names nobody, so that it reaches nobody the person didn't choose. */
function isCanvasDiscussionWithoutMentions(input: unknown): boolean {
  if (!isMountedCanvasDiscussionWithoutInvitations(input)) return false;
  return !readDiscussionMessagePartsV1(DiscussionCreateInputV1Schema.parse(input).firstMessage.content).some(part => part.t === 'mention');
}

/** The person's own written answer in a mounted page. Naming a Session to work on it still asks. */
function isMountedReplyWithoutSessions(input: unknown): boolean {
  const parsed = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.reply'].safeParse(input);
  if (!parsed.success) return false;
  const { content, mentionedSessionIds } = parsed.data;
  return (!('kind' in content) || content.kind === 'canvas_node_comment') && !mentionedSessionIds?.length
    && !readDiscussionMessagePartsV1(content).some(part => part.t === 'mention' && part.participant.kind === 'session');
}

function presentDiscussionReply(input: unknown, context?: ApprovalPresentationContext) {
  const value = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.reply'].parse(input);
  const destination = context?.discussionReplyDestination;
  const matching = 'discussionId' in value && destination?.discussionId === value.discussionId && value.replyTarget.kind === 'message'
    && destination.messageId === value.replyTarget.messageId;
  return { ...value, ...(matching ? {
    deliveryConnection: destination.connectionName ?? undefined,
    deliveryConversation: destination.conversationName ?? undefined,
  } : {}) };
}

/** The approval shows who is asked, who joins the Discussion, and who gains access to the source. */
function presentSecondOpinion(input: unknown, context?: ApprovalPresentationContext) {
  const { question, title, source, selectedQuote, reviewers, participants, confirmedPreview } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.second_opinion.start'].parse(input);
  if (context?.settlement) return { question };
  const sessions = reviewers.flatMap(({ selection }) => selection.kind === 'session' ? [selection.session.sessionId] : []);
  const started = reviewers.flatMap<unknown>(({ selection }) => {
    if (selection.kind === 'session') return [];
    const { executionTarget, directory } = selection.kind === 'model' ? selection.launch : selection.placement;
    const place = { executionTarget, ...(directory.kind === 'path' ? { folderPath: directory.path } : { directory }) };
    if (selection.kind === 'agent') {
      const { choice } = selection;
      return [{ ...(choice.kind === 'preset' ? { profileId: choice.presetId, startName: choice.presetName } : { roleId: choice.roleId }), ...place }];
    }
    const { executionTarget: _executionTarget, directory: _directory, title, ...launch } = selection.launch;
    // A start from a saved Preset or Role carries that name as its title, so the title says something only without one.
    const named = launch.profileId !== undefined || launch.roleId !== undefined;
    return [{ ...launch, ...(title === undefined ? {} : named ? { startName: title } : { title }), ...place }];
  });
  const addedPeople = confirmedPreview?.additionalDiscussionAccountIds ?? [];
  const newReaders = confirmedPreview ? [...new Set([...confirmedPreview.missingDiscussionSourceAccountIds,
    ...confirmedPreview.reviewers.flatMap(reviewer => reviewer.missingSourceAccountIds)])] : [];
  const quote = selectedQuote ?? (source.kind === 'doc_passage' ? source.passage.quote : undefined);
  return { question, title,
    ...(source.kind === 'session' ? { sourceSession: source.message.session.sessionId } : { sourceDoc: source.passage.ref.artifactId }),
    ...(confirmedPreview?.requesterAppStartsReviewers && confirmedPreview.publisher
      ? { askingSession: confirmedPreview.publisher.sessionId } : {}),
    ...(quote !== undefined ? { quote } : {}),
    ...(sessions.length > 0 ? { reviewerSessions: sessions } : {}), ...(started.length > 0 ? { reviewers: started } : {}),
    ...(participants?.length ? { participants } : {}),
    ...(addedPeople.length > 0 ? { addedPeople: addedPeople.map(accountId => ({ kind: 'account' as const, accountId })) } : {}),
    ...(newReaders.length > 0 ? { newReaders: newReaders.map(accountId => ({ kind: 'account' as const, accountId })) } : {}) };
}

type DiscussionActionSpecV1<TId extends DiscussionActionIdV1> = PreNormalizedActionSpec & Readonly<{
  id: TId;
  inputSchema: DiscussionActionInputSchemasV1[TId];
  outputSchema: DiscussionActionOutputSchemasV1[TId];
}>;

export type DiscussionActionSpecsV1 = readonly [
  DiscussionActionSpecV1<'discussion.second_opinion.start'>,
  DiscussionActionSpecV1<'discussion.reaction.mutate'>,
  DiscussionActionSpecV1<'discussion.list'>,
  DiscussionActionSpecV1<'discussion.get'>,
  DiscussionActionSpecV1<'discussion.read'>,
  DiscussionActionSpecV1<'discussion.attachment.read'>,
  DiscussionActionSpecV1<'discussion.attachment.remove'>,
  DiscussionActionSpecV1<'discussion.create'>,
  DiscussionActionSpecV1<'discussion.post'>,
  DiscussionActionSpecV1<'discussion.rename'>,
  DiscussionActionSpecV1<'discussion.archive'>,
  DiscussionActionSpecV1<'discussion.restore'>,
  DiscussionActionSpecV1<'discussion.read_state.set'>,
  DiscussionActionSpecV1<'discussion.reply'>,
  DiscussionActionSpecV1<'discussion.participants.list'>,
  DiscussionActionSpecV1<'discussion.candidates.list'>,
  DiscussionActionSpecV1<'discussion.settings.get'>,
  DiscussionActionSpecV1<'discussion.settings.set'>,
  DiscussionActionSpecV1<'discussion.invite'>,
  DiscussionActionSpecV1<'discussion.participant.policy.set'>,
  DiscussionActionSpecV1<'discussion.participant.remove'>,
  DiscussionActionSpecV1<'discussion.leave'>,
  DiscussionActionSpecV1<'discussion.owner.transfer'>,
  DiscussionActionSpecV1<'discussion.access.grants.list'>,
  DiscussionActionSpecV1<'discussion.access.grants.set'>,
  DiscussionActionSpecV1<'discussion.access.grants.remove'>,
];

/** A Doc or design a Discussion is about reads by its title. */
function readAnchoredArtifact(value: unknown) {
  const { artifactId } = readRecord(value);
  return typeof artifactId === 'string' ? { kind: 'artifact' as const, id: artifactId } : undefined;
}

function createDiscussionActionSpecsV1(): DiscussionActionSpecsV1 {
  const fromChannel = { op: 'eq', path: 'content.externalSource.kind', value: 'channel' } as const;
  // A message reads as its words; only a document proposal keeps the structured value row (audit F11).
  const messageContentFields = (title: string, content = 'content') => {
    const contentIsDocProposal = { op: 'eq', path: `${content}.kind`, value: 'doc_edit_proposal' } as const;
    const contentIsCanvasComment = { op: 'eq', path: `${content}.kind`, value: 'canvas_node_comment' } as const;
    const contentIsMessage = { op: 'not', predicate: contentIsDocProposal } as const;
    return [
      { path: `${content}.parts.[].text`, title, widget: 'textarea', visibleWhen: contentIsMessage },
      { path: `${content}.parts.[].participant`, title: 'Mention', widget: 'json', visibleWhen: contentIsMessage },
      { path: `${content}.parts.[].reference`, title: 'Reference', widget: 'json', visibleWhen: contentIsMessage },
      { path: `${content}.parts.[].attachment`, title: 'Attachment', widget: 'json', visibleWhen: contentIsMessage },
      // A comment on a design carries its message one level down.
      { path: `${content}.content.parts.[].text`, title, widget: 'textarea', visibleWhen: contentIsCanvasComment },
      { path: `${content}.content.parts.[].participant`, title: 'Mention', widget: 'json', visibleWhen: contentIsCanvasComment },
      { path: `${content}.content.parts.[].reference`, title: 'Reference', widget: 'json', visibleWhen: contentIsCanvasComment },
      { path: `${content}.content.parts.[].attachment`, title: 'Attachment', widget: 'json', visibleWhen: contentIsCanvasComment },
      { path: `${content}.proposal`, title, widget: 'json', required: true, visibleWhen: contentIsDocProposal },
    ] as const;
  };
  return Object.freeze(defineActionSpecs([
  {
    id: 'discussion.second_opinion.start',
    title: 'Get a second opinion',
    description: 'Preview the quoted source and actual source access, then explicitly Ask reviewers in an anchored Discussion. The preview shares nothing. To Ask, send the same input with intent ask and the returned preview as confirmedPreview. The source is an answer of an Agent in a Session, or a passage in a Doc; a message of a person cannot be the source. For an answer, messageId is the id of its item in session.transcript.get with the role assistant. A reviewer that starts a new Session also needs participantSlotId, an id you make up. retry holds three different ids you make up; keep all these ids when you repeat the call, so nothing is asked twice. Several reviewers answer through the Fresh opinions Workflow when project names the computer and folder it runs in; without project, the question itself asks each of them.',
    safety: 'danger', sideEffectClass: 'danger',
    // Its preview only prepares the Ask, so it is refused together with it, before anybody is asked.
    changesAccount: true, executionPlacement: 'account',
    safetyForInput: (input: unknown) => {
      const parsed = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.second_opinion.start'].safeParse(input);
      return parsed.success && parsed.data.intent === 'preview' ? 'safe' as const : 'danger' as const;
    },
    approval: { result: 'optional', flow: 'deferred' }, approvalPolicy: { uiConfirmation: 'direct' },
    placements: [],
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    bindings: { mcpToolName: 'discussion_second_opinion_start', voiceClientToolName: 'discussion_second_opinion_start' },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.second_opinion.start'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.second_opinion.start'],
    inputHints: { fields: [
      { path: 'intent', title: 'Preview or Ask', widget: 'select', required: true,
        options: [{ value: 'preview', label: 'Preview' }, { value: 'ask', label: 'Ask' }] },
      { path: 'source', title: 'Exact source', widget: 'json', required: true },
      { path: 'title', title: 'Discussion title', widget: 'text', required: true },
      { path: 'question', title: 'Question', widget: 'textarea', required: true },
      { path: 'reviewers', title: 'Reviewers', widget: 'json', required: true },
      { path: 'retry', title: 'Retained retry identities', widget: 'json', required: true },
      { path: 'confirmedPreview', title: 'Confirmed access preview', widget: 'json' },
    ] },
    approvalPresentation: { projectInput: presentSecondOpinion, retainInputOnSettlement: true,
      technicalInputPaths: ['reviewers.[].startName'],
      inputSchema: lazyZodSchema(() => {
        const { question, title, participants } = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.second_opinion.start'].shape;
        return z.strictObject({
          question,
          title: z.optional(title),
          sourceSession: z.optional(z.string()),
          askingSession: z.optional(z.string()),
          sourceDoc: z.optional(z.string()),
          quote: z.optional(z.string()),
          reviewerSessions: z.optional(z.array(z.string())),
          reviewers: z.optional(z.array(z.json())),
          participants,
          addedPeople: participants,
          newReaders: participants,
        });
      }),
      referenceForField: (path, value, _input, reviewer) => {
        if (path === 'reviewers.[].agentTarget') return readApprovalAgentReference(value);
        if (path === 'reviewers.[].executionTarget') {
          const target = SessionExecutionTargetV1Schema.safeParse(value);
          if (target.success) return { kind: 'machine', id: target.data.machineId, serverId: target.data.serverId, unavailableWithoutName: true };
        }
        if (typeof value !== 'string') return undefined;
        if (path === 'reviewers.[].profileId') {
          const { startName } = readRecord(reviewer);
          return { kind: 'launchProfile', id: value, ...(typeof startName === 'string' && startName ? { displayName: startName } : {}) };
        }
        if (path === 'reviewers.[].roleId') return { kind: 'role', id: value };
        if (path === 'sourceSession' || path === 'askingSession' || path.startsWith('reviewerSessions')) return { kind: 'session', id: value };
        return path === 'sourceDoc' ? { kind: 'artifact', id: value } : undefined;
      },
      inputHints: { fields: [
        { path: 'question', title: 'Question', widget: 'textarea' },
        { path: 'sourceSession', title: 'About an answer in', widget: 'text' },
        { path: 'askingSession', title: 'Asked by', widget: 'text' },
        { path: 'sourceDoc', title: 'About a passage in', widget: 'text' },
        { path: 'quote', title: 'Passage', widget: 'textarea' },
        { path: 'reviewerSessions', title: 'Asks', widget: 'json' },
        { path: 'reviewers', title: 'Starts and asks', widget: 'json' },
        { path: 'reviewers.[].executionTarget', title: 'Computer', widget: 'text' },
        { path: 'reviewers.[].folderPath', title: 'Folder', widget: 'text' },
        { path: 'reviewers.[].startName', title: 'Name', widget: 'text' },
        { path: 'reviewers.[].profileId', title: 'Preset', widget: 'text' },
        { path: 'reviewers.[].roleId', title: 'Role', widget: 'text' },
        { path: 'reviewers.[].agentTarget', title: 'Agent', widget: 'json' },
        { path: 'participants', title: 'People asked', widget: 'json' },
        { path: 'addedPeople', title: 'Added to the Discussion', widget: 'json' },
        { path: 'newReaders', title: 'Can read the source from now on', widget: 'json' },
        { path: 'title', title: 'Discussion title', widget: 'text' },
      ] } },
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'second-opinion', 'start'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.reaction.mutate',
    title: 'React to a Discussion message',
    description: 'Add, remove or replace your own reaction on an exact Discussion message.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: false, executionPlacement: 'account',
    approval: { result: 'none' },
    approvalPolicy: { uiConfirmation: 'direct' },
    placements: [],
    surfaces: { ui: true, voice: false, agent: false, mcp: false, cli: false, rpc: false },
    approvalPresentation: {
      technicalInputPaths: ['change.equalityToken', 'change.replacesEqualityToken', 'change.reaction.kind'],
      inputHints: { fields: [
        { path: 'discussionId', title: 'Discussion', widget: 'text' },
        { path: 'messageId', title: 'Message', widget: 'text' },
        { path: 'change', title: 'Change', widget: 'json' },
      ] },
    },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.reaction.mutate'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.reaction.mutate'],
    outputFailures: [{ discriminant: 'ok', value: false, codeField: 'errorCode' }],
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.list', returnsContent: 'none', executionPlacement: 'account', approval: {result: 'required'},
    title: 'List Discussions',
    description: 'List the human discussions in the captured Home, newest activity first. Titles are opened locally; unread and mention counts are the caller’s own private facts.',
    safety: 'safe',
    sideEffectClass: 'read',
    placements: [],
    bindings: { mcpToolName: 'discussion_list', voiceClientToolName: 'discussion_list' },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.collection },
    examples: {
      mcp: { argsExample: '{"state":"active","limit":30}' },
    },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      description: 'List the human discussions in the captured Home, newest activity first. Titles are opened locally; unread and mention counts are the caller’s own private facts.',
      title: 'List discussions',
      fields: [
        { path: 'state', title: 'State', widget: 'text' },
        { path: 'cursor', title: 'Page cursor', widget: 'text' },
        { path: 'limit', title: 'Page size', widget: 'integer' },
        { path: 'anchorTask', title: 'Task reference', widget: 'json' },
        { path: 'scope', title: 'Show', widget: 'select', options: [{ value: 'myWork', label: 'Only my work' }] },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.list'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.list'],
    cli: DISCUSSION_LIST_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.get', returnsContent: 'none', executionPlacement: 'account', approval: {result: 'required'},
    title: 'Read one Discussion',
    description: 'Read one human discussion’s opened title, activity, capabilities and the caller’s private unread facts. It returns no message bodies.',
    safety: 'safe',
    sideEffectClass: 'read',
    placements: [],
    bindings: { mcpToolName: 'discussion_get', voiceClientToolName: 'discussion_get' },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.discussion },
    examples: {
      mcp: { argsExample: '{"discussionId":"{{discussionId}}"}' },
    },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      description: 'Read one human discussion’s opened title, activity, capabilities and the caller’s private unread facts. It returns no message bodies.',
      title: 'Read a discussion',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text' },
        { path: 'anchorTask', title: 'Task reference', widget: 'json' },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.get'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.get'],
    cli: DISCUSSION_GET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.read', returnsContent: 'none', executionPlacement: 'account', approval: {result: 'required'},
    titleKey: "actionPresentation.titles.session_discussion_read",
    title: 'Read discussion messages',
    description: 'Read one committed message or a bounded history page, opened locally. Local IDs select only the caller’s authored messages. Reading never advances the caller’s private read cursor.',
    safety: 'safe',
    sideEffectClass: 'read',
    placements: [],
    bindings: { mcpToolName: 'discussion_read', voiceClientToolName: 'discussion_read' },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.messages },
    examples: {
      mcp: { argsExample: '{"discussionId":"{{discussionId}}","limit":30}' },
    },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      description: 'Read messages from the selected Discussion.',
      title: 'Read discussion messages',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text' },
        { path: 'anchorTask', title: 'Task reference', widget: 'json' },
        { path: 'messageId', title: 'Exact message id', widget: 'text' },
        { path: 'localId', title: 'Exact private local id', widget: 'text' },
        { path: 'beforeSeq', title: 'Before sequence', widget: 'integer' },
        { path: 'afterSeq', title: 'After sequence', widget: 'integer' },
        { path: 'limit', title: 'Page size', widget: 'integer' },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.read'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.read'],
    cli: DISCUSSION_READ_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.attachment.read', returnsContent: 'files', executionPlacement: 'account', approval: { result: 'required' },
    requesterAccountContentDemandForInput: () => true,
    title: 'Read a Discussion attachment',
    description: 'Open one file from its committed Discussion message under current access. The executing client verifies the bytes with the Discussion key. Reading never advances a private read cursor.',
    safety: 'safe',
    sideEffectClass: 'read',
    placements: [],
    bindings: { mcpToolName: 'discussion_attachment_read', voiceClientToolName: 'discussion_attachment_read' },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.attachment },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      description: 'Read the selected attachment from the Discussion.',
      title: 'Read a Discussion attachment',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
        { path: 'messageId', title: 'Committed message id', widget: 'text', required: true },
        { path: 'blobId', title: 'Attachment blob id', widget: 'text', required: true },
        { path: 'throughSeq', title: 'Through sequence', widget: 'integer' },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.attachment.read'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.attachment.read'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'attachments', 'read'],
      positionals: ['discussionId', 'messageId', 'blobId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.attachment.remove', executionPlacement: 'account', approval: { result: 'optional', flow: 'deferred' },
    title: 'Remove a Discussion attachment',
    description: 'Remove the file from storage and keep the message. The message author or Discussion owner can remove the file.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: true,
    irreversible: true,
    placements: [],
    bindings: { mcpToolName: 'discussion_attachment_remove', voiceClientToolName: 'discussion_attachment_remove' },
    serverTransport: { method: 'DELETE', path: DISCUSSION_HTTP_PATHS_V1.attachment },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.attachment.remove'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.attachment.remove'],
    approvalPresentation: { inputHints: { fields: [
      { path: 'discussionId', title: 'Discussion', widget: 'text' },
      { path: 'blobId', title: 'File', widget: 'text' },
      { path: 'messageId', title: 'Message', widget: 'text' },
    ] } },
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'attachments', 'remove'],
      positionals: ['discussionId', 'messageId', 'blobId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.create', executionPlacement: 'account',
    approvalPolicy: { uiConfirmation: 'direct', mountedHostedUiDirect: isMountedCanvasDiscussionWithoutInvitations,
      ownWorkflowStepDirect: isCanvasDiscussionWithoutMentions },
    approval: { result: 'optional', flow: 'deferred' },
    sessionTarget: { field: 'participants.*.sessionId', cardinality: 'one' },
    title: 'Start a Discussion',
    description: 'Start one human discussion with its title and first message in a single atomic write. Agent and MCP callers request present-user approval. To upload attachment leaves in firstMessage.content, supply attachmentSources as [{blobId,path}] with absolute file paths on the invoking Machine; the CLI host verifies the declared size and SHA-256 before upload.',
    safety: 'danger',
    sideEffectClass: 'write', changesAccount: true,
    placements: [],
    bindings: { mcpToolName: 'discussion_create', voiceClientToolName: 'discussion_create' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.collection },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      title: 'Start a discussion',
      fields: [
        { path: 'title', title: 'Title', widget: 'text', required: true },
        { path: 'firstMessage', title: 'First message', widget: 'json', required: true },
      ],
    },
    approvalPresentation: {
      technicalInputPaths: ['creationLocalId', 'replayOnly', 'expectedItemEncryptionMode', 'participants.[].kind', 'firstMessage.localId', 'firstMessage.reviewedAudience',
        'anchor.kind', 'anchor.messageId', 'anchor.doc.revision', 'anchor.canvas.revision'],
      referenceForField: (path, value) => path === 'participants.[].sessionId' || path === 'anchor.sessionId'
        ? typeof value === 'string' ? { kind: 'session', id: value } : undefined
        : path === 'participants.[].accountId' ? typeof value === 'string' ? { kind: 'account', id: value } : undefined
        : path === 'anchor.doc.ref' || path === 'anchor.canvas.ref' ? readAnchoredArtifact(value) : undefined,
      inputHints: { fields: [
        { path: 'title', title: 'Title', widget: 'text' },
        ...messageContentFields('Message', 'firstMessage.content'),
        { path: 'firstMessage.mentionedAccountIds', title: 'Mentioned people', widget: 'text_list', listSeparator: 'comma' },
        { path: 'firstMessage.mentionedSessionIds', title: 'Mentioned Sessions', widget: 'text_list', listSeparator: 'comma' },
        { path: 'anchor', title: 'About', widget: 'json' },
        { path: 'participants', title: 'Participants', widget: 'json' },
        { path: 'participants.[].answerPolicy', title: 'How it takes part', widget: 'select', options: [
          { value: 'when_mentioned', label: 'When mentioned', labelKey: 'botTemplates.roomWhenMentioned' },
          { value: 'every_message', label: 'Every message', labelKey: 'botTemplates.roomEveryMessage' },
        ] },
      ] },
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.create'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.create'],
    cli: DISCUSSION_CREATE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.post', sessionAllowedOutcome: false, executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' }, approval: {result: 'optional',flow: 'deferred'},
    approvalNarrowing: {
      narrow(original, choice) {
        const post = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'].safeParse(original);
        const { reviewedAudience, omittedEditionIds, ...extra } = readRecord(choice);
        if (!post.success || !('discussionId' in post.data) || !isDiscussionTaskReturnLocalId(post.data.localId)
          || typeof reviewedAudience !== 'string') return null;
        // The approval owner persists the validated operands and replays this narrowing on read.
        const content = post.data.content;
        const editions = new Set(readDiscussionReturnedEditions(content).map(edition => edition.artifactId));
        const rechecking = Object.keys(extra).length > 0;
        const retained = rechecking ? DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'].safeParse({ ...extra, reviewedAudience }) : null;
        if (retained && (!retained.success || omittedEditionIds !== undefined)) return null;
        const retainedIds = retained?.success ? new Set(readDiscussionReturnedEditions(retained.data.content).map(edition => edition.artifactId)) : null;
        const omissions = retainedIds ? [...editions].filter(id => !retainedIds.has(id)) : omittedEditionIds ?? [];
        if (!Array.isArray(omissions) || omissions.some(id => typeof id !== 'string' || !editions.has(id))) return null;
        const omitted = new Set<string>(omissions);
        const narrowed = omitted.size && 'parts' in content
          ? { ...content, parts: content.parts.filter(part => {
              const edition = readReturnedTaskEditionPart(part);
              return !edition || !omitted.has(edition.artifactId);
            }) }
          : content;
        const { reviewedAudience: _originalReceipt, ...preview } = readRecord({ ...post.data, content: narrowed });
        if (rechecking && !sameStrictJsonValue(preview, extra)) return null;
        const reviewed = DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'].safeParse({ ...preview, reviewedAudience });
        if (!reviewed.success || readRecord(reviewed.data).reviewedAudience !== reviewedAudience) return null;
        return reviewed.data;
      },
    },
    titleKey: "actionPresentation.titles.session_discussion_post",
    title: 'Post a discussion message',
    description: 'Post one authored message to a human discussion. To ask @Bot in a room, include a mention part in content with the participant’s exact Session id. The room’s answer policy controls delivery. Every currently admitted Discussion reader sees the message. An Agent posts under its own authenticated execution Account with visible “via agent” attribution; it never posts as the person who asked. Pair attachment leaves in content with attachmentSources: [{blobId,path}], using absolute file paths on the invoking Machine. The host verifies size and SHA-256 and uploads through the same admitted writer.',
    safety: 'danger',
    sideEffectClass: 'danger', changesAccount: false,
    placements: [],
    bindings: { mcpToolName: 'discussion_post', voiceClientToolName: 'discussion_post' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.messages },
    examples: {
      mcp: { argsExample: '{"discussionId":"{{discussionId}}","content":{"v":1,"parts":[{"t":"mention","participant":{"kind":"session","sessionId":"{{sessionId}}"}},{"t":"text","text":" What should we review before merging?"}]}}' },
    },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      description: 'Send a new message to the Discussion.',
      title: 'Post to a discussion',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text' },
        { path: 'anchorTask', title: 'Task reference', widget: 'json' },
        { path: 'content', title: 'Message', widget: 'json', required: true },
        { path: 'mentionedAccountIds', title: 'Mentioned Account ids', widget: 'text_list', listSeparator: 'comma' },
        { path: 'mentionedSessionIds', title: 'Mentioned Session ids', widget: 'text_list', listSeparator: 'comma' },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.post'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.post'],
    approvalPresentation: {
      summary: () => null,
      // The destination reads by the Discussion's title (a `discussion` reference); its id stays one disclosure away.
      inputHints: { fields: [
        { path: 'discussionId', title: 'Discussion', widget: 'text' },
        { path: 'anchorTask', title: 'Task reference', widget: 'json' },
        { path: 'content.externalSource.senderDisplayName', title: 'From', widget: 'text', visibleWhen: fromChannel },
        { path: 'content.externalSource.conversationDisplayName', title: 'Conversation', widget: 'text', required: true, visibleWhen: fromChannel },
        ...messageContentFields('Message'),
        { path: 'mentionedAccountIds', title: 'Mentioned people', widget: 'text_list', listSeparator: 'comma' },
        { path: 'mentionedSessionIds', title: 'Mentioned Sessions', widget: 'text_list', listSeparator: 'comma' },
      ] },
    },
    cli: DISCUSSION_POST_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.rename', executionPlacement: 'account', approval: {result: 'optional',flow: 'deferred'},
    titleKey: "actionPresentation.titles.session_discussion_rename",
    title: 'Rename a discussion',
    description: 'Change one human discussion’s title. It does not reorder the discussion or touch its messages.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: true,
    placements: [],
    bindings: { mcpToolName: 'discussion_rename', voiceClientToolName: 'discussion_rename' },
    serverTransport: { method: 'PATCH', path: DISCUSSION_HTTP_PATHS_V1.discussion },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      title: 'Rename a discussion',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
        { path: 'title', title: 'Title', widget: 'text', required: true },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.rename'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.rename'],
    cli: DISCUSSION_RENAME_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.archive', executionPlacement: 'account', approvalPolicy: { mountedHostedUiDirect: true }, approval: {result: 'optional',flow: 'deferred'},
    contextualDefaults: { discussionId: 'current_discussion' },
    titleKey: "actionPresentation.titles.session_discussion_archive",
    title: 'Archive a discussion',
    description: 'Archive one human discussion. It stays readable and restorable; new posts and title changes stop.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: true,
    placements: [],
    bindings: { mcpToolName: 'discussion_archive', voiceClientToolName: 'discussion_archive' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.archive },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      title: 'Archive a discussion',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.archive'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.archive'],
    cli: DISCUSSION_ARCHIVE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.restore', executionPlacement: 'account', approvalPolicy: { mountedHostedUiDirect: true }, approval: {result: 'optional',flow: 'deferred'},
    contextualDefaults: { discussionId: 'current_discussion' },
    titleKey: "actionPresentation.titles.session_discussion_restore",
    title: 'Restore a discussion',
    description: 'Restore one archived human discussion so it accepts posts again.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: true,
    placements: [],
    bindings: { mcpToolName: 'discussion_restore', voiceClientToolName: 'discussion_restore' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.restore },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      title: 'Restore a discussion',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.restore'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.restore'],
    cli: DISCUSSION_RESTORE_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.read_state.set', executionPlacement: 'account', approval: {result: 'optional',flow: 'deferred'},
    titleKey: "actionPresentation.titles.session_discussion_read_state_set",
    title: 'Mark a discussion read',
    description: 'Advance the executing Account’s own private read position in a discussion. Agent and MCP callers request present-user approval.',
    safety: 'safe',
    sideEffectClass: 'write', changesAccount: true,
    placements: [],
    bindings: { mcpToolName: 'discussion_read_state_set', voiceClientToolName: 'discussion_read_state_set' },
    serverTransport: { method: 'PUT', path: DISCUSSION_HTTP_PATHS_V1.read },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: {
      title: 'Mark a discussion read',
      fields: [
        { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
        { path: 'lastReadSeq', title: 'Last read sequence', widget: 'integer', required: true },
      ],
    },
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.read_state.set'],
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.read_state.set'],
    cli: DISCUSSION_READ_STATE_SET_CLI_PROJECTION,
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.reply', sessionAllowedOutcome: false, executionPlacement: 'account',
    approvalPolicy: { uiConfirmation: 'direct', mountedHostedUiDirect: isMountedReplyWithoutSessions }, approval: { result: 'optional', flow: 'deferred' },
    title: 'Reply in a discussion',
    description: 'Reply to one committed message in this Discussion through the same admitted message writer. A reply to an Agent-produced message can address that participant and start a turn, subject to its answer policy and current delivery admission. Replying grants no source access or additional authority. Attachment leaves accept attachmentSources: [{blobId,path}], using absolute file paths on the invoking Machine and the same verified upload as discussion.post.',
    safety: 'danger', sideEffectClass: 'danger', changesAccount: false, placements: [],
    bindings: { mcpToolName: 'discussion_reply', voiceClientToolName: 'discussion_reply' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.messages },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Reply to the selected Discussion message.', title: 'Reply in a discussion', fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text' },
      { path: 'anchorTask', title: 'Task reference', widget: 'json' },
      { path: 'content', title: 'Reply', widget: 'json', required: true },
      { path: 'replyTarget', title: 'Reply target', widget: 'json', required: true },
      { path: 'localId', title: 'Durable message identity for retry', widget: 'text' },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.reply'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.reply'],
    approvalPresentation: { technicalInputPaths: ['discussionId', 'replyTarget', 'localId'],
      projectInput: presentDiscussionReply,
      inputSchema: lazyZodSchema(() => z.union(DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.reply'].def.options.map(schema => z.safeExtend(schema, {
        deliveryConnection: z.optional(z.string()), deliveryConversation: z.optional(z.string()),
      })))),
      inputHints: { title: 'Reply in a discussion', fields: [
        { path: 'discussionId', title: 'Discussion', widget: 'text' },
        { path: 'anchorTask', title: 'Task reference', widget: 'json' },
        { path: 'deliveryConnection', title: 'Connection', widget: 'text' },
        { path: 'deliveryConversation', title: 'Conversation', widget: 'text' },
        ...messageContentFields('Reply'),
        { path: 'replyTarget', title: 'Reply target', widget: 'json', required: true },
        { path: 'localId', title: 'Durable message identity for retry', widget: 'text' },
      ] } },
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'reply'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.participants.list', returnsContent: 'none', executionPlacement: 'account', approval: { result: 'required' },
    title: 'List discussion participants',
    description: 'Inspect the authorized Discussion roster through its current grants. Membership and private Follow choices remain separate.',
    safety: 'safe', sideEffectClass: 'read', placements: [],
    bindings: { mcpToolName: 'discussion_participants_list', voiceClientToolName: 'discussion_participants_list' },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.participants },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Inspect the authorized Discussion roster through its current grants. Membership and private Follow choices remain separate.', fields: [{ path: 'discussionId', title: 'Discussion id', widget: 'text', required: true }] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.participants.list'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.participants.list'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'participants', 'list'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.candidates.list', returnsContent: 'none', executionPlacement: 'account', approval: { result: 'required' },
    title: 'Find discussion participants',
    description: 'Search eligible people or page accessible Sessions on this Home. Models project only supplied ordinary authoring selections; this read never probes, starts or invites a participant.',
    safety: 'safe', sideEffectClass: 'read', placements: [],
    bindings: { mcpToolName: 'discussion_candidates_list', voiceClientToolName: 'discussion_candidates_list' },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Find people or Sessions you can invite to the Discussion.', fields: [
      { path: 'source', title: 'Candidate source', widget: 'text', required: true },
      { path: 'discussionId', title: 'Existing discussion', widget: 'text' },
      { path: 'query', title: 'People search', widget: 'text' },
      { path: 'cursor', title: 'Source continuation', widget: 'text' },
      { path: 'options', title: 'Selected ordinary model setups', widget: 'json' },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.candidates.list'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.candidates.list'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'candidates', 'list'], positionals: [], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.settings.get', executionPlacement: 'account', approval: { result: 'required' },
    title: 'Read discussion settings',
    description: 'Read the Discussion check-in override. An absent override inherits the Account setting; null never pauses.',
    safety: 'safe', sideEffectClass: 'read', placements: [],
    bindings: { mcpToolName: 'discussion_settings_get', voiceClientToolName: 'discussion_settings_get' },
    examples: { mcp: { argsExample: '{"discussionId":"discussion-1"}' }, voice: { argsExample: '{"discussionId":"discussion-1"}' } },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.settings },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Read the Discussion check-in override. An absent override inherits the Account setting; null never pauses.', fields: [{ path: 'discussionId', title: 'Discussion id', widget: 'text', required: true }] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.settings.get'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.settings.get'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'settings', 'get'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.settings.set', executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'optional', flow: 'deferred' },
    title: 'Set discussion settings',
    description: 'Set this Discussion’s check-in override through its current owner or admin authority. Empty settings restore Account inheritance; null never pauses.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_settings_set', voiceClientToolName: 'discussion_settings_set' },
    examples: { mcp: { argsExample: '{"discussionId":"discussion-1","settings":{"coordination":{"autonomousCheckIn":{"afterTurns":null}}}}' },
      voice: { argsExample: '{"discussionId":"discussion-1","settings":{"coordination":{"autonomousCheckIn":{"afterTurns":null}}}}' } },
    serverTransport: { method: 'PUT', path: DISCUSSION_HTTP_PATHS_V1.settings },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Set this Discussion’s check-in override through its current owner or admin authority. Empty settings restore Account inheritance; null never pauses.', fields: [{ path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'settings', title: 'Discussion settings', widget: 'json', required: true }] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.settings.set'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.settings.set'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'settings', 'set'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.invite', executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'optional', flow: 'deferred' },
    sessionTarget: { field: 'participant.sessionId', cardinality: 'one' },
    title: 'Invite a participant to a discussion',
    description: 'Invite a person, bind an existing Session, or reserve a model slot and start its ordinary Session without an initial prompt. Retain the same slot on an uncertain start. This grants no access to an anchored source.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_invite', voiceClientToolName: 'discussion_invite' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.invite },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    approvalPresentation: {
      technicalInputPaths: ['participant.kind', 'participant.participantSlotId', 'participant.choice.kind', 'participant.choice.presetName'],
      // A new agent reads by the Preset or saved Role it starts as and the Machine it runs on.
      referenceForField: (path, value, _input, parent) => typeof value !== 'string' ? undefined
        : path === 'participant.choice.presetId' ? { kind: 'launchProfile', id: value }
        : path === 'participant.choice.roleId' && ArtifactCreateIdV1Schema.safeParse(value).success ? { kind: 'artifact', id: value }
        : path.startsWith('participant.') && path.endsWith('.executionTarget.machineId') ? { kind: 'machine', id: value,
          ...(parent && typeof parent === 'object' && 'serverId' in parent && typeof parent.serverId === 'string' ? { serverId: parent.serverId } : {}) } : undefined,
    },
    inputHints: { description: 'Invite the selected participant to the Discussion.', fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'participant', title: 'Participant to invite', widget: 'json', required: true },
      { path: 'answerPolicy', title: 'Session answer policy', widget: 'text' },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.invite'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.invite'],
    projectObservationOutput: output => {
      const result = readRecord(output);
      const { launchReservation, launch: _privateLaunch, ...participant } = readRecord(result.modelParticipant);
      return launchReservation === undefined ? output : { ...result, modelParticipant: participant };
    },
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'invite'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.participant.policy.set', executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' },
    sessionTarget: { field: 'participant.sessionId', cardinality: 'one' },
    approval: { result: 'optional', flow: 'deferred' },
    title: 'Set a discussion participant answer policy',
    description: 'Choose when addressed, reads only, private drafts for review, or watch and speak up. Watching spends model turns even when the agent stays silent. Changing Action confirmation does not waive private draft review.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_participant_policy_set', voiceClientToolName: 'discussion_participant_policy_set' },
    serverTransport: { method: 'PUT', path: DISCUSSION_HTTP_PATHS_V1.participantPolicy },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Change when the selected Discussion participant should answer.', fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'participant', title: 'Agent participant', widget: 'json', required: true },
      { path: 'answerPolicy', title: 'Answer policy', widget: 'text', required: true },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.participant.policy.set'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.participant.policy.set'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'participants', 'policy', 'set'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.participant.remove', executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' },
    approval: { result: 'optional', flow: 'deferred' },
    title: 'Remove a discussion invitation',
    description: 'Remove a person’s direct grant, detach an existing Session, or archive a Discussion-owned model Session through ordinary Session lifecycle. Inherited Team and Group access remains explicit.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_participant_remove', voiceClientToolName: 'discussion_participant_remove' },
    serverTransport: { method: 'DELETE', path: DISCUSSION_HTTP_PATHS_V1.participant },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Remove the selected invitation from the Discussion.', fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'participant', title: 'Participant to remove', widget: 'json', required: true },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.participant.remove'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.participant.remove'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'participants', 'remove'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.leave', executionPlacement: 'account', approval: { result: 'optional', flow: 'deferred' },
    title: 'Leave a discussion',
    description: 'Remove only the present person’s direct invitation. An owner must transfer ownership or choose the existing archive operation; inherited access is not removed.',
    safety: 'safe', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_leave', voiceClientToolName: 'discussion_leave' },
    serverTransport: { method: 'POST', path: DISCUSSION_HTTP_PATHS_V1.leave },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { fields: [{ path: 'discussionId', title: 'Discussion id', widget: 'text', required: true }] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.leave'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.leave'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'leave'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.owner.transfer', executionPlacement: 'account', approval: { result: 'optional', flow: 'deferred' },
    irreversible: true,
    title: 'Transfer discussion ownership',
    description: 'The current owner transfers ownership to an eligible person in the same grant transaction. Cancelling approval preserves ownership.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_owner_transfer', voiceClientToolName: 'discussion_owner_transfer' },
    serverTransport: { method: 'PUT', path: DISCUSSION_HTTP_PATHS_V1.ownerTransfer },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    approvalPresentation: { summary: () => 'The selected person becomes the owner. You will need their help to transfer ownership back.' },
    inputHints: { fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'accountId', title: 'Successor Account id', widget: 'text', required: true },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.owner.transfer'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.owner.transfer'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'owner', 'transfer'], positionals: ['discussionId', 'accountId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.access.grants.list', executionPlacement: 'account', approval: { result: 'required' },
    title: 'Inspect discussion sharing',
    description: 'Read the Discussion’s effective access and explicit Account, Team and Group grants through the shared resource grant owner.',
    safety: 'safe', sideEffectClass: 'read', placements: [],
    bindings: { mcpToolName: 'discussion_access_grants_list', voiceClientToolName: 'discussion_access_grants_list' },
    serverTransport: { method: 'GET', path: DISCUSSION_HTTP_PATHS_V1.grants },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'See who can access this Discussion.', fields: [{ path: 'discussionId', title: 'Discussion id', widget: 'text', required: true }] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.access.grants.list'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.access.grants.list'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'access', 'grants', 'list'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.access.grants.set', executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'optional', flow: 'deferred' },
    title: 'Share Discussion',
    description: 'Set an explicit resource grant using the shared PrincipalRef and view/edit/admin policy. Source grants remain separate.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_access_grants_set', voiceClientToolName: 'discussion_access_grants_set' },
    serverTransport: { method: 'PUT', path: DISCUSSION_HTTP_PATHS_V1.grants },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Set an explicit resource grant using the shared PrincipalRef and view/edit/admin policy. Source grants remain separate.', fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'principal', title: 'Account, Team or Group', widget: 'json', required: true },
      { path: 'accessLevel', title: 'Access level', widget: 'text', required: true },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.access.grants.set'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.access.grants.set'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'access', 'grants', 'set'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
  {
    id: 'discussion.access.grants.remove', executionPlacement: 'account', approvalPolicy: { uiConfirmation: 'direct' }, approval: { result: 'optional', flow: 'deferred' },
    title: 'Remove discussion sharing',
    description: 'Remove an explicit resource grant through the same shared resource grant owner and current access checks.',
    safety: 'danger', sideEffectClass: 'write', changesAccount: true, placements: [],
    bindings: { mcpToolName: 'discussion_access_grants_remove', voiceClientToolName: 'discussion_access_grants_remove' },
    serverTransport: { method: 'DELETE', path: DISCUSSION_HTTP_PATHS_V1.grants },
    surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
    inputHints: { description: 'Remove the selected sharing grant from this Discussion.', fields: [
      { path: 'discussionId', title: 'Discussion id', widget: 'text', required: true },
      { path: 'principal', title: 'Account, Team or Group', widget: 'json', required: true },
    ] },
    inputSchema: DISCUSSION_ACTION_INPUT_SCHEMAS_V1['discussion.access.grants.remove'],
    outputSchema: DISCUSSION_ACTION_OUTPUT_SCHEMAS_V1['discussion.access.grants.remove'],
    cli: { acceptsServerId: true, commands: [{ path: ['discussions', 'access', 'grants', 'remove'], positionals: ['discussionId'], visibility: 'canonical' }] },
  } satisfies PreNormalizedActionSpec,
] as const));
}

export const DISCUSSION_ACTION_SPECS_V1: DiscussionActionSpecsV1 = lazyActionSpecArray(createDiscussionActionSpecsV1);
