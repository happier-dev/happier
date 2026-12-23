import { describe, expect, it, vi } from 'vitest';

import { CLOUD_STATUS_JSON_URL, checkCloudStatus } from './cloudStatus';

/** healthchecks.io answers the JSON badge with this shape; the network is the boundary stubbed here. */
const answer = (body: unknown, init: ResponseInit = { status: 200 }) =>
    vi.fn(async () => new Response(typeof body === 'string' ? body : JSON.stringify(body), init));

describe('checkCloudStatus', () => {
    it('reads up and down from the monitor badge', async () => {
        const up = answer({ status: 'up', total: 1, grace: 0, down: 0 });
        await expect(checkCloudStatus(up)).resolves.toBe('up');
        expect(up).toHaveBeenCalledWith(CLOUD_STATUS_JSON_URL, expect.objectContaining({ cache: 'no-store' }));
        await expect(checkCloudStatus(answer({ status: 'down', total: 1, grace: 0, down: 1 }))).resolves.toBe('down');
    });

    it('never reports up when the monitor cannot be read', async () => {
        const unreachable = vi.fn(async () => { throw new TypeError('Failed to fetch'); });
        await expect(checkCloudStatus(unreachable)).resolves.toBe('unavailable');
        await expect(checkCloudStatus(answer('Service Unavailable', { status: 503 }))).resolves.toBe('unavailable');
        await expect(checkCloudStatus(answer('<html>'))).resolves.toBe('unavailable');
        await expect(checkCloudStatus(answer({ status: 'late' }))).resolves.toBe('unavailable');
        await expect(checkCloudStatus(answer(null))).resolves.toBe('unavailable');
    });
});
