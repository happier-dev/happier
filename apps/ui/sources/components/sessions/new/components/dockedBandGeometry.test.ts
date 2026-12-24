import { describe, expect, it } from 'vitest';

import { DOCKED_BAND_RAMP_HEIGHT, dockedBandRampHeight } from './dockedBandGeometry';

describe('docked composer band', () => {
    it('keeps its frost over a tall stack above the card, so the actions on top never stand on sharp page text', () => {
        const startCardAndActionsPx = 220;
        // Half the ramp still lies above the stack's top edge.
        expect(dockedBandRampHeight(startCardAndActionsPx, false)).toBeGreaterThanOrEqual(2 * startCardAndActionsPx);
        expect(dockedBandRampHeight(28, false)).toBe(DOCKED_BAND_RAMP_HEIGHT);
    });
});
