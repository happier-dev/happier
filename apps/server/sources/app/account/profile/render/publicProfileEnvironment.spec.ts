import { describe, expect, it } from 'vitest';
import { HAPPIER_TYPE_SCALE, HAPPIER_TYPE_WEIGHT, type HappierTypeRole } from '@happier-dev/plugin-ui/presentation/typeScale';
import { PUBLIC_PROFILE_FONT_FAMILY, PUBLIC_PROFILE_TYPOGRAPHY } from './publicProfileEnvironment';

describe('anonymous public profile typography', () => {
    it('draws every role of the shared type scale with the scale\'s own web metrics', () => {
        for (const role of Object.keys(HAPPIER_TYPE_SCALE) as HappierTypeRole[]) {
            const step = HAPPIER_TYPE_SCALE[role];
            expect(PUBLIC_PROFILE_TYPOGRAPHY[role]).toMatchObject({
                fontSize: step.fontSize, lineHeight: step.lineHeight, letterSpacing: step.letterSpacing,
                fontWeight: HAPPIER_TYPE_WEIGHT[step.weight], fontFamily: PUBLIC_PROFILE_FONT_FAMILY,
            });
        }
    });
});
