import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import {
    SessionCockpitChromeRegistryProvider,
    useSessionCockpitTranscriptBottomClearance,
} from '@/components/workspaceCockpit/session/SessionCockpitChromeRegistry';

import { TranscriptSelectionToolbarSeat } from './TranscriptSelectionToolbarSeat';

let clearance = -1;
function ClearanceProbe() {
    clearance = useSessionCockpitTranscriptBottomClearance();
    return null;
}

function Page(props: Readonly<{ seated: boolean }>) {
    return (
        <SessionCockpitChromeRegistryProvider>
            {props.seated ? <TranscriptSelectionToolbarSeat>{React.createElement('Bar')}</TranscriptSelectionToolbarSeat> : null}
            <ClearanceProbe />
        </SessionCockpitChromeRegistryProvider>
    );
}

async function layoutSeat(screen: Awaited<ReturnType<typeof renderScreen>>, height: number) {
    const seat = screen.findAllHostsByTestId('transcript-selection-toolbar-seat')[0]!;
    await act(async () => {
        seat.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 600, height } } });
    });
}

describe('TranscriptSelectionToolbarSeat', () => {
    it('keeps the transcript\'s last message clear of the bar it seats above the composer, and hands the space back', async () => {
        const screen = await renderScreen(<Page seated />);

        await layoutSeat(screen, 44);
        // The bar's height and the gap it floats above the composer: the newest message scrolls clear of both.
        expect(clearance).toBeGreaterThan(44);

        // On a phone the bar takes the tab bar's slot instead, leaving the seat empty: it covers nothing.
        await layoutSeat(screen, 0);
        expect(clearance).toBe(0);

        await layoutSeat(screen, 44);
        await screen.update(<Page seated={false} />);
        expect(clearance).toBe(0);
    });
});
