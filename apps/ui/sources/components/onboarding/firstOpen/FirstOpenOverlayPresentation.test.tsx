/** @vitest-environment jsdom */
import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it } from 'vitest';

import type { WelcomeEntryViewModel } from '@/components/onboarding/preAuth/WelcomeEntryView';
import { renderScreen, standardCleanup } from '@/dev/testkit';

import { FirstOpenOverlayReplica } from './FirstOpenOverlayPresentation';

afterEach(() => standardCleanup());

it("gives the desktop scene the place its replica's column leaves for the planet", async () => {
    const welcome = {
        retention: { kind: 'summary', summary: 'Stored for 30 days' },
        heading: { title: 'Set up Happier', subtitle: 'Welcome', compact: { title: 'Set up Happier', subtitle: 'Welcome' } },
        doors: [{ index: 0, display: { title: 'Start', testID: 'welcome-primary-start', primary: true } }],
        quietWays: [], notices: [],
        selfHosting: { display: { testID: 'welcome-self-hosting', title: 'Run your own Home' } },
    } satisfies WelcomeEntryViewModel;
    const places: Array<number | undefined> = [];
    const screen = await renderScreen(<FirstOpenOverlayReplica windowRect={{ x: 70, y: 60, width: 1280, height: 577 }}
        epoch={0} welcome={welcome} onMinLimb={(minLimb) => { places.push(minLimb); }} onSettled={() => {}} />);
    await act(async () => screen.findByTestId('unauth-shell-step-transition')?.props.onLayout?.(
        { nativeEvent: { layout: { x: 390, y: 110, width: 500, height: 308 } } }));
    expect(places).toHaveLength(1);
    expect(places[0]).toBeGreaterThan(418);
    await screen.unmount();
});
