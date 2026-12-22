import { describe, expect, it } from 'vitest';
import { CanvasEditProposalV1Schema, DocEditProposalV1Schema, DocPassageRefV1Schema } from './artifactCollaborationV1.js';
import { DocCommentReplyInputV1Schema, prepareCanvasDiscussionMutationV1, prepareDocDiscussionMutationV1 } from './artifactCollaborationActionsV1.js';
import { DOC_COLLABORATION_ACTION_SPECS_V1 } from '../actions/specs/docCollaboration.js';
import { requiresPresentUserExecutionAuthorityForActionInputV1, resolveCredentialActionAdmissionV1 } from '../actions/decisionAuthority.js';
import { isAgentInitiatedApprovalRequiredByDefault } from '../actions/actionApprovalPolicy.js';
import { DiscussionMessageContentV1Schema } from '../discussions/content.js';
import { DiscussionReplyTargetV1Schema } from '../discussions/replyTargets.js';
import { normalizeStrictJsonValue } from '../json/strictJsonValue.js';

const passage = {
  ref: { kind: 'doc' as const, artifactId: 'doc-1', serverId: 'home-1' },
  revision: { headerVersion: 2, bodyVersion: 3 },
  range: { start: 8, end: 13 },
  quote: 'again',
};

it('retains the exact canvas node in authored content and only its Artifact revision in routing', () => {
  const ref = { serverId: 'home-1', artifactId: 'design-1' };
  const revision = { headerVersion: 2, bodyVersion: 3 };
  const node = { v: 1, ref, baseRevision: revision, frameId: 'frame-1', frameRevision: 7, nodeId: 'node-1' };
  const content = { kind: 'canvas_node_comment', node, content: { v: 1, parts: [{ t: 'text', text: 'Widen this label' }] } };
  const replyTarget = { kind: 'canvas_node', canvas: { ref, revision } };
  expect(DiscussionMessageContentV1Schema.parse(content)).toEqual(content);
  expect(DiscussionReplyTargetV1Schema.parse(replyTarget)).toEqual(replyTarget);
  expect(DiscussionReplyTargetV1Schema.safeParse({ ...replyTarget, canvas: { ...replyTarget.canvas, nodeId: node.nodeId } }).success).toBe(false);
  expect(DiscussionMessageContentV1Schema.safeParse({ ...content, node: { ...node, frameRevision: 0 } }).success).toBe(false);
});

it('creates a pinned canvas thread and addresses only the selected Session on an exact reply', () => {
  const ref = { serverId: 'home-1', artifactId: 'design-1' };
  const baseRevision = { headerVersion: 2, bodyVersion: 3 };
  const target = { v: 1, ref, baseRevision, frameId: 'frame-1', frameRevision: 7, nodeId: 'label' };
  const content = { v: 1, parts: [{ t: 'text', text: 'Widen this label' }] };
  const initial = { target, localId: 'comment-1', content };
  expect(prepareCanvasDiscussionMutationV1(initial, ref.serverId)).toMatchObject({ actionId: 'discussion.create', input: {
    anchor: { kind: 'canvas', canvas: { ref, revision: baseRevision } },
    firstMessage: { content: { kind: 'canvas_node_comment', node: target, content } },
  } });
  const reply = { ...initial, parentMessageRef: { kind: 'discussion',
    discussion: { serverId: ref.serverId, discussionId: 'design-thread' }, messageId: 'comment-1' } };
  expect(prepareCanvasDiscussionMutationV1(reply, ref.serverId, 'reviewer')).toMatchObject({ actionId: 'discussion.reply', input: {
    discussionId: 'design-thread', mentionedSessionIds: ['reviewer'],
    content: { kind: 'canvas_node_comment', node: target,
      content: { parts: [{ t: 'mention', participant: { kind: 'session', sessionId: 'reviewer' } }, ...content.parts] } },
    replyTarget: { kind: 'message', messageId: 'comment-1' },
  } });
  expect(() => prepareCanvasDiscussionMutationV1(initial, 'different-home')).toThrow();
  expect(() => prepareCanvasDiscussionMutationV1(initial, ref.serverId, 'reviewer')).toThrow();
});

it('creates an unpinned note on the exact canvas revision without fabricating a node', () => {
  const ref = { serverId: 'home-1', artifactId: 'design-1' };
  const baseRevision = { headerVersion: 2, bodyVersion: 3 };
  const target = { v: 1, ref, baseRevision };
  const content = { v: 1, parts: [{ t: 'text', text: 'Increase visual hierarchy' }] };
  const prepared = prepareCanvasDiscussionMutationV1({ target, localId: 'judge-note-1', content }, ref.serverId);
  expect(prepared).toMatchObject({ actionId: 'discussion.create', input: {
    anchor: { kind: 'canvas', canvas: { ref, revision: baseRevision } },
    firstMessage: { localId: 'judge-note-1', content,
      replyTarget: { kind: 'canvas_node', canvas: { ref, revision: baseRevision } } },
  } });
  expect(() => prepareCanvasDiscussionMutationV1({ target, localId: 'judge-note-1', content }, 'another-home')).toThrow();
  expect(() => prepareCanvasDiscussionMutationV1({ target: { ...target, frameId: 'partial-pin' },
    localId: 'judge-note-1', content }, ref.serverId)).toThrow();
});

it.each([
  ['unpinned', {}],
  ['pinned', { frameId: 'review', frameRevision: 4, nodeId: 'heading' }],
])('prepares an ID-free %s note for the ordinary Discussion create Action', (_name, pin) => {
  const ref = { serverId: 'home-1', artifactId: 'design-1' };
  const baseRevision = { headerVersion: 2, bodyVersion: 3 };
  const target = { v: 1, ref, baseRevision, ...pin };
  const content = { v: 1, parts: [{ t: 'text', text: 'Increase visual hierarchy' }] };
  const canvas = { ref, revision: baseRevision };
  const prepared = prepareCanvasDiscussionMutationV1({ target, content }, ref.serverId);

  expect(prepared).toEqual({ actionId: 'discussion.create', input: {
    title: 'Design comments',
    anchor: { kind: 'canvas', canvas },
    firstMessage: {
      content: 'frameId' in pin ? { kind: 'canvas_node_comment', node: target, content } : content,
      replyTarget: { kind: 'canvas_node', canvas },
    },
  } });
});

it('retains a closed visual candidate with stable operations and without decision authority', () => {
  const proposal = { v: 1, target: { v: 1, ref: { serverId: 'home', artifactId: 'work' },
    baseRevision: { headerVersion: 1, bodyVersion: 1 }, frameId: 'frame', frameRevision: 1, nodeId: 'label' },
    operations: [{ op: 'set_text', nodeId: 'label', text: 'New label' }], rationale: 'Shorten the label' };
  expect(CanvasEditProposalV1Schema.parse(proposal)).toEqual(proposal);
  expect(CanvasEditProposalV1Schema.safeParse({ ...proposal, operations: [{ op: 'insert_html', parentId: 'label', html: '<div />' }] }).success).toBe(false);
  expect(CanvasEditProposalV1Schema.safeParse({ ...proposal, disposition: 'accepted' }).success).toBe(false);
});

it.each([undefined, 'Shorten the label'])('prepares strict JSON for a canvas proposal with rationale %s', rationale => {
  const ref = { serverId: 'home', artifactId: 'work' };
  const baseRevision = { headerVersion: 2, bodyVersion: 3 };
  const target = { v: 1, ref, baseRevision, frameId: 'frame', frameRevision: 7, nodeId: 'label' };
  const operations = [{ op: 'set_text', nodeId: 'label', text: 'New label' }];
  const reason = rationale === undefined ? {} : { rationale };
  const proposal = { target, operations, ...reason, localId: 'proposal' };
  const content = { kind: 'canvas_edit_proposal', proposal: { v: 1, target, operations, ...reason } };
  const create = prepareCanvasDiscussionMutationV1(proposal, ref.serverId);
  expect(create.actionId).toBe('discussion.create');
  expect(normalizeStrictJsonValue(create.input)).toMatchObject({ firstMessage: { content } });
  const parentMessageRef = { kind: 'discussion', discussion: { serverId: ref.serverId, discussionId: 'thread' }, messageId: 'root' };
  const reply = prepareCanvasDiscussionMutationV1({ ...proposal, parentMessageRef }, ref.serverId);
  expect(reply.actionId).toBe('discussion.reply');
  expect(normalizeStrictJsonValue(reply.input)).toMatchObject({ content });
});

describe('Doc collaboration authored content', () => {
  it('classifies initial invitations as present-user sharing while preserving ordinary comments and agent Ask', () => {
    const spec = DOC_COLLABORATION_ACTION_SPECS_V1.find(spec => spec.id === 'doc.comment.reply')!;
    const ordinary = { target: passage, localId: 'comment', content: { v: 1, parts: [{ t: 'text', text: 'Review' }] } };
    const inviting = { ...ordinary, participants: [{ kind: 'session', sessionId: 'reviewer' }] };
    expect(requiresPresentUserExecutionAuthorityForActionInputV1(spec, inviting)).toBe(true);
    expect(requiresPresentUserExecutionAuthorityForActionInputV1(spec, ordinary)).toBe(false);
    expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation', grant: null,
      surface: 'api', hasExternalCredential: true, actionInput: inviting })).toEqual({ ok: false, errorCode: 'present_user_required' });
    expect(resolveCredentialActionAdmissionV1({ spec, authority: 'account_automation', grant: null,
      surface: 'api', hasExternalCredential: true, actionInput: ordinary })).toEqual({ ok: true });
    expect(resolveCredentialActionAdmissionV1({ spec, authority: 'present_user', grant: null,
      surface: 'ui', actionInput: inviting })).toEqual({ ok: true });
    expect(isAgentInitiatedApprovalRequiredByDefault('doc.comment.reply')).toBe(true);
  });

  it('retains explicit initial Session invitations only when creating a passage Discussion', () => {
    const input = { target: passage, localId: 'initial-comment', content: { v: 1, parts: [{ t: 'text', text: 'Review' }] },
      participants: [{ kind: 'session', sessionId: 'selected-session' }] };
    const parsed = DocCommentReplyInputV1Schema.parse(input);
    expect(prepareDocDiscussionMutationV1('doc.comment.reply', parsed, 'home-1'))
      .toMatchObject({ actionId: 'discussion.create', input: { participants: input.participants,
        anchor: { kind: 'doc', doc: { ref: passage.ref, revision: passage.revision } },
        firstMessage: { localId: input.localId, content: { kind: 'doc_passage_comment', passage } } } });
    const discussion = { serverId: 'home-1', discussionId: 'thread' };
    expect(DocCommentReplyInputV1Schema.safeParse({ ...input, discussionRef: discussion }).success).toBe(false);
    expect(DocCommentReplyInputV1Schema.safeParse({ ...input,
      parentMessageRef: { kind: 'discussion', discussion, messageId: 'root' } }).success).toBe(false);
    expect(DocCommentReplyInputV1Schema.safeParse({ ...input, participants: [], discussionRef: discussion }).success).toBe(true);
  });

  it('retains the exact source occurrence and full revision without treating context as authority', () => {
    expect(DocPassageRefV1Schema.parse({ ...passage, prefix: 'again / ', suffix: '!' }))
      .toEqual({ ...passage, prefix: 'again / ', suffix: '!' });
    expect(DocPassageRefV1Schema.safeParse({ ...passage, range: { start: 13, end: 8 } }).success).toBe(false);
    expect(DocPassageRefV1Schema.safeParse({ ...passage, quote: 'different' }).success).toBe(false);
    expect(DocPassageRefV1Schema.safeParse({ ...passage, ref: { ...passage.ref, accountId: 'forged' } }).success).toBe(false);
    expect(DocPassageRefV1Schema.safeParse({ ...passage, range: { ...passage.range, unit: 'dom' } }).success).toBe(false);
  });

  it('admits replacement or deletion only on the exact quoted revision basis', () => {
    const proposal = { target: passage, baseRevision: passage.revision, before: 'again', after: '', reason: 'Remove repetition' };
    expect(DocEditProposalV1Schema.parse(proposal)).toEqual(proposal);
    expect(DocEditProposalV1Schema.safeParse({ ...proposal, baseRevision: { headerVersion: 3, bodyVersion: 3 } }).success).toBe(false);
    expect(DocEditProposalV1Schema.safeParse({ ...proposal, before: 'other' }).success).toBe(false);
    expect(DocEditProposalV1Schema.safeParse({ ...proposal, decidedBy: { accountId: 'forged', atMs: 1 } }).success).toBe(false);
  });

  it('counts UTF-16 code units rather than Unicode code points', () => {
    expect(DocPassageRefV1Schema.safeParse({ ...passage, range: { start: 0, end: 2 }, quote: '😀' }).success).toBe(true);
    expect(DocPassageRefV1Schema.safeParse({ ...passage, range: { start: 0, end: 1 }, quote: '😀' }).success).toBe(false);
  });
});
