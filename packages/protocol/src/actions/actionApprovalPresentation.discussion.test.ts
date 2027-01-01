import { describe, expect, it } from 'vitest';

import { DiscussionPostInputV1Schema } from '../discussions/actions.js';
import { describeApprovalActionFields, projectApprovalReviewInput } from './actionApprovalPresentation.js';
import { getActionSpec } from './actionSpecs.js';

describe('Discussion message approval', () => {
  it('shows Channel delivery names for the exact reviewed reply while retaining opaque routing as technical details', () => {
    const actionArgs = getActionSpec('discussion.reply').inputSchema.parse({
      discussionId: 'discussion-id', replyTarget: { kind: 'message', messageId: 'message-id' },
      content: { v: 1, parts: [{ t: 'text', text: 'Ready for review.' }] },
    });
    const context = { discussionReplyDestination: { discussionId: 'discussion-id', messageId: 'message-id',
      connectionName: 'Team mailbox', conversationName: 'Release planning' } };
    const presentation = describeApprovalActionFields({ actionId: 'discussion.reply', actionArgs, context, status: 'open' });
    expect(presentation.unrepresentable).toBeNull();
    const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(visible).toEqual(expect.arrayContaining([
      expect.objectContaining({ title: 'Connection', value: 'Team mailbox' }),
      expect.objectContaining({ title: 'Conversation', value: 'Release planning' }),
      expect.objectContaining({ title: 'Reply', value: 'Ready for review.' }),
    ]));
    expect(JSON.stringify(visible)).not.toContain('discussion-id');
    expect(JSON.stringify(visible)).not.toContain('message-id');
    const unrelated = describeApprovalActionFields({ actionId: 'discussion.reply', actionArgs,
      context: { discussionReplyDestination: { ...context.discussionReplyDestination, messageId: 'different-message' } } });
    expect(JSON.stringify(unrelated.rows)).not.toContain('Team mailbox');
    const projected = getActionSpec('discussion.reply').approvalPresentation?.projectInput?.(actionArgs, context);
    const reentered = describeApprovalActionFields({ actionId: 'discussion.reply', actionArgs: projected, context });
    expect(reentered.unrepresentable?.reason).toBe('missing_required_context');
    expect(JSON.stringify(reentered.rows)).not.toContain('Team mailbox');
  });

  it.each(['executed', 'rejected'] as const)('shows the exact Channel destination after a reply is %s without storing its names', status => {
    const actionId = 'discussion.reply';
    const spec = getActionSpec(actionId);
    const actionArgs = spec.inputSchema.parse({
      discussionId: 'discussion-id', replyTarget: { kind: 'message', messageId: 'message-id' },
      localId: 'retry-id', content: { v: 1, parts: [{ t: 'text', text: 'Ready for review.' }] },
    });
    const storedReview = projectApprovalReviewInput(spec, actionArgs);
    const destination = { discussionId: 'discussion-id', messageId: 'message-id',
      connectionName: 'Team mailbox', conversationName: 'Release planning' };
    const request = { actionId, actionArgs: storedReview, status };
    const presentation = describeApprovalActionFields({ ...request, context: { discussionReplyDestination: destination } });
    expect(presentation.unrepresentable).toBeNull();
    expect(presentation.rows.filter(row => row.kind !== 'value' || !row.technical)).toEqual([
      expect.objectContaining({ title: 'Connection', value: 'Team mailbox' }),
      expect.objectContaining({ title: 'Conversation', value: 'Release planning' }),
      expect.objectContaining({ title: 'Reply', value: 'Ready for review.' }),
    ]);
    expect(storedReview).toEqual(actionArgs);
    for (const otherDestination of [undefined, { ...destination, messageId: 'different-message' }]) {
      const other = describeApprovalActionFields({ ...request, context: { discussionReplyDestination: otherDestination } });
      expect(other.rows.map(row => row.path)).not.toContain('deliveryConnection');
      expect(other.rows.map(row => row.path)).not.toContain('deliveryConversation');
    }
  });
  it.each(['discussion.post', 'discussion.reply'] as const)('keeps %s routing and retry identities out of the readable draft', actionId => {
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
      discussionId: 'cmw71uacn00bvmc5wlr1nwuze',
      localId: 'reply-v1:6DQIvaaGNqcJyOWw0fhsFp6LGIgJzKWzohMKKgZIkDU',
      replyTarget: { kind: 'message', messageId: 'cmw71uagq00bxmc5wo1hqg2xb' },
      content: { v: 1, parts: [{ t: 'text', text: 'Run two practice mornings before opening.' }] },
    });
    const presentation = describeApprovalActionFields({ actionId, actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(JSON.stringify(visible)).toContain('Run two practice mornings before opening.');
    // A named reference reads by its title; its id is not a readable value.
    const literal = visible.filter(row => row.kind !== 'value' || !row.reference);
    for (const identity of ['cmw71uacn00bvmc5wlr1nwuze', 'reply-v1:6DQIvaaGNqcJyOWw0fhsFp6LGIgJzKWzohMKKgZIkDU', 'cmw71uagq00bxmc5wo1hqg2xb']) {
      expect(JSON.stringify(literal)).not.toContain(identity);
    }
  });

  it.each([['discussion.post', 'Message'], ['discussion.reply', 'Reply']] as const)('reads a %s draft as one %s row, never its structured parts', (actionId, title) => {
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
      discussionId: 'd-1', localId: 'l-1', replyTarget: { kind: 'message', messageId: 'm-1' },
      content: { v: 1, parts: [{ t: 'text', text: 'Run two practice mornings.' }] },
    });
    const presentation = describeApprovalActionFields({ actionId, actionArgs });
    const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(visible).toEqual([
      // A post names its destination Discussion; a reply reads its destination through the Channel projection.
      ...(actionId === 'discussion.post' ? [expect.objectContaining({ path: 'discussionId', reference: { kind: 'discussion', id: 'd-1' } })] : []),
      expect.objectContaining({ path: 'content.parts.[].text', title, value: 'Run two practice mornings.' }),
    ]);
  });

  it.each([['discussion.post', 'Message'], ['discussion.reply', 'Reply']] as const)('reads the words of a Design comment sent by %s', (actionId, title) => {
    const revision = { headerVersion: 1, bodyVersion: 1 };
    const actionArgs = getActionSpec(actionId).inputSchema.parse({
      discussionId: 'd-1', localId: 'l-1', replyTarget: { kind: 'message', messageId: 'm-1' },
      content: { kind: 'canvas_node_comment', node: { v: 1, ref: { serverId: 'home', artifactId: 'design' }, baseRevision: revision,
        frameId: 'frame', frameRevision: 1, nodeId: 'title' }, content: { v: 1, parts: [{ t: 'text', text: 'Yes, it is ours.' }] } },
    });
    const visible = describeApprovalActionFields({ actionId, actionArgs }).rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(visible).toContainEqual(expect.objectContaining({ title, value: 'Yes, it is ours.' }));
  });

  it('shows the proposed before/after and reason without passage routing or retry identities', () => {
    const actionArgs = getActionSpec('doc.edit.propose').inputSchema.parse({
      target: { ref: { kind: 'doc', artifactId: 'doc-1', serverId: 'home-1' },
        revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 3 }, quote: 'Old' },
      baseRevision: { headerVersion: 1, bodyVersion: 1 }, before: 'Old', after: 'New', reason: 'Clarify the wording',
      discussionRef: { serverId: 'home-1', discussionId: 'discussion-1' },
      replyTo: { kind: 'discussion', discussion: { serverId: 'home-1', discussionId: 'discussion-1' }, messageId: 'message-1' },
      localId: 'proposal-retry-1',
    });
    const presentation = describeApprovalActionFields({ actionId: 'doc.edit.propose', actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
    for (const value of ['Old', 'New', 'Clarify the wording']) expect(JSON.stringify(visible)).toContain(value);
    for (const identity of ['doc-1', 'home-1', 'discussion-1', 'message-1', 'proposal-retry-1']) {
      expect(JSON.stringify(visible)).not.toContain(identity);
    }
  });

  it('reads an inbound message and its outside sender and conversation without routing or document structure', () => {
    const actionArgs = DiscussionPostInputV1Schema.parse({
      discussionId: 'discussion-1', localId: 'channels:9:binding-1:delivery-1',
      content: { v: 1, parts: [{ t: 'text', text: 'Can you check the invoice?' }],
        externalSource: { kind: 'channel', providerPluginId: 'happier.channel.email',
          conversationDisplayName: 'Acme billing', senderDisplayName: 'Jordan from Acme',
          inputLocalId: 'channels:9:binding-1:original-delivery' } },
    });
    const presentation = describeApprovalActionFields({ actionId: 'discussion.post', actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(visible).toEqual([
      // The Happier destination reads by its title (FIN-QA-XACCOUNT); the outside conversation by its own name.
      { kind: 'value', path: 'discussionId', title: 'Discussion', value: 'discussion-1', reference: { kind: 'discussion', id: 'discussion-1' } },
      { kind: 'value', path: 'content.externalSource.senderDisplayName', title: 'From', value: 'Jordan from Acme' },
      { kind: 'value', path: 'content.externalSource.conversationDisplayName', title: 'Conversation', value: 'Acme billing' },
      { kind: 'value', path: 'content.parts.[].text', title: 'Message', value: 'Can you check the invoice?' },
    ]);
    expect(JSON.stringify(visible)).not.toContain('binding-1');
    expect(JSON.stringify(visible)).not.toContain('happier.channel.email');
  });

  it('keeps ordinary authored text and document proposals reviewable', () => {
    for (const content of [
      { v: 1, parts: [{ t: 'text', text: 'The invoice is ready.' }] },
      { kind: 'doc_edit_proposal', proposal: {
        target: { ref: { kind: 'doc', artifactId: 'doc-1', serverId: 'home-1' },
          revision: { headerVersion: 1, bodyVersion: 1 }, range: { start: 0, end: 3 }, quote: 'Old' },
        baseRevision: { headerVersion: 1, bodyVersion: 1 }, before: 'Old', after: 'New', reason: 'Clarify the wording',
      } },
    ]) {
      const actionArgs = DiscussionPostInputV1Schema.parse({ discussionId: 'discussion-1', content });
      const presentation = describeApprovalActionFields({ actionId: 'discussion.post', actionArgs });
      expect(presentation.unrepresentable).toBeNull();
      const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
      expect(JSON.stringify(visible)).toContain('parts' in content ? 'The invoice is ready.' : 'Clarify the wording');
      // The destination Discussion is named, never left out (an ordinary post had no destination at all).
      expect(visible).toContainEqual(expect.objectContaining({ path: 'discussionId', title: 'Discussion',
        reference: { kind: 'discussion', id: 'discussion-1' } }));
    }
  });

  it('retains attachments and mentioned people beside an inbound message', () => {
    const blobId = '762847e4-14cb-45c2-9e3a-06db902a417a';
    const actionArgs = DiscussionPostInputV1Schema.parse({ discussionId: 'discussion-1',
      content: { v: 1, externalSource: { kind: 'channel', providerPluginId: 'happier.channel.email',
        conversationDisplayName: 'Acme billing', senderDisplayName: 'Jordan from Acme' }, parts: [
        { t: 'text', text: 'Please review ' },
        { t: 'mention', participant: { kind: 'account', accountId: 'person-1' } },
        { t: 'attachment', attachment: { kind: 'file', id: blobId, name: 'invoice.pdf',
          file: { blobId, mime: 'application/pdf', sizeBytes: 3, sha256: 'a'.repeat(64) } } },
      ] },
    });
    const presentation = describeApprovalActionFields({ actionId: 'discussion.post', actionArgs });
    expect(presentation.unrepresentable).toBeNull();
    const visible = presentation.rows.filter(row => row.kind !== 'value' || !row.technical);
    expect(visible).toContainEqual(expect.objectContaining({ path: 'content.parts.[].text', value: 'Please review' }));
    expect(JSON.stringify(visible)).toContain('invoice.pdf');
    expect(JSON.stringify(visible)).toContain('person-1');
    expect(JSON.stringify(visible)).not.toContain('"label":"T"');
  });
});

it('says who a second opinion asks and who can read its source from then on, by name', () => {
  const session = (sessionId: string) => ({ serverId: 'home', sessionId });
  const source = { kind: 'session', message: { kind: 'session', session: session('answered'), messageId: 'answer' } };
  const selection = { kind: 'session', session: session('reviewer') };
  const broader = { ok: false, reason: 'destination_audience_broader' };
  const selectedQuote = '```\n  alder,\n    birch,\n```';
  const { rows, unrepresentable } = describeApprovalActionFields({ actionId: 'discussion.second_opinion.start', actionArgs: {
    source, title: 'Second opinion', question: 'Is that right?', intent: 'ask', reviewers: [{ selection }], selectedQuote,
    participants: [{ kind: 'account', accountId: 'bob' }],
    retry: { creationLocalId: 'retry-create', quoteLocalId: 'retry-quote', questionLocalId: 'retry-question' },
    confirmedPreview: { source, sourceAudienceAccountIds: ['alice', 'dave'], sourceContentReady: true,
      discussionAudienceAccountIds: ['alice', 'bob', 'carol', 'dave'], additionalDiscussionAccountIds: ['carol', 'dave'],
      missingDiscussionSourceAccountIds: ['bob', 'carol'], discussionDisclosure: broader, canGrantSource: true,
      reviewers: [{ selection, sourceAccess: 'read', runtimeAccountId: 'carol', audienceAccountIds: ['alice', 'bob', 'carol', 'dave'],
        missingSourceAccountIds: ['bob', 'carol'], canGrantSource: true, disclosure: broader }] } } });
  expect(unrepresentable).toBeNull();
  const named = rows.flatMap(row => row.kind === 'value'
    ? [row.reference, ...(row.entries ?? []).map(entry => entry.reference)].flatMap(reference => reference ? [[row.path, reference]] : []) : []);
  expect(named).toEqual([
    ['sourceSession', { kind: 'session', id: 'answered' }],
    ['reviewerSessions', { kind: 'session', id: 'reviewer' }],
    ['participants', { kind: 'account', id: 'bob' }],
    ['addedPeople', { kind: 'account', id: 'carol' }],
    ['addedPeople', { kind: 'account', id: 'dave' }],
    ['newReaders', { kind: 'account', id: 'bob' }],
    ['newReaders', { kind: 'account', id: 'carol' }],
  ]);
  // Every id on the card names somebody; the retry identities and the check itself are not for reading.
  expect(rows).toContainEqual(expect.objectContaining({ path: 'quote', value: selectedQuote }));
  expect(rows.map(row => row.path)).toEqual(['question', 'sourceSession', 'quote', 'reviewerSessions', 'participants', 'addedPeople', 'newReaders', 'title']);
});

it('keeps the approved computer and folder beside each reviewer preset', () => {
  const source = { kind: 'session' as const, message: { kind: 'session' as const,
    session: { serverId: 'home', sessionId: 'answered' }, messageId: 'answer' } };
  const makeReviewer = (presetId: string, presetName: string, machineId: string, path: string) => ({
    selection: { kind: 'agent' as const, choice: { kind: 'preset' as const, presetId, presetName },
      placement: { executionTarget: { serverId: 'home', machineId }, directory: { kind: 'path' as const, path } } },
    participantSlotId: `reviewer-${machineId}`,
  });
  const reviewers = [
    makeReviewer('builtin:code', 'Code', 'laptop', '/work/source'),
    makeReviewer('review-profile', 'Review', 'office', '/srv/review'),
  ];
  const { rows, unrepresentable } = describeApprovalActionFields({ actionId: 'discussion.second_opinion.start', actionArgs: {
    intent: 'ask', source, title: 'Second opinion', question: 'Does the validation cover this?',
    reviewers, retry: { creationLocalId: 'retry-create', quoteLocalId: 'retry-quote', questionLocalId: 'retry-question' },
    confirmedPreview: { source, sourceAudienceAccountIds: ['alice'], sourceContentReady: true,
      discussionAudienceAccountIds: ['alice'], missingDiscussionSourceAccountIds: [],
      discussionDisclosure: { ok: true }, canGrantSource: true, reviewers: reviewers.map(({ selection, participantSlotId }) => ({
        selection, participantSlotId, sourceAccess: 'read', runtimeAccountId: 'alice', audienceAccountIds: ['alice'],
        missingSourceAccountIds: [], canGrantSource: true, disclosure: { ok: true },
      })) },
  } });
  expect(unrepresentable).toBeNull();
  const starts = rows.find(row => row.kind === 'value' && row.path === 'reviewers');
  const entries = starts?.kind === 'value' ? starts.entries ?? [] : [];
  // Each reviewer leads with its name, its own facts beneath it; what the request recorded besides stays technical.
  const preset = (id: string, displayName: string, machine: string, folder: string) => [
    expect.objectContaining({ label: 'Preset', value: id, depth: 0, reference: { kind: 'launchProfile', id, displayName } }),
    expect.objectContaining({ label: 'Computer', value: machine, depth: 1, reference: { kind: 'machine', id: machine, serverId: 'home',
      unavailableWithoutName: true } }),
    expect.objectContaining({ label: 'Folder', value: folder, depth: 1 }),
  ];
  expect(entries.filter(entry => !entry.technical)).toEqual([
    ...preset('builtin:code', 'Code', 'laptop', '/work/source'),
    ...preset('review-profile', 'Review', 'office', '/srv/review'),
  ]);
  expect(entries.filter(entry => entry.technical).map(entry => entry.value)).toEqual(['Code', 'Review']);
});
