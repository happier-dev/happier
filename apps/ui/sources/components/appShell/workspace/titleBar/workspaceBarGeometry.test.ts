import { describe, expect, it } from 'vitest';

import * as geometry from './workspaceBarGeometry';

describe('measured title-strip reservation', () => {
    it('starts a pane after the leading controls and leaves out a pane that starts past the end of the strip', () => {
        expect(geometry.resolveWorkspaceBarSegmentFrame({
            frame: { x: 156, width: 804 }, originX: 100, leadingEndPx: 372, endPx: 850,
        })).toEqual({ paneLeft: 56, left: 372, width: 488 });
        expect(geometry.resolveWorkspaceBarSegmentFrame({
            frame: { x: 970, width: 560 }, originX: 100, leadingEndPx: 0, endPx: 1200,
        })).toEqual({ paneLeft: 870, left: 870, width: 560 });
        expect(geometry.resolveWorkspaceBarSegmentFrame({
            frame: { x: 970, width: 560 }, originX: 100, leadingEndPx: 0, endPx: 850,
        })).toBeNull();
    });
});
