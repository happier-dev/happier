import { describe, expect, it, vi } from 'vitest';

import type { SentryApiClientV1, SentryApiOutcomeV1 } from '../api/sentryApiClient.js';
import type { SentryInvokedInstanceV1 } from '../instances/sentryCollisionScope.js';
import { resolveSentryGetOutcome } from '../entries/getIssueOutcome.js';

import {
  readSentryEventProjection,
  readSentryIssueEventsPage,
  readSentryIssueProjection,
  readSentryTagValuesPage,
} from './detailReads.js';

const INSTANCE: SentryInvokedInstanceV1 = Object.freeze({
  deploymentOrigin: 'https://us.sentry.io',
  organizationId: '42',
});

const EVENTS_PATH = '/api/0/organizations/42/issues/1234/events/';

/**
 * A walk one step past `0:0:0`: the probe still watches it while its wait runs
 * down, which is what makes the `A → B → A` return below visible at all.
 */
const PROBE_AT_FIRST = Object.freeze({ cursor: '0:0:0', stepsSince: 1, interval: 2 });

function respond(
  body: unknown,
  headers: Readonly<Record<string, string>> = {},
  status = 200,
): SentryApiOutcomeV1 {
  return {
    kind: 'response',
    response: { status, headers, bodyText: JSON.stringify(body) },
  };
}

function client(...outcomes: readonly SentryApiOutcomeV1[]): Readonly<{
  client: SentryApiClientV1;
  request: ReturnType<typeof vi.fn>;
}> {
  const queue = [...outcomes];
  const request = vi.fn(async () => queue.shift() ?? respond({}));
  return { client: { request } as unknown as SentryApiClientV1, request };
}

function nextLink(cursor: string, results = 'true', path = EVENTS_PATH): string {
  return `<https://us.sentry.io${path}?cursor=${cursor}>; rel="next"; results="${results}"; cursor="${cursor}"`;
}

describe('Sentry issue projections', () => {
  it('reads project members and teams for assignment, using user ids rather than membership ids', async () => {
    const harness = client(
      respond({ id: '1234', project: { id: '91', name: 'Checkout' }, assignedTo: { type: 'team', id: '7', name: 'Payments' } }),
      respond([{ id: 'membership-88', name: 'Ada', user: { id: '88', name: 'Ada' } }, { id: 'pending', user: null }]),
      respond([{ id: '7', name: 'Payments' }], { link: '<https://us.sentry.io/api/0/projects/42/91/teams/?cursor=0:0:0>; rel="next"; results="false"' }),
    );
    const result = await readSentryIssueProjection(harness.client, {
      instance: INSTANCE, entryId: '1234', projection: 'assignment', nowMs: 0,
    });
    expect(result).toMatchObject({ ok: true, value: {
      kind: 'assignment', projectName: 'Checkout', assignee: { type: 'team', id: '7', name: 'Payments' },
      candidates: [{ type: 'user', id: '88', name: 'Ada' }, { type: 'team', id: '7', name: 'Payments' }],
    } });
    expect(harness.request.mock.calls.map(([request]) => new URL(request.url).pathname)).toEqual([
      '/api/0/organizations/42/issues/1234/', '/api/0/projects/42/91/members/', '/api/0/projects/42/91/teams/',
    ]);
  });

  it('retains the known assignee when the people read fails and never calls missing assignment unassigned', async () => {
    const harness = client(
      respond({ id: '1234', project: { id: '91', name: 'Checkout' }, assignedTo: null }),
      respond({}, {}, 403),
      respond([], { link: '<https://us.sentry.io/api/0/projects/42/91/teams/?cursor=0:0:0>; rel="next"; results="false"' }),
    );
    expect(await readSentryIssueProjection(harness.client, {
      instance: INSTANCE, entryId: '1234', projection: 'assignment', nowMs: 0,
    })).toMatchObject({ ok: true, value: { kind: 'assignment', assignee: null, failure: { class: 'permission' } } });
    const unknown = client(respond({ id: '1234', status: 'unresolved' }));
    const overview = await readSentryIssueProjection(unknown.client, {
      instance: INSTANCE, entryId: '1234', projection: 'overview', nowMs: 0,
    });
    expect(overview).toMatchObject({ ok: true });
    if (overview.ok) expect(overview.value).not.toHaveProperty('assignee');
  });

  it('follows the provider team cursor without losing valid options and reports an incomplete directory', async () => {
    const teamsPath = '/api/0/projects/42/91/teams/';
    const harness = client(
      respond({ id: '1234', project: { id: '91', name: 'Checkout' }, assignedTo: null }),
      respond([]),
      respond([{ id: '7', name: 'Payments', memberCount: 6 }], {
        link: `<https://us.sentry.io${teamsPath}?cursor=0:100:0>; rel="next"; results="true"; cursor="0:100:0"`,
      }),
      respond([{ id: '8', name: 'Checkout', memberCount: 2 }]),
    );
    const result = await readSentryIssueProjection(harness.client, {
      instance: INSTANCE, entryId: '1234', projection: 'assignment', nowMs: 0,
    });
    expect(result).toMatchObject({ ok: true, value: {
      kind: 'assignment', candidates: [{ id: '7', memberCount: 6 }, { id: '8', memberCount: 2 }],
      failure: { code: 'sentry-pagination-header-absent' },
    } });
    expect(new URL(harness.request.mock.calls[3]?.[0].url).searchParams.get('cursor')).toBe('0:100:0');
  });

  it('reads the three projections from the one public issue request', async () => {
    const body = {
      id: '1234',
      status: 'unresolved',
      substatus: 'escalating',
      count: '4021',
      userCount: 12,
      firstSeen: '2026-01-01T00:00:00.000Z',
      lastSeen: '2026-01-02T00:00:00.000Z',
      firstRelease: { version: '1.0.0' },
      lastRelease: { version: '1.4.2', dateCreated: '2026-01-02T00:00:00.000Z' },
      tags: [{ key: 'browser.name', topValues: [{ value: 'Chrome', count: 9 }] }],
      activity: [{ id: '5', type: 'set_regressed', dateCreated: '2026-01-02T00:00:00.000Z' }],
    };

    for (const projection of ['overview', 'tags', 'activity'] as const) {
      const harness = client(respond(body));
      const result = await readSentryIssueProjection(harness.client, {
        instance: INSTANCE,
        entryId: '1234',
        projection,
        nowMs: 0,
      });
      expect(harness.request.mock.calls[0]?.[0]).toEqual({
        url: 'https://us.sentry.io/api/0/organizations/42/issues/1234/',
        operation: 'issue',
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.value.kind).toBe(projection);
    }
  });

  it('carries the hourly event series the issue read already states, and no series it cannot read', async () => {
    async function overviewOf(stats: unknown) {
      const harness = client(respond({ id: '1234', status: 'unresolved', count: '1030', stats }));
      const result = await readSentryIssueProjection(harness.client, {
        instance: INSTANCE, entryId: '1234', projection: 'overview', nowMs: 0,
      });
      expect(harness.request).toHaveBeenCalledTimes(1);
      if (!result.ok || result.value.kind !== 'overview') throw new Error('expected the overview arm');
      return result.value;
    }
    // `[DOC]` Retrieve an Issue: `stats: { "24h": [[unixSeconds, count], ...], "14d": [...], "30d": [...] }`.
    const stated = await overviewOf({
      '24h': [[1541451600, 557], [1541455200, 473]],
      '14d': [[1540339200, 910], [1540425600, 1240]],
      '30d': [[1538870400, 565], [1538956800, 12862]],
    });
    expect(stated.eventTrend).toEqual([
      { atMs: 1_541_451_600_000, count: 557 },
      { atMs: 1_541_455_200_000, count: 473 },
    ]);
    expect(stated.eventTrend14d).toEqual([
      { atMs: 1_540_339_200_000, count: 910 },
      { atMs: 1_540_425_600_000, count: 1240 },
    ]);
    // A series with an unreadable bucket would draw a shape Sentry never stated.
    expect((await overviewOf({ '24h': [[1541451600, 557], [1541455200, 'many']] })).eventTrend).toBeUndefined();
    expect((await overviewOf({ '14d': [[1540339200, 'many']] })).eventTrend14d).toBeUndefined();
    expect((await overviewOf(undefined)).eventTrend).toBeUndefined();
    expect((await overviewOf(undefined)).eventTrend14d).toBeUndefined();
  });

  it('keeps the overview arm free of every Tier-B collection', async () => {
    const harness = client(respond({
      id: '1234',
      status: 'unresolved',
      count: '9',
      tags: [{ key: 'sentry:user', topValues: [{ value: 'id:1', email: 'a@b.c' }] }],
      activity: [{ id: '5', type: 'note', user: { name: 'Ada' } }],
      participants: [{ email: 'watcher@example.com' }],
      seenBy: [{ email: 'seen@example.com' }],
    }));
    const result = await readSentryIssueProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      projection: 'overview',
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const serialized = JSON.stringify(result.value);
    for (const withheld of ['a@b.c', 'Ada', 'watcher@example.com', 'seen@example.com']) {
      expect(serialized).not.toContain(withheld);
    }
  });

  it('reports an unreadable body rather than an empty projection', async () => {
    const harness = client({
      kind: 'response',
      response: { status: 200, headers: {}, bodyText: 'not json' },
    });
    const result = await readSentryIssueProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      projection: 'activity',
      nowMs: 0,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.code).toBe('sentry-response-unparseable');
  });

  /**
   * The merge comparison the canonical `get` performs is not optional for the
   * detail plane. Sentry serves a merged-away id with the SURVIVING issue's body
   * under a plain `200`, so every projection here would otherwise render issue
   * B's state, releases, tags and activity beneath issue A's still-mounted
   * identity — and the detail body has no `merged` arm to say so.
   */
  it('refuses a 200 issue body whose id is not the issue the detail asked for', async () => {
    for (const projection of ['overview', 'tags', 'activity'] as const) {
      const harness = client(respond({
        id: '9999',
        status: 'resolved',
        count: '99',
        userCount: 3,
        tags: [],
        activity: [],
      }));
      const result = await readSentryIssueProjection(harness.client, {
        instance: INSTANCE,
        entryId: '1234',
        projection,
        nowMs: 0,
      });

      expect(result.ok, projection).toBe(false);
      if (result.ok) continue;
      expect(result.failure.code, projection).toBe('sentry-issue-identity-mismatch');
    }
  });

  it('settles an issue body carrying no id as an unreadable response', async () => {
    for (const body of [{ status: 'resolved' }, { id: '' }, { id: 1234 }]) {
      const harness = client(respond(body));
      const result = await readSentryIssueProjection(harness.client, {
        instance: INSTANCE,
        entryId: '1234',
        projection: 'overview',
        nowMs: 0,
      });

      expect(result.ok, JSON.stringify(body)).toBe(false);
      if (result.ok) continue;
      expect(result.failure.code, JSON.stringify(body)).toBe('sentry-response-unparseable');
    }
  });

  it('classifies a permission refusal as its own visible outcome', async () => {
    const harness = client(respond({ detail: 'no' }, {}, 403));
    const result = await readSentryIssueProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      projection: 'tags',
      nowMs: 0,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.class).toBe('permission');
  });
});

describe('Sentry issue events page', () => {
  it('reads one bounded page and verifies the provider’s own next cursor', async () => {
    const harness = client(respond(
      [{ eventID: 'e1', title: 'boom', dateCreated: '2026-01-02T00:00:00.000Z' }],
      { Link: nextLink('0:100:0') },
    ));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: null,
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows).toHaveLength(1);
    expect(result.value.nextPage).toMatchObject({ kind: 'next', walk: { cursor: '0:100:0' } });
  });

  it('reports an ABSENT Link header as a walk that stopped short, not as a finished one', async () => {
    // The failure this restores: an absent header, a malformed cursor and a
    // non-advancing cursor all used to collapse into "no next cursor", so a
    // truncated occurrence list rendered exactly like a complete one while the
    // scan plane kept the honest vocabulary for the same three situations.
    const harness = client(respond(
      [{ eventID: 'e1', title: 'boom', dateCreated: '2026-01-02T00:00:00.000Z' }],
      {},
    ));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: null,
      nowMs: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nextPage).toEqual({
      kind: 'stoppedShort',
      reason: 'paginationHeaderAbsent',
    });
    // The rows it did read survive: stopping short is not a failure.
    expect(result.value.rows).toHaveLength(1);
  });

  it('does not follow a next link that leaves this exact route', async () => {
    const harness = client(respond([], {
      Link: nextLink('0:100:0', 'true', '/api/0/organizations/42/issues/9999/events/'),
    }));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: null,
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // A next link pointing somewhere else is a page this build will not follow — which
    // is a walk that stopped SHORT, not a collection that ended.
    expect(result.value.nextPage).toEqual({
      kind: 'stoppedShort',
      reason: 'paginationCursorMalformed',
    });
  });

  it('ends the walk when the provider says the next page has no results', async () => {
    const harness = client(respond([], { Link: nextLink('0:100:0', 'false') }));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: null,
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    // The provider itself stated the collection ended: this is `end`, and it must stay
    // distinguishable from a walk that stopped short.
    expect(result.value.nextPage).toEqual({ kind: 'end' });
    // A provider-stated empty page is a real page, not a failure.
    expect(result.value.rows).toEqual([]);
  });

  /**
   * The panel renders "these are all of them" from `end` alone, so `end` must
   * mean the provider said so. Pagination metadata this source cannot read is a
   * walk that stopped short, with the rows it already read intact.
   */
  it('never ends the walk on pagination metadata it could not read', async () => {
    for (const link of [
      'not a link',
      `<https://us.sentry.io${EVENTS_PATH}?cursor=0:100:0>; rel="previous"; results="false"`,
      `<https://us.sentry.io${EVENTS_PATH}?cursor=0:100:0>; rel="next"`,
      `<https://us.sentry.io${EVENTS_PATH}?cursor=0:100:0>; rel="next"; results="maybe"`,
    ]) {
      const harness = client(respond(
        [{ eventID: 'e9', title: 'boom', dateCreated: '2026-01-02T00:00:00.000Z' }],
        { Link: link },
      ));
      const result = await readSentryIssueEventsPage(harness.client, {
        instance: INSTANCE,
        entryId: '1234',
        limit: 100,
        position: null,
        nowMs: 0,
      });

      expect(result.ok, link).toBe(true);
      if (!result.ok) continue;
      expect(result.value.nextPage, link).toEqual({
        kind: 'stoppedShort',
        reason: 'paginationCursorMalformed',
      });
      expect(result.value.rows, link).toHaveLength(1);
    }
  });

  it('stops short when the next cursor names a position this walk already requested', async () => {
    // `A → B → A`. A comparison that can only see the cursor THIS request used
    // never sees it: `A` is not `B`, so the panel keeps being offered another
    // page and the walk never ends. The saved position the probe still watches
    // is what makes the alternation visible.
    const harness = client(respond(
      [{ eventID: 'e3', title: 'boom', dateCreated: '2026-01-02T00:00:00.000Z' }],
      { Link: nextLink('0:0:0') },
    ));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: { cursor: '0:100:0', probe: PROBE_AT_FIRST },
      nowMs: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nextPage).toEqual({
      kind: 'stoppedShort',
      reason: 'paginationCursorNotAdvancing',
    });
    // A cycling provider is a stop, not a reason to discard what it answered.
    expect(result.value.rows).toHaveLength(1);
  });

  it('still catches the one-step repeat against the position that produced the page', async () => {
    const harness = client(respond([], { Link: nextLink('0:100:0') }));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: { cursor: '0:100:0', probe: { cursor: '0:100:0', stepsSince: 0, interval: 2 } },
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nextPage).toEqual({
      kind: 'stoppedShort',
      reason: 'paginationCursorNotAdvancing',
    });
  });

  it('follows a cursor this walk has not requested before', async () => {
    // The guard must not stop a walk that is genuinely advancing: a new position
    // that is neither the one this page came from nor the one being watched is a
    // page to read, not a cycle.
    const harness = client(respond([], { Link: nextLink('0:200:0') }));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 100,
      position: { cursor: '0:100:0', probe: PROBE_AT_FIRST },
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.nextPage).toMatchObject({ kind: 'next', walk: { cursor: '0:200:0' } });
  });

  it('sends the cursor it was given and never a provider URL', async () => {
    const harness = client(respond([], {}));
    await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      limit: 50,
      position: { cursor: '100:1:0', probe: { cursor: '100:1:0', stepsSince: 0, interval: 2 } },
      nowMs: 0,
    });
    const url = new URL(String(harness.request.mock.calls[0]?.[0]?.url));
    expect(url.pathname).toBe(EVENTS_PATH);
    expect(url.searchParams.get('cursor')).toBe('100:1:0');
    expect(url.searchParams.get('per_page')).toBe('50');
  });

  it('rejects a request this source cannot address at all', async () => {
    const harness = client(respond([], {}));
    const result = await readSentryIssueEventsPage(harness.client, {
      instance: INSTANCE,
      entryId: 'not-numeric',
      limit: 100,
      position: null,
      nowMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(harness.request).not.toHaveBeenCalled();
  });
});

describe('Sentry tag values page', () => {
  it('reads one bounded page of a single tag key', async () => {
    const harness = client(respond(
      [{ value: 'Chrome', count: 12, lastSeen: '2026-01-02T00:00:00.000Z' }],
      {
        Link: nextLink(
          '0:100:0',
          'true',
          '/api/0/organizations/42/issues/1234/tags/browser.name/values/',
        ),
      },
    ));
    const result = await readSentryTagValuesPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      tagKey: 'browser.name',
      limit: 100,
      position: null,
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.rows[0]?.value).toBe('Chrome');
    expect(result.value.nextPage).toMatchObject({ kind: 'next', walk: { cursor: '0:100:0' } });
  });

  it('refuses a tag key it could not address as one path segment', async () => {
    const harness = client(respond([], {}));
    const result = await readSentryTagValuesPage(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      tagKey: '../../projects',
      limit: 100,
      position: null,
      nowMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(harness.request).not.toHaveBeenCalled();
  });
});

describe('Sentry selected-event read', () => {
  it.each(['event', 'representative'] as const)('refuses %s evidence that now belongs to a successor issue', async (kind) => {
    const eventId = 'b'.repeat(32);
    const harness = client(respond({ groupID: '9999', eventID: eventId, title: 'successor evidence' }));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: kind === 'event' ? { kind, eventId } : { kind },
      nowMs: 0,
    });
    expect(result).toMatchObject({ ok: false, failure: { code: 'sentry-issue-identity-mismatch' } });
    expect(JSON.stringify(result)).not.toContain('successor evidence');
  });

  it.each([undefined, null, '', 1234])('refuses evidence without a characterized issue membership (%s)', async (groupID) => {
    const harness = client(respond({ groupID, eventID: 'b'.repeat(32) }));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE, entryId: '1234', selector: { kind: 'representative' }, nowMs: 0,
    });
    expect(result).toMatchObject({ ok: false, failure: { code: 'sentry-response-unparseable' } });
  });

  it('asks for the representative occurrence and never for an LLM rendering', async () => {
    const harness = client(respond({
      groupID: '1234',
      eventID: 'b'.repeat(32),
      title: 'ChargeDeclined',
      entries: [{
        type: 'exception',
        data: {
          values: [{
            type: 'ChargeDeclined',
            value: 'card was declined',
            stacktrace: { frames: [{ filename: 'app/checkout.ts', inApp: true, lineNo: 7 }] },
          }],
        },
      }],
    }));

    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'representative' },
      nowMs: 0,
    });

    expect(harness.request.mock.calls[0]?.[0]).toEqual({
      url: 'https://us.sentry.io/api/0/organizations/42/issues/1234/events/recommended/',
      operation: 'event',
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.eventId).toBe('b'.repeat(32));
    expect(result.value.sections[0]?.kind).toBe('exception');
  });

  it('addresses the exact selected occurrence', async () => {
    const harness = client(respond({ groupID: '1234', eventID: 'c'.repeat(32) }));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'event', eventId: 'c'.repeat(32) },
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    expect(harness.request.mock.calls[0]?.[0]).toEqual({
      url: `https://us.sentry.io/api/0/organizations/42/issues/1234/events/${'c'.repeat(32)}/`,
      operation: 'event',
    });
  });

  it('refuses a valid body whose id is not the exact selected occurrence', async () => {
    const selectedEventId = 'c'.repeat(32);
    const harness = client(respond({ groupID: '1234', eventID: 'd'.repeat(32), title: 'another event' }));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'event', eventId: selectedEventId },
      nowMs: 0,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.class).toBe('unsupportedContract');
  });

  it('never lets a raw event body leave this call frame', async () => {
    const harness = client(respond({
      groupID: '1234',
      eventID: 'd'.repeat(32),
      user: { email: 'ada@example.com', geo: { city: 'London' } },
      contexts: { device: { name: 'Ada’s laptop' } },
      entries: [{
        type: 'request',
        data: { headers: [['cookie', 'session=notatoken']] },
      }],
    }));

    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'representative' },
      nowMs: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const encoded = JSON.stringify(result.value);
    expect(encoded).not.toContain('session=notatoken');
    expect(encoded).not.toContain('London');
    expect(encoded).not.toContain('Ada’s laptop');
  });

  it('withholds a value the provider annotated beside an empty `rem` array', async () => {
    // The read handler is where a provider body first becomes renderable, so the
    // mixed-annotation case has to be settled here and not only in the projector's
    // own unit: an empty `rem` next to a positive sibling annotation is ordinary
    // provider output, and the value it names must never reach a controller.
    const harness = client(respond({
      eventID: 'd'.repeat(32),
      title: 'ChargeDeclined',
      groupID: '1234',
      user: { email: 'ada@example.com' },
      _meta: { user: { email: { '': { rem: [], err: ['scrubbed'] } } } },
    }));

    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'representative' },
      nowMs: 0,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(JSON.stringify(result.value)).not.toContain('ada@example.com');
    expect(result.value.redactions).toContainEqual({
      path: 'user.email',
      reason: 'providerScrubbed',
    });
  });

  it('refuses an event id it could not address, without sending a request', async () => {
    const harness = client(respond({}));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'event', eventId: '../../organizations' },
      nowMs: 0,
    });
    expect(result.ok).toBe(false);
    expect(harness.request).not.toHaveBeenCalled();
  });

  /**
   * The events LIST already refuses a body that is not the array it declares. The
   * single-event read did not: it handed any body to the projector, which answered an
   * empty projection for one it could not read at all, and `ok: true` published that as
   * a real occurrence with no id, no message and no frames. Nothing downstream can tell
   * that apart from an event Sentry genuinely recorded as empty, so the reader is shown
   * a blank Stack Trace instead of a stated failure — and §8.4a's exact-dispatch reread
   * has no id to reread.
   */
  it.each([
    ['a body that is not an object at all', 'not an event'],
    ['a body that is an array', [{ eventID: 'e'.repeat(32) }]],
    ['an object carrying no event id', { title: 'ChargeDeclined' }],
    ['an object whose event id is empty', { eventID: '', title: 'ChargeDeclined' }],
  ])('settles %s as an unreadable response, never as an empty occurrence', async (_label, body) => {
    const harness = client(respond(body));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'representative' },
      nowMs: 0,
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.class).toBe('unsupportedContract');
  });

  it('reports a refused read as a failure rather than an event with no trace', async () => {
    const harness = client(respond({ detail: 'nope' }, {}, 403));
    const result = await readSentryEventProjection(harness.client, {
      instance: INSTANCE,
      entryId: '1234',
      selector: { kind: 'representative' },
      nowMs: 0,
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failure.class).toBe('permission');
  });
});

describe('Real Sentry Cloud detail payload compatibility', () => {
  it('uses the same sparse fortnight on exact open and overview refresh', async () => {
    const body = {
      id: '1234',
      title: 'Checkout failed',
      status: 'unresolved',
      stats: {
        '24h': [[1700000000, 3]],
        '30d': [[1697408000, 1200], [1698790400, 7], [1700000000, 5]],
      },
    };
    const nowMs = 1700000000000;
    const outcome = respond(body);
    const opened = resolveSentryGetOutcome({
      requestedEntryId: body.id,
      configured: INSTANCE,
      requestUrl: 'https://us.sentry.io/api/0/organizations/42/issues/1234/',
      organizationSlug: null,
      nowMs,
      outcome,
      includeOverview: true,
    });
    const refreshed = await readSentryIssueProjection(client(outcome).client, {
      instance: INSTANCE, entryId: body.id, projection: 'overview', nowMs,
    });
    const fortnight = [
      { atMs: 1698790400000, count: 7 },
      { atMs: 1700000000000, count: 5 },
    ];
    expect(opened).toMatchObject({ kind: 'present', overview: { eventTrend14d: fortnight } });
    expect(refreshed).toMatchObject({ ok: true, value: {
      kind: 'overview', eventTrend: [{ atMs: nowMs, count: 3 }], eventTrend14d: fortnight,
    } });
  });

  it('fetches /issues/{id}/tags/ when issue.tags omits topValues, and fails soft on error', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(respond({
        id: '1234',
        status: 'unresolved',
        tags: [{ key: 'environment', name: 'Environment', totalValues: 10 }],
      }))
      .mockResolvedValueOnce(respond([
        {
          key: 'environment',
          name: 'Environment',
          totalValues: 10,
          topValues: [{ value: 'production', name: 'production', count: 8 }],
        },
      ]));
    const result = await readSentryIssueProjection({ request }, {
      instance: INSTANCE,
      entryId: '1234',
      projection: 'tags',
      nowMs: 0,
    });
    expect(result.ok).toBe(true);
    if (!result.ok || result.value.kind !== 'tags') return;
    expect(request).toHaveBeenCalledTimes(2);
    expect(new URL(String(request.mock.calls[1]?.[0]?.url)).pathname)
      .toBe('/api/0/organizations/42/issues/1234/tags/');
    expect(result.value.tags[0]?.topValues).toEqual([
      { value: 'production', name: 'production', count: 8 },
    ]);

    // Fail-soft when /tags/ returns 404: preserves the base issue.tags projection.
    const fallbackRequest = vi.fn()
      .mockResolvedValueOnce(respond({
        id: '1234',
        status: 'unresolved',
        tags: [{ key: 'environment', name: 'Environment', totalValues: 10 }],
      }))
      .mockResolvedValueOnce(respond({ detail: 'not found' }, {}, 404));
    const fallback = await readSentryIssueProjection({ request: fallbackRequest }, {
      instance: INSTANCE,
      entryId: '1234',
      projection: 'tags',
      nowMs: 0,
    });
    expect(fallback.ok).toBe(true);
    if (!fallback.ok || fallback.value.kind !== 'tags') return;
    expect(fallback.value.tags[0]).toMatchObject({ key: 'environment', totalValues: 10, topValues: [] });
  });
});
