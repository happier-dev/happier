import { afterEach, describe, expect, it, vi } from 'vitest';
import { encodePosthogConfiguration, type PosthogConfiguredEnvironment } from '../source/instance.js';
import { fitPosthogDiscoveredEnvironments } from './configuration.js';

afterEach(() => vi.restoreAllMocks());

const POLICY = { kind: 'relative', durationMs: 86_400_000 } as const;
const ORGANIZATION = '00000000-0000-4000-8000-0000000000a1';

function makeEnvironments(count: number): PosthogConfiguredEnvironment[] {
    return Array.from({ length: count }, (_, i) => ({
        teamPathId: i + 1,
        teamUuid: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
        displayName: `Environment ${i + 1} Production`,
    }));
}

describe('PostHog configuration fitting performance cost contracts', () => {
    it('finds the exact maximal prefix in O(log N) encodings instead of O(N) linear probing', () => {
        const discovered = makeEnvironments(300);
        const input = {
            organizationUuid: ORGANIZATION,
            scanWindowPolicy: POLICY,
            detailWindowPolicy: POLICY,
        };
        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const fitted = fitPosthogDiscoveredEnvironments(discovered, input);
        const stringifyCalls = stringifySpy.mock.calls.length;
        stringifySpy.mockRestore();

        expect(fitted).not.toBeNull();
        expect(fitted!.bounded).toBe(true);
        expect(fitted!.environments.length).toBeGreaterThan(20);
        expect(fitted!.environments.length).toBeLessThan(discovered.length);

        // Verify fitted prefix is genuinely maximal: +1 environment must fail with tokenTooLarge.
        const plusOne = encodePosthogConfiguration({
            v: 1,
            ...input,
            environments: discovered.slice(0, fitted!.environments.length + 1),
        });
        expect(plusOne).toMatchObject({ ok: false, reason: 'tokenTooLarge' });

        // Binary search over 300 items needs at most ~12 JSON.stringify calls (vs 50-200+ for linear probing).
        expect(stringifyCalls).toBeLessThanOrEqual(15);
    });
});
