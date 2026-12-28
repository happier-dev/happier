import { expect, it, vi } from 'vitest';

import { runExternalSessionDigest } from '../../examples/public-authoring/daemon.js';
import type { ExternalSessionsCapabilities } from '../services/externalSessions.js';

it.each([
    { nextCursor: null, outcome: 'no_readable_candidate' },
    { nextCursor: 'host-issued-continuation', outcome: 'incomplete' },
])('reports $outcome for an empty External Sessions page', async ({ nextCursor, outcome }) => {
    const closeList = vi.fn(async (_cursor: string) => {});
    const available = { status: 'available' } as const;
    const capabilities = {
        list: available,
        attach: available,
        transcript: available,
        follow: available,
        takeover: { status: 'unavailable', code: 'takeover_unavailable' },
    } satisfies ExternalSessionsCapabilities;
    // The test supplies the External Sessions host port, which owns both the inventory and the continuation.
    const context = {
        signal: new AbortController().signal,
        services: { sessions: { external: {
            capabilities: async () => capabilities,
            list: async () => ({ items: [], nextCursor }),
            closeList,
        } } },
    } as unknown as Parameters<typeof runExternalSessionDigest>[1];

    await expect(runExternalSessionDigest({}, context)).resolves.toEqual({ outcome, reason: null, entries: [] });
    expect(closeList.mock.calls).toEqual(nextCursor === null ? [] : [[nextCursor]]);
});
