import { describe, expect, it } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { AgentExternalSessionsInvocation } from '@happier-dev/plugin-sdk/sessions/external';

import { activate } from '../../activate.js';
import { PLUGIN_MANIFEST } from '../../manifest.js';

const source = { kind: 'devinCloud', accountId: 'selected-account' };
const organizationId = 'org-selected';

function session(sessionId: string, org = organizationId) {
  return {
    session_id: sessionId, org_id: org, url: `https://app.devin.ai/sessions/${sessionId}`,
    title: `Title ${sessionId}`, created_at: 1700000000, updated_at: 1700000001,
    status: 'finished', acus_consumed: 0, pull_requests: [],
  };
}

async function setup(responses: readonly unknown[], materialFacts = { organizationId }) {
  const activation = await createPluginTestkit({ manifest: PLUGIN_MANIFEST, module: { activate } });
  const registered = activation.registration('agents', 'devin');
  const paths: string[] = [];
  const invocation: AgentExternalSessionsInvocation = {
    signal: new AbortController().signal,
    // The activated reader must use only the selected account's managed HTTP read.
    exec: {} as AgentExternalSessionsInvocation['exec'],
    ripgrep: { run: async () => { throw new Error('Unexpected packaged tool'); } },
    managedEndpointRead: Object.assign(async () => { throw new Error('Expected the admitted account read'); }, {
      fromConnectedAccount: async ({ pathAndQuery }: { pathAndQuery: (facts: typeof materialFacts) => string }) => {
        paths.push(pathAndQuery(materialFacts));
        const payload = JSON.stringify(responses[paths.length - 1]);
        return { ok: true, status: 200, statusText: 'OK', headers: {}, body: new Response(payload).body };
      },
    }),
  };
  const list = (cursor?: string) => registered!.externalSessions!.listCandidates({
    ...invocation, source, maxItems: 1, maxSerializedBytes: 4096, cursor,
  });
  const identity = { source, remoteSessionId: 'hosted/session' };
  const link = () => registered!.externalSessions!.resolveLinkIdentity({ ...invocation, ...identity });
  const linked = () => registered!.externalSessions!.resolveLinkedIdentity({ ...invocation, ...identity, linkData: {} });
  const history = (cursor?: string) => registered!.externalSessions!.pageTranscript({
    ...invocation, ...identity, direction: 'newer', maxItems: 1, maxSerializedBytes: 4096, cursor,
  });
  const after = (cursor: string) => registered!.externalSessions!.readAfterTranscript({
    ...invocation, ...identity, maxItems: 1, maxSerializedBytes: 4096, cursor,
  });
  return { activation, list, link, linked, history, after, paths };
}

describe('activated Devin Cloud External Sessions Browse', () => {
  it('lists only the selected organization and serves its opaque second page', async () => {
    const { activation, list, paths } = await setup([
      { items: [session('first')], has_next_page: true, end_cursor: 'vendor/next' },
      { items: [session('second')], has_next_page: false, end_cursor: 'last-row' },
    ]);
    try {
      const first = await list();
      expect(first).toMatchObject({ ok: true, value: {
        candidates: [{ remoteSessionId: 'first', title: 'Title first', updatedAtMs: 1700000001000 }],
        nextCursor: 'vendor/next',
      } });
      expect(await list('vendor/next')).toMatchObject({ ok: true, value: {
        candidates: [{ remoteSessionId: 'second' }], nextCursor: null,
      } });
      expect(paths).toEqual([
        '/v3/organizations/org-selected/sessions?first=1',
        '/v3/organizations/org-selected/sessions?first=1&after=vendor%2Fnext',
      ]);
    } finally { await activation.dispose(); }
  });

  it('refuses a cross-organization row without returning the other candidate', async () => {
    const { activation, list, paths } = await setup([
      { items: [session('foreign', 'org-other')], has_next_page: false },
    ]);
    try {
      expect(await list()).toMatchObject({ ok: false, code: 'format_unsupported' });
      expect(paths).toEqual(['/v3/organizations/org-selected/sessions?first=1']);
    } finally { await activation.dispose(); }
  });
});

describe('activated Devin Cloud Link and history', () => {
  it('links the exact hosted Session and reads its ordered history over the admitted account', async () => {
    const { activation, link, linked, history, after, paths } = await setup([
      session('hosted/session'),
      { items: [{ event_id: 'event-1', source: 'user', message: 'User prompt', created_at: 1700000000 }],
        has_next_page: true, end_cursor: 'vendor/continue' },
      { items: [{ event_id: 'event-2', source: 'devin', message: 'Devin reply', created_at: 1700000001 }],
        has_next_page: false, end_cursor: 'vendor/tail' },
    ]);
    try {
      const identity = { ok: true, value: { source, remoteSessionId: 'hosted/session', linkData: {} } };
      expect(await link()).toEqual(identity);
      expect(await linked()).toEqual(identity);
      const first = await history();
      expect(first).toEqual({ ok: true, value: {
        items: [{ id: 'event-1', createdAtMs: 1700000000000, messageRole: 'user',
          raw: { role: 'user', content: { type: 'text', text: 'User prompt' } } }],
        nextCursor: expect.any(String), tailCursor: expect.any(String), hasMore: true, truncated: false,
      } });
      if (!first.ok || !first.value.tailCursor) throw new Error('Expected a ReadAfter frontier');
      expect(first.value.tailCursor).toBe(first.value.nextCursor);
      expect(await after(first.value.tailCursor)).toMatchObject({ ok: true, value: {
        outcome: 'advanced', boundary: 'hosted/session',
        items: [{ id: 'event-2', createdAtMs: 1700000001000, messageRole: 'agent',
          raw: { role: 'agent', content: { type: 'acp', agentId: 'devin',
            data: { type: 'message', message: 'Devin reply' } } } }],
        nextCursor: expect.any(String), hasMore: false,
      } });
      expect(paths).toEqual([
        '/v3/organizations/org-selected/sessions/hosted%2Fsession',
        '/v3/organizations/org-selected/sessions/hosted%2Fsession/messages?first=1',
        '/v3/organizations/org-selected/sessions/hosted%2Fsession/messages?first=1&after=vendor%2Fcontinue',
      ]);
    } finally { await activation.dispose(); }
  });

  it.each([session('another-session'), session('hosted/session', 'org-other')])(
    'refuses a response with a different native Session identity or organization',
    async (response) => {
      const { activation, link, paths } = await setup([response]);
      try {
        expect(await link()).toMatchObject({ ok: false, code: 'format_unsupported' });
        expect(paths).toEqual(['/v3/organizations/org-selected/sessions/hosted%2Fsession']);
      } finally { await activation.dispose(); }
    },
  );

  it('follows a final page that carries no cursor, one new message at a time', async () => {
    const row = (id: string) => ({ event_id: id, source: 'devin', message: id, created_at: 1700000000 });
    const page = (...ids: string[]) => ({ items: ids.map(row), has_next_page: false, end_cursor: null });
    const { activation, history, after, paths } = await setup([
      { items: [row('a')], has_next_page: true, end_cursor: 'vendor/next' },
      page('b'), page('b'), page('b', 'c', 'd'), page('b', 'c', 'd'), page('x'),
    ]);
    try {
      const first = await history();
      if (!first.ok || !first.value.nextCursor) throw new Error('Expected a second page');
      const last = await history(first.value.nextCursor);
      if (!last.ok || !last.value.tailCursor) throw new Error('Expected a frontier on the final page');
      expect(await after(last.value.tailCursor)).toMatchObject({ ok: true, value: { outcome: 'already_current' } });
      const next = await after(last.value.tailCursor);
      expect(next).toMatchObject({ ok: true, value: { outcome: 'advanced', items: [{ id: 'c' }], hasMore: true } });
      if (!next.ok || next.value.outcome !== 'advanced') throw new Error('Expected the first new message');
      expect(await after(next.value.nextCursor)).toMatchObject({ ok: true, value: {
        outcome: 'advanced', items: [{ id: 'd' }], hasMore: false,
      } });
      expect(await after(next.value.nextCursor)).toMatchObject({ ok: true, value: { outcome: 'gap_or_cursor_expired' } });
      expect(new URLSearchParams(paths.at(-1)!.split('?')[1]).get('after')).toBe('vendor/next');
    } finally {
      await activation.dispose();
    }
  });

  it('reads on when nothing on a filled final page is new', async () => {
    const row = (id: string) => ({ event_id: id, source: 'devin', message: id, created_at: 1700000000 });
    const { activation, history, after, paths } = await setup([
      { items: [row('last')], has_next_page: false, end_cursor: null },
      { items: [row('last')], has_next_page: true, end_cursor: 'vendor/more' },
      { items: [row('new')], has_next_page: false, end_cursor: null },
    ]);
    try {
      const page = await history();
      if (!page.ok || !page.value.tailCursor) throw new Error('Expected a frontier on the final page');
      expect(await after(page.value.tailCursor)).toMatchObject({ ok: true, value: {
        outcome: 'advanced', items: [{ id: 'new' }], hasMore: false,
      } });
      expect(paths).toHaveLength(3);
    } finally {
      await activation.dispose();
    }
  });

  it('continues past an empty tail when the hosted Session gets its first message', async () => {
    const { activation, history, after, paths } = await setup([
      { items: [], has_next_page: false },
      { items: [{ event_id: 'incoming', source: 'devin', message: 'A new reply', created_at: 1700000000 }],
        has_next_page: false, end_cursor: 'vendor/end' },
      { items: [], has_next_page: false },
    ]);
    try {
      const empty = await history();
      expect(empty).toMatchObject({ ok: true, value: { items: [], tailCursor: null, hasMore: false, truncated: false } });
      const advanced = await after('tail');
      expect(advanced).toMatchObject({ ok: true, value: {
        outcome: 'advanced', items: [{ id: 'incoming' }], hasMore: false,
      } });
      if (!advanced.ok || advanced.value.outcome !== 'advanced') throw new Error('Expected a new tail cursor');
      expect(await after(advanced.value.nextCursor)).toEqual({ ok: true, value: { outcome: 'already_current' } });
      expect(paths).toEqual([
        '/v3/organizations/org-selected/sessions/hosted%2Fsession/messages?first=1',
        '/v3/organizations/org-selected/sessions/hosted%2Fsession/messages?first=1',
        '/v3/organizations/org-selected/sessions/hosted%2Fsession/messages?first=1&after=vendor%2Fend',
      ]);
    } finally { await activation.dispose(); }
  });
});
