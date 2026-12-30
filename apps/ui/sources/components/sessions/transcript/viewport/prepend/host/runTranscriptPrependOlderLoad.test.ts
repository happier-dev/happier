import { describe, expect, it, vi } from 'vitest';

import { runTranscriptPrependOlderLoad } from './runTranscriptPrependOlderLoad';

type OlderLoadParams = Parameters<typeof runTranscriptPrependOlderLoad>[0];

describe('runTranscriptPrependOlderLoad', () => {
    it('reports a busy loader as in flight, so a bounded fill can wait for it', async () => {
        const loadOlderMessages = vi.fn<OlderLoadParams['loadOlderMessages']>();
        const loadOlderInFlight = { current: true };

        const result = await runTranscriptPrependOlderLoad({
            clearOlderLoadSpinnerDelay: () => {},
            hideOlderLoadSpinner: () => {},
            isReady: true,
            loadOlderInFlight,
            loadOlderMessages,
            olderLoadSpinnerDelayTimeoutRef: { current: null },
            // The busy path returns before it reaches the prepend host.
            prependHost: {} as OlderLoadParams['prependHost'],
            resolveSyncLoadOlderOptions: () => null,
            setIsLoadingOlder: () => {},
            showOlderLoadSpinner: () => {},
        });

        expect(result).toEqual({ loaded: 0, hasMore: true, status: 'in_flight' });
        expect(loadOlderMessages).not.toHaveBeenCalled();
        // The load that owns the flag is the one that clears it.
        expect(loadOlderInFlight.current).toBe(true);
    });
});
