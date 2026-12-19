import { describe, expect, it } from 'vitest';

import { resolveEmbeddedSessionArrangedMinimum } from '@/components/sessions/shell/embedded/EmbeddedSessionParts';
import { resolveSideChatFloatingMinHeight } from './sideChatFloatingMinHeight';

const parts = { headerHeight: 52, chipHeight: 26, chipRowGap: 8, composerBandHeight: 0, footPadding: 12, sessionBody: false };

describe('Side Chat floating window minimum height', () => {
    it('holds the header, the chip row and the foot padding before the composer has been measured', () => {
        expect(resolveSideChatFloatingMinHeight(parts)).toBe(52 + 26 + 8 + 12);
    });

    it('grows by exactly the height of a notice that joins the composer band, so the notice never draws over the chip', () => {
        const withoutNotice = resolveSideChatFloatingMinHeight({ ...parts, composerBandHeight: 130 });
        const withNotice = resolveSideChatFloatingMinHeight({ ...parts, composerBandHeight: 130 + 28 });
        expect(withNotice - withoutNotice).toBe(28);
        // Everything above the band (header + chip row) stays clear of it at the minimum.
        expect(withNotice - 130 - 28 - parts.footPadding).toBe(parts.headerHeight + parts.chipHeight + parts.chipRowGap);
    });

    it('ignores a band the body has not reported or reported as non-finite', () => {
        expect(resolveSideChatFloatingMinHeight({ ...parts, composerBandHeight: Number.NaN })).toBe(resolveSideChatFloatingMinHeight(parts));
    });

    it('keeps a started Session the arrangement\'s own minimum, not the raw composer band, so its transcript is never emptied', () => {
        const draft = resolveSideChatFloatingMinHeight({ ...parts, composerBandHeight: 137, footPadding: 0 });
        const session = resolveSideChatFloatingMinHeight({ ...parts, composerBandHeight: 137, footPadding: 0, sessionBody: true });
        expect(draft).toBe(52 + 26 + 8 + 137);
        expect(session).toBe(52 + 26 + 8 + resolveEmbeddedSessionArrangedMinimum(137));
    });
});
