import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { settleActionOutput } from '@happier-dev/protocol/actions/executor/resultProjection';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';

import { SUPPORTERS_WALL_URL } from '@/sync/api/supporters/fetchSupportersWall';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'web' }));

const { createPlanActionDeps } = await import('./planActionDeps');
const actionId = 'supporter.credits.list';
const wall = {
    schemaVersion: 1,
    generatedAt: '2026-12-10',
    total: 4,
    entries: [
        { number: 31, name: 'Ada', since: '2022' },
        { number: 34, name: null },
        { number: 36 },
        { number: 37, name: '' },
    ],
};
const wallWithNonPublicFields = {
    ...wall,
    entries: [{ ...wall.entries[0], link: 'https://example.com', accountId: 'private' }, ...wall.entries.slice(1)],
};
const currentCredits = { ...wall, supporters: [{ number: 31, name: 'Ada' }] };

describe('public Supporter Credits Action', () => {
    afterEach(resetRuntimeFetch);

    it.each(['cli', 'mcp'] as const)('returns all public wall rows in the %s result', async (surface) => {
        setRuntimeFetch(async (url, init) => {
            expect(String(url)).toBe(SUPPORTERS_WALL_URL);
            expect(new Headers(init?.headers).has('Authorization')).toBe(false);
            return Response.json(wallWithNonPublicFields);
        });
        const { execute } = createActionExecutor({ planActions: createPlanActionDeps(undefined) } as ActionExecutorDeps);

        await expect(execute(actionId, {}, { surface, authority: 'account_automation', actionCaller: { kind: 'host' } }))
            .resolves.toEqual({ ok: true, result: currentCredits });
    });

    it('accepts a named-only result from an earlier 0.3 App with no public number', () => {
        const earlierResult = { supporters: [{ name: 'Ada', link: 'https://example.com' }] };

        expect(settleActionOutput(actionId, { ok: true, result: earlierResult }))
            .toEqual({ ok: true, result: earlierResult });
    });

    it('keeps the result readable by earlier 0.3 consumers on a forwarding hop', () => {
        // The shipped named-only output codec from the 0.3 parent.
        const earlierOutput = z.object({
            supporters: z.array(z.object({ name: z.string().check(z.minLength(1)), link: z.optional(z.url()) })),
        });
        const settled = settleActionOutput(actionId, { ok: true, result: currentCredits });

        expect(settled).toEqual({ ok: true, result: currentCredits });
        if (!settled.ok) throw new Error('Expected the current result to settle');
        expect(earlierOutput.parse(settled.result)).toEqual({ supporters: [{ name: 'Ada' }] });
    });

    it('normalizes the wall-only 0.2 App response without losing its public fields', () => {
        expect(settleActionOutput(actionId, { ok: true, result: wallWithNonPublicFields }))
            .toEqual({ ok: true, result: currentCredits });
    });
});
