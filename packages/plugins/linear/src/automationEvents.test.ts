import { describe, expect, it } from 'vitest';
import { normalizeLinearWebhookAutomationEvent } from './automationEvents.js';

const actor = { id: 'b5ea5f1f-8adc-4f52-b4bd-ab4e84cf51ba', type: 'user', name: 'Ana' };
const issue = { id: '539068e2-ae88-4d09-bd75-22eb4a59612f', identifier: 'LIN-1778',
  title: 'Fix webhook handling', url: 'https://linear.app/acme/issue/LIN-1778/fix-webhook-handling',
  team: { id: '72b2a2dc-6f4f-4423-9d34-24b5bd10634a', name: 'Engineering', key: 'LIN' } };
const config = { teamId: issue.team.id, teamName: issue.team.name, teamKey: issue.team.key,
  mentionHandle: '@happier', assigneeId: 'aacdca22-6266-4c0a-ab3c-8fa70a26765c' };

describe('Linear Automation webhook normalization', () => {
  it('projects a configured comment mention and its issue context', () => {
    expect(normalizeLinearWebhookAutomationEvent({ eventType: 'Comment', config, issue,
      body: { type: 'Comment', action: 'create', actor, createdAt: '2026-12-05T12:00:00Z',
        data: { id: '77217de3-fb52-4dad-bb9a-b356beb93de8', issueId: issue.id,
          body: 'Please ask @Happier to review this.' } } })).toMatchObject({
      kind: 'commentMentioned', issue: { identifier: 'LIN-1778', title: 'Fix webhook handling',
        url: issue.url, team: issue.team }, actor: { id: actor.id, name: actor.name },
      commentBody: 'Please ask @Happier to review this.',
    });
  });

  it('projects a fresh assignment but ignores unrelated updates and text fragments', () => {
    const assigned = { type: 'Issue', action: 'update', actor, createdAt: '2026-12-05T12:00:00Z',
      data: { ...issue, assigneeId: config.assigneeId }, updatedFrom: { assigneeId: null } };
    expect(normalizeLinearWebhookAutomationEvent({ eventType: 'Issue', config, body: assigned })).toMatchObject({
      kind: 'issueAssigned', issue: { identifier: issue.identifier, title: issue.title, team: issue.team },
    });
    expect(normalizeLinearWebhookAutomationEvent({ eventType: 'Issue', config,
      body: { ...assigned, updatedFrom: { title: 'Old title' } } })).toBeNull();
    const comment = { type: 'Comment', action: 'create', actor, createdAt: '2026-12-05T12:00:00Z',
      data: { id: 'comment-1', issueId: issue.id, body: 'Please ask @happierness.' } };
    expect(normalizeLinearWebhookAutomationEvent({ eventType: 'Comment', config, issue, body: comment })).toBeNull();
    expect(normalizeLinearWebhookAutomationEvent({ eventType: 'Comment', config, issue,
      body: { ...comment, actor: null } })).toBeNull();
  });
});
