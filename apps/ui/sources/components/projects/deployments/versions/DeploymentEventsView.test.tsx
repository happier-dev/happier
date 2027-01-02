import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createVisitorEvents } from '@/dev/testkit/fixtures/visitorEventsFixtures';
import { VISITOR_VERSIONS_NOW } from '@/dev/testkit/fixtures/visitorVersionsFixtures';
import { t } from '@/text';

import { NavigationTitleChromeProvider } from '@/components/ui/layout/PageHeader';

import { DeploymentEventsView } from './DeploymentEventsView';

afterEach(standardCleanup);

it('says when the first one of a waiting event arrives, and offers it to a test', async () => {
    const useInTest = vi.fn();
    const events = createVisitorEvents();
    const page = (items: typeof events) => <DeploymentEventsView events={items} nowMs={VISITOR_VERSIONS_NOW} onUseInTest={useInTest} />;
    const screen = await renderScreen(page(events));
    expect(screen.getTextContent()).toContain(t('visitorVersions.countsFromNow'));
    expect(screen.findByTestId('visitor-events.ask_pressed.use')).toBeNull();
    await screen.update(page(events.map((event) => event.name === 'ask_pressed' ? { ...event, waitsForFirst: false, total: 1, days: [0, 0, 0, 0, 0, 0, 1], lastArrivedAtMs: VISITOR_VERSIONS_NOW } : event)));
    expect(screen.findByTestId('visitor-events.ask_pressed.first')).not.toBeNull();
    // An event that came before this list was opened isn't news.
    expect(screen.findByTestId('visitor-events.basket_added.first')).toBeNull();
    await screen.pressByTestIdAsync('visitor-events.ask_pressed.use');
    expect(useInTest).toHaveBeenCalledWith('ask_pressed');
});

it('stands what was just added on top, also once its first one arrives', async () => {
    const [added, ...others] = createVisitorEvents();
    const page = (event: NonNullable<typeof added>) => <DeploymentEventsView events={[...others, event]} nowMs={VISITOR_VERSIONS_NOW} />;
    const screen = await renderScreen(page(added!));
    const order = () => [...others, added!].map(({ name }) => ({ name, at: screen.getTextContent().indexOf(name) })).sort((a, b) => a.at - b.at).map(({ name }) => name);
    const expected = [added!, ...others].map(({ name }) => name);
    expect(order()).toEqual(expected);
    await screen.update(page({ ...added!, waitsForFirst: false, total: 1, lastArrivedAtMs: VISITOR_VERSIONS_NOW }));
    expect(screen.findByTestId('visitor-events.ask_pressed.first')).not.toBeNull();
    expect(order()).toEqual(expected);
});

it('offers an event from the page for a test and a message until something counts on it, also when the list is opened later', async () => {
    const events = createVisitorEvents().map((event) => event.name === 'ask_pressed' ? { ...event, waitsForFirst: false, total: 9, lastArrivedAtMs: VISITOR_VERSIONS_NOW - 60_000 } : event);
    const useInTest = vi.fn(), tellMe = vi.fn();
    const screen = await renderScreen(<DeploymentEventsView events={events} nowMs={VISITOR_VERSIONS_NOW} onUseInTest={useInTest} onTellMe={tellMe} />);
    await screen.pressByTestIdAsync('visitor-events.ask_pressed.use');
    expect(useInTest).toHaveBeenCalledWith('ask_pressed');
    await screen.pressByTestIdAsync('visitor-events.ask_pressed.tell');
    expect(tellMe).toHaveBeenCalledWith(events[0]);
    for (const name of ['newsletter_signed_up', 'present_opened']) for (const way of ['use', 'tell']) expect(screen.findByTestId(`visitor-events.${name}.${way}`)).toBeNull();
});

it('opens what counts on an event, and brings many tests together', async () => {
    const openUse = vi.fn(), openTests = vi.fn(), pointAgain = vi.fn(), inCode = vi.fn();
    const events = createVisitorEvents();
    const screen = await renderScreen(<DeploymentEventsView events={events} nowMs={VISITOR_VERSIONS_NOW} onOpenUse={openUse} onOpenTests={openTests} onPointAgain={pointAgain} onMakePartOfCode={inCode} />);
    await screen.pressByTestIdAsync('visitor-events.newsletter_signed_up.test.sign-up');
    expect(openUse).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'test', id: 'sign-up' }), 'newsletter_signed_up');
    expect(screen.findByTestId('visitor-events.order_placed.test.test-0')).toBeNull();
    await screen.pressByTestIdAsync('visitor-events.order_placed.tests');
    expect(openTests).toHaveBeenCalledTimes(1);
    expect(screen.findByTestId('visitor-events.basket_added.missing')).not.toBeNull();
    await screen.pressByTestIdAsync('visitor-events.basket_added.again');
    expect(pointAgain).toHaveBeenCalledWith(events.find((event) => event.name === 'basket_added'));
    await screen.pressByTestIdAsync('visitor-events.basket_added.code');
    expect(inCode).toHaveBeenCalledWith(events.find((event) => event.name === 'basket_added'));
});

it('keeps an ordinary row when others still press a part that a visitor missed, and says where and when', async () => {
    const openUse = vi.fn();
    const events = createVisitorEvents();
    const missed = events.find((event) => event.name === 'newsletter_signed_up')!;
    const screen = await renderScreen(<DeploymentEventsView events={events} nowMs={VISITOR_VERSIONS_NOW} onOpenUse={openUse} onPointAgain={vi.fn()} onMakePartOfCode={vi.fn()} />);
    const row = () => screen.getTextContent(screen.findByTestId('visitor-events.newsletter_signed_up')!);
    expect(row()).toContain(t('visitorVersions.perWeek', { count: '370' }));
    expect(screen.getTextContent(screen.findByTestId('visitor-events.newsletter_signed_up.missed')!)).toContain(new URL(missed.missing!.address).pathname);
    expect(row()).not.toContain(t('visitorVersions.partGone'));
    await screen.pressByTestIdAsync('visitor-events.newsletter_signed_up.test.sign-up');
    expect(openUse).toHaveBeenCalledTimes(1);
    // Nothing came after the other one was noticed: its warning stands alone.
    expect(screen.findByTestId('visitor-events.basket_added.missing')).not.toBeNull();
    expect(screen.findByTestId('visitor-events.basket_added.missed')).toBeNull();
    expect(screen.findByTestId('visitor-events.order_placed.missed')).toBeNull();
});

it('keeps what arrived when something about it could not be read, with one way to try again', async () => {
    const retry = vi.fn();
    const events = createVisitorEvents();
    const screen = await renderScreen(<DeploymentEventsView events={events} nowMs={VISITOR_VERSIONS_NOW} incomplete onRetry={retry} />);
    expect(screen.getTextContent()).toContain(t('visitorVersions.eventsSomeMissing'));
    expect(screen.findByTestId('visitor-events.newsletter_signed_up')).not.toBeNull();
    await screen.pressByTestIdAsync('visitor-events.retry');
    expect(retry).toHaveBeenCalledTimes(1);
});

it('leaves its name to the bar of a phone', async () => {
    const { Dimensions } = await import('react-native');
    const size = vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
    try {
        const setTitle = vi.fn();
        const screen = await renderScreen(<NavigationTitleChromeProvider showsTitle showsBack={false} publisher={{ setTitle, setBack: () => {} }}><DeploymentEventsView events={createVisitorEvents()} nowMs={VISITOR_VERSIONS_NOW} /></NavigationTitleChromeProvider>);
        expect(setTitle).toHaveBeenLastCalledWith(t('visitorVersions.events'));
        expect(screen.findAll((node) => node.props.accessibilityRole === 'header' && screen.getTextContent(node) === t('visitorVersions.events'))).toHaveLength(0);
    } finally { size.mockRestore(); }
});
