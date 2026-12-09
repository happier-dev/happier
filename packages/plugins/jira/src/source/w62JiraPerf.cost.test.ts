import { describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';

import { readJiraDetail } from './detail.js';
import { jiraAdfText } from './model.js';

const origin = 'https://work.atlassian.net';
const account = { service: { pluginId: 'happier.jira', localId: 'jira-account' }, accountId: 'account-1' };
const source = { pluginId: 'happier.jira', localId: 'jira-issues' };
const ref = { kindId: 'issue', collisionScope: `jira:${origin}`, entryId: '10001' };
const instance = {
  ...createTriageSourceV1Fixture().configuredInstance,
  instance: { source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
  binding: { purpose: 'jira-account', account },
  localInstanceKey: `${origin}#10000`,
  configuration: { v: 1 as const, token: JSON.stringify({ v: 1, projectId: '10000', involvement: 'mine' }) },
};

const sampleIssue = {
  id: '10001',
  key: 'ABC-123',
  self: `${origin}/rest/api/3/issue/10001`,
  fields: {
    summary: 'Parallel detail test',
    project: { id: '10000', key: 'ABC', name: 'Platform' },
    status: { id: '3', name: 'In progress', statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' } },
    issuetype: { id: '10002', name: 'Task', subtask: false },
    priority: { id: '2', name: 'High' },
    creator: { accountId: 'person-1', displayName: 'Amina' },
    assignee: { accountId: 'person-1', displayName: 'Amina' },
    watches: { isWatching: true, watchCount: 2 },
    labels: ['reliability'],
    created: '2026-10-01T12:00:00.000+0000',
    updated: '2026-10-18T12:00:00.000+0000',
    description: {
      type: 'doc',
      version: 1,
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'Summary' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Body text' }, { type: 'hardBreak' }, { type: 'mention', attrs: { text: '@amina' } }] },
      ],
    },
  },
  schema: {},
};

describe('W62 jira perf cost contracts', () => {
  it('overlaps readExactJiraIssue and jiraViewer HTTP requests concurrently in readJiraDetail', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    const resolvers: Array<() => void> = [];

    const request = vi.fn(async (input: { url: string }) => {
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      await new Promise<void>((resolve) => {
        resolvers.push(resolve);
        if (resolvers.length >= 2) {
          for (const r of resolvers.splice(0)) r();
        } else {
          setTimeout(() => {
            for (const r of resolvers.splice(0)) r();
          }, 15);
        }
      });
      inFlight -= 1;
      const pathname = new URL(input.url).pathname;
      const body = pathname === '/rest/api/3/myself' ? { accountId: 'person-1' } : sampleIssue;
      return {
        status: 200,
        finalUrl: input.url,
        headers: {},
        body: new TextEncoder().encode(JSON.stringify(body)),
      };
    });

    const context = {
      signal: new AbortController().signal,
      services: {
        connectedAccounts: {
          listAccounts: vi.fn(async () => ({
            status: 'complete',
            accounts: [{ account, state: 'connected', displayName: 'Work Jira', connectedAccountOrigins: [origin] }],
          })),
          materializeListedAccount: vi.fn(async () => ({
            kind: 'httpHeaders',
            headers: { authorization: 'Basic fixture-only' },
          })),
        },
        http: { request },
      },
    } as unknown as PluginInvocationContext;

    const result = await readJiraDetail({ v: 1, instance, localRef: ref }, context);
    expect(result.kind).toBe('detail');
    if (result.kind === 'detail') {
      expect(result.body).toBe('Summary\nBody text\n@amina\n');
      expect(result.observation.viewer.involvement).toContain('author');
    }
    // Pre-fix: readExactJiraIssue finishes before jiraViewer starts (peakInFlight === 1).
    // Post-fix: Promise.all overlaps both independent reads (peakInFlight === 2).
    expect(peakInFlight).toBe(2);
  });

  it('preserves exact jiraAdfText projection for nested block and inline nodes', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'H1' }] },
        {
          type: 'blockquote',
          content: [
            {
              type: 'paragraph',
              content: [
                { type: 'text', text: 'See ' },
                { type: 'inlineCard', attrs: { url: 'https://example.test/1' } },
              ],
            },
          ],
        },
      ],
    };
    expect(jiraAdfText(doc)).toBe('H1\nSee https://example.test/1\n\n');
  });
});
