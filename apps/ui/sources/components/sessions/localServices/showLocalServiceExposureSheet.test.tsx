import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import type { IModal } from '@/modal/types';
import type { CustomModalChromeConfig } from '@/modal/types';
import type { LocalServiceTemporaryOfferV1 } from '@happier-dev/protocol/local/services/public/v1';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { t } from '@/text';

const modalSpies = vi.hoisted(() => ({
    show: vi.fn<IModal['show']>(() => 'modal-id'),
}));

vi.mock('@/modal', async () => {
    const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
    return createModalModuleMock({ spies: { show: modalSpies.show } }).module;
});

import { showLocalServiceExposureSheet } from './showLocalServiceExposureSheet';

type ShownSheet = Readonly<{
    component: React.ComponentType<Record<string, unknown>>;
    props: Record<string, unknown>;
    chrome?: { phonePresentation?: string };
}>;

const HOUR_MS = 3_600_000;
const TAILNET_OFFER = { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false, availability: 'available' } as const satisfies LocalServiceTemporaryOfferV1;

/**
 * Open the sheet the way the Services row does and hand back what `Modal.show` was asked to draw. The first lifetime
 * is the Home's maximum ("while it runs"); the rest are the shorter limits the person may pick instead.
 */
function openSheet(input: Readonly<{
    modes: readonly ('secret_link' | 'people')[];
    ttls?: readonly number[];
    temporaryOffers?: readonly LocalServiceTemporaryOfferV1[];
    homeRoute?: 'publicAddress' | 'quickTunnel';
    homeUnavailableSubtitle?: string;
    address?: string;
    onDecision?: (decision: unknown) => void;
}>): ShownSheet {
    void showLocalServiceExposureSheet({
        serviceTitle: 'web',
        ...(input.address ? { address: input.address } : {}),
        modeChoices: input.modes.map((mode) => ({ mode, label: mode === 'secret_link' ? 'Anyone with the link' : 'People you choose' })),
        ttlChoices: (input.ttls ?? [24 * HOUR_MS]).map((ttlMs) => ({ ttlMs, label: `${ttlMs / 60_000} min` })),
        temporaryOffers: input.temporaryOffers,
        ...(input.homeUnavailableSubtitle ? { homeUnavailableSubtitle: input.homeUnavailableSubtitle } : {}),
        ...(input.homeRoute ? { homeRoute: input.homeRoute } : {}),
        testIDPrefix: 'sheet',
    }).then((decision) => input.onDecision?.(decision));
    const config = modalSpies.show.mock.calls.at(-1)?.[0] as unknown as ShownSheet | undefined;
    if (!config) throw new Error('the exposure sheet was never shown');
    return config;
}

async function renderSheet(sheet: ShownSheet) {
    const onClose = () => {};
    const published: { chrome: CustomModalChromeConfig | null } = { chrome: null };
    function SheetWithChrome() {
        const [chrome, setChrome] = React.useState<CustomModalChromeConfig | null>(null);
        published.chrome = chrome;
        return <>{React.createElement(sheet.component, { ...sheet.props, onClose, setChrome })}
            {chrome?.kind === 'card' ? chrome.footer : null}</>;
    }
    const screen = await renderScreen(<SheetWithChrome />);
    return Object.assign(screen, { published });
}

async function commit(screen: Awaited<ReturnType<typeof renderSheet>>) {
    await pressTestInstanceAsync(screen.findByTestId('sheet-commit'), 'share').catch(() => undefined);
    await Promise.resolve();
}

describe('showLocalServiceExposureSheet', () => {
    beforeEach(() => {
        modalSpies.show.mockClear();
    });

    it('opens as the shared phone sheet, asking who can open it with the people they choose first', async () => {
        const decisions: unknown[] = [];
        const sheet = openSheet({ modes: ['secret_link', 'people'], onDecision: (decision) => decisions.push(decision) });
        expect(sheet.chrome?.phonePresentation).toBe('sheet');
        const screen = await renderSheet(sheet);

        expect(screen.findByTestId('sheet-mode:people')?.props.accessibilityState?.checked).toBe(true);
        expect(screen.findByTestId('sheet-mode:secret_link')?.props.accessibilityState?.checked).toBe(false);
        // A people share creates nothing until someone is chosen to open it.
        await commit(screen);
        expect(decisions).toEqual([]);
    });

    it('shares with anyone who has the link, for as long as it runs by default', async () => {
        const decisions: unknown[] = [];
        const screen = await renderSheet(openSheet({
            modes: ['secret_link', 'people'], ttls: [24 * HOUR_MS, HOUR_MS], onDecision: (decision) => decisions.push(decision),
        }));
        await pressTestInstanceAsync(screen.findByTestId('sheet-mode:secret_link'), 'anyone with the link');
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.consequenceReach'));

        await commit(screen);
        // An ordinary Home share at the Home's maximum lifetime: no route of its own.
        expect(decisions).toEqual([{ mode: 'secret_link', ttlMs: 24 * HOUR_MS }]);
    });

    it('lets the person pick a shorter limit in the lifetime row', async () => {
        const decisions: unknown[] = [];
        const screen = await renderSheet(openSheet({
            modes: ['secret_link'], ttls: [24 * HOUR_MS, 8 * HOUR_MS, HOUR_MS], onDecision: (decision) => decisions.push(decision),
        }));
        const lifetime = screen.findAllByType(ValueFieldSelect).find((field) => field.props.testID === 'sheet-ttl');
        if (!lifetime) throw new Error('the lifetime row offers no choice');
        expect(lifetime.props.selectedId).toBe(String(24 * HOUR_MS));
        expect(lifetime.props.items.map((item: { id: string }) => item.id)).toEqual([24, 8, 1].map((hours) => String(hours * HOUR_MS)));

        await act(async () => { lifetime.props.onSelect(String(HOUR_MS)); });
        await commit(screen);
        expect(decisions).toEqual([{ mode: 'secret_link', ttlMs: HOUR_MS }]);
    });

    it('reads the one allowed lifetime as a fact when there is no shorter limit to pick', async () => {
        const screen = await renderSheet(openSheet({ modes: ['secret_link'], ttls: [600_000] }));

        expect(screen.findAllByType(ValueFieldSelect).filter((field) => field.props.testID === 'sheet-ttl')).toHaveLength(0);
        expect(screen.findByTestId('sheet-ttl-fixed')).not.toBeNull();
    });

    it('names where the service runs under the title', async () => {
        const screen = await renderSheet(openSheet({ modes: ['secret_link'], address: 'localhost:3000' }));

        const chrome = screen.published.chrome;
        if (chrome?.kind !== 'card') throw new Error('Expected the service sharing card');
        expect(String(chrome.subtitle ?? '')).toContain('localhost:3000');
    });

    it('shares through the Home with its quick-tunnel note when the Home has no public address', async () => {
        const screen = await renderSheet(openSheet({ modes: ['secret_link', 'people'], homeRoute: 'quickTunnel', temporaryOffers: [TAILNET_OFFER] }));

        expect(screen.findByTestId('sheet-route:home')?.props.accessibilityState?.checked).toBe(true);
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.temporary.homeQuickTunnel'));
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.temporary.homeNote'));
        // The tailnet is the other value of the same row, not a tab or a chooser of its own.
        expect(screen.findByTestId('sheet-route:tailnet')).not.toBeNull();
        expect(screen.findByTestId('sheet-mode:tailnet')).toBeNull();
    });

    it('says the Home shares through its public address when it has one, without the temporary tag', async () => {
        const screen = await renderSheet(openSheet({ modes: ['secret_link'], homeRoute: 'publicAddress' }));

        expect(screen.findByTestId('sheet-route:home')?.props.accessibilityState?.checked).toBe(true);
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.temporary.homePublicAddress'));
        expect(screen.getTextContent()).not.toContain(t('localServices.publicPreview.temporary.homeQuickTunnel'));
        expect(screen.getTextContent()).not.toContain(t('localServices.publicPreview.temporary.homeNote'));
        expect(screen.findByTestId('sheet-route:tailnet')).toBeNull();
    });

    it('shares through the tailnet, where who can open it is no longer a choice', async () => {
        const decisions: unknown[] = [];
        const screen = await renderSheet(openSheet({
            modes: ['secret_link', 'people'], temporaryOffers: [TAILNET_OFFER], onDecision: (decision) => decisions.push(decision),
        }));
        await pressTestInstanceAsync(screen.findByTestId('sheet-route:tailnet'), 'your tailnet');

        expect(screen.findByTestId('sheet-mode:people')).toBeNull();
        expect(screen.findByTestId('sheet-mode:secret_link')).toBeNull();
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.temporary.reachTailnet'));

        await commit(screen);
        expect(decisions).toEqual([{ mode: 'tailnet', ttlMs: 24 * HOUR_MS, temporaryProvider: 'tailscaleServe' }]);
    });

    it('opens on the tailnet when Home sharing is unavailable and the tailnet is the one way that works', async () => {
        const decisions: unknown[] = [];
        const screen = await renderSheet(openSheet({
            modes: [], ttls: [600_000], homeUnavailableSubtitle: 'Public previews are turned off on the Home.',
            temporaryOffers: [TAILNET_OFFER], onDecision: (decision) => decisions.push(decision),
        }));
        expect(screen.findByTestId('sheet-route:tailnet')?.props.accessibilityState?.checked).toBe(true);
        expect(screen.findByTestId('sheet-route:home')?.props.accessibilityState?.disabled).toBe(true);

        await commit(screen);
        expect(decisions).toEqual([{ mode: 'tailnet', ttlMs: 600_000, temporaryProvider: 'tailscaleServe' }]);
    });

    it('keeps the Home and says why an occupied tailnet address cannot be chosen', async () => {
        const decisions: unknown[] = [];
        const screen = await renderSheet(openSheet({
            modes: ['secret_link'],
            temporaryOffers: [{ ...TAILNET_OFFER, availability: 'unavailable', reasonCode: 'tailscale_root_slot_conflict' }],
            onDecision: (decision) => decisions.push(decision),
        }));
        expect(screen.findByTestId('sheet-route:tailnet')?.props.accessibilityState?.disabled).toBe(true);
        expect(screen.getTextContent()).toContain(t('localServices.publicPreview.temporary.tailscaleSlotOccupied'));

        await commit(screen);
        expect(decisions).toEqual([{ mode: 'secret_link', ttlMs: 24 * HOUR_MS }]);
    });
});
