import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { describe, expect, it, vi } from 'vitest';
import { getJiraEntry, scanJiraSource } from './operations.js';

const origin = 'https://work.atlassian.net';
const account = { service: { pluginId: 'happier.jira', localId: 'jira-account' }, accountId: 'account-1' };
const source = { pluginId: 'happier.jira', localId: 'jira-issues' };
const localRef = { kindId: 'issue', collisionScope: `jira:${origin}`, entryId: '10001' };
const instance = {
  ...createTriageSourceV1Fixture().configuredInstance,
  instance: { source, sourceInstanceId: '11111111-1111-4111-8111-111111111111' },
  binding: { purpose: 'jira-account', account },
  localInstanceKey: `${origin}#10000`,
  configuration: { v: 1 as const, token: JSON.stringify({ v: 1, projectId: '10000', involvement: 'mine' }) },
};

function makeIssue(id: string) {
  return {
    id,
    key: `ABC-${id}`,
    self: `${origin}/rest/api/3/issue/${id}`,
    fields: {
      summary: `Issue ${id}`,
      project: { id: '10000', key: 'ABC', name: 'Platform' },
      status: { id: '3', name: 'In progress', statusCategory: { id: 4, key: 'indeterminate', name: 'In Progress' } },
      issuetype: { id: '10002', name: 'Task', subtask: false },
      priority: { id: '2', name: 'High' },
      creator: { accountId: 'person-1', displayName: 'Amina' },
      assignee: { accountId: 'person-1', displayName: 'Amina' },
      watches: { isWatching: true, watchCount: 1 },
      created: '2026-10-01T12:00:00.000+0000',
      updated: '2026-10-18T12:00:00.000+0000',
    },
  };
}

describe('w29e jira scan and entry concurrency cost contracts', () => {
  it('runs viewer + search in parallel on page 1 and skips /myself on continuation pages', async () => {
    let page1InFlight = 0;
    let maxPage1InFlight = 0;
    let myselfCalls = 0;
    let trackingPage1 = true;

    const request = vi.fn(async (input: { url: string; method: string; body?: Uint8Array }) => {
      const url = new URL(input.url);
      if (trackingPage1) {
        page1InFlight += 1;
        maxPage1InFlight = Math.max(maxPage1InFlight, page1InFlight);
      }
      await new Promise((resolve) => setTimeout(resolve, 15));
      let body: unknown;
      if (url.pathname === '/rest/api/3/myself') {
        myselfCalls += 1;
        body = { accountId: 'person-1' };
      } else if (url.pathname === '/rest/api/3/search/jql') {
        const payload = JSON.parse(new TextDecoder().decode(input.body)) as { nextPageToken?: string };
        if (!payload.nextPageToken) {
          body = { issues: [makeIssue('10001')], isLast: false, nextPageToken: 'tok-2' };
        } else if (payload.nextPageToken === 'tok-2') {
          body = { issues: [makeIssue('10002')], isLast: false, nextPageToken: 'tok-3' };
        } else {
          body = { issues: [makeIssue('10003')], isLast: true };
        }
      }
      if (trackingPage1) page1InFlight -= 1;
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
        http: { request },
        connectedAccounts: {
          listAccounts: async () => ({ status: 'complete', accounts: [{ account, state: 'connected', displayName: 'Work Jira', connectedAccountOrigins: [origin] }] }),
          getBinding: async () => null,
          materializeListedAccount: async () => ({ kind: 'httpHeaders' as const, headers: { authorization: 'Basic fixture' } }),
        },
      },
    } as unknown as PluginInvocationContext;

    const page1 = await scanJiraSource({ v: 1, instance, page: { kind: 'initial', limit: 1 } }, context);
    trackingPage1 = false;
    expect(page1.kind).toBe('page');
    if (page1.kind !== 'page') throw new Error('expected page 1');
    const obs1 = page1.observations[0];
    expect(obs1 && 'viewer' in obs1 ? obs1.viewer.involvement : undefined).toEqual(['author', 'assignee', 'subscribed']);

    const page2 = await scanJiraSource({ v: 1, instance, page: { kind: 'continuation', continuation: page1.continuation } }, context);
    expect(page2.kind).toBe('page');
    if (page2.kind !== 'page') throw new Error('expected page 2');
    const obs2 = page2.observations[0];
    expect(obs2 && 'viewer' in obs2 ? obs2.viewer.involvement : undefined).toEqual(['author', 'assignee', 'subscribed']);

    const page3 = await scanJiraSource({ v: 1, instance, page: { kind: 'continuation', continuation: page2.continuation } }, context);
    expect(page3.kind).toBe('complete');

    expect(maxPage1InFlight).toBe(2);
    expect(myselfCalls).toBe(1);
  });

  it('fetches exact Jira issue and viewer concurrently in getJiraEntry', async () => {
    let inFlight = 0;
    let maxInFlight = 0;

    const request = vi.fn(async (input: { url: string }) => {
      const url = new URL(input.url);
      if (url.pathname.endsWith('/10001') || url.pathname === '/rest/api/3/myself') {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
      }
      const body = url.pathname === '/rest/api/3/myself'
        ? { accountId: 'person-1' }
        : url.pathname.endsWith('/editmeta')
          ? { fields: {} }
          : url.pathname.endsWith('/transitions')
            ? { transitions: [] }
            : makeIssue('10001');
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
        http: { request },
        connectedAccounts: {
          listAccounts: async () => ({ status: 'complete', accounts: [{ account, state: 'connected', displayName: 'Work Jira', connectedAccountOrigins: [origin] }] }),
          getBinding: async () => null,
          materializeListedAccount: async () => ({ kind: 'httpHeaders' as const, headers: { authorization: 'Basic fixture' } }),
        },
      },
    } as unknown as PluginInvocationContext;

    const result = await getJiraEntry({ v: 1, instance, localRef }, context);
    expect(result.kind).toBe('present');
    expect(maxInFlight).toBe(2);
  });
});
