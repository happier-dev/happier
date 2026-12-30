import * as React from 'react';
import { expect, it, vi } from 'vitest';

import type { InboxMachineCause, InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Text } from '@/components/ui/text/Text';
import { createMachineFixture, createMachineMetadataFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createInboxAttentionFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { readInboxItemFocus } from '../inboxItemFocus';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/inbox' }).module;
});

const HOME = 'home-a';
const WORKSHOP = 'workshop-id';
const TITLES = { tax: 'Tax service', receipts: 'Customer receipts', emails: 'Shipping emails', stock: 'Stock list' };
type Standing = InboxSharedCause['affected'][number]['standing'];

function cause(standing: InboxMachineCause['standing'], workers: Partial<Record<keyof typeof TITLES, Standing>>): InboxMachineCause {
    return { kind: 'machine', key: 'cause-workshop', serverId: HOME, machineId: WORKSHOP, standing,
        sinceMs: Date.now() - 600_000, repairedAtMs: standing === 'repaired' ? Date.now() - 60_000 : null,
        workerCount: 4, idle: [{ serverId: HOME, sessionId: 'stock' }],
        affected: Object.entries(workers).map(([id, state]) => ({ itemKey: `session:${id}`, standing: state,
            address: { kind: 'session', serverId: HOME, id }, titleSource: { serverId: HOME, sessionId: id } })) };
}

function model(sharedCauses: readonly InboxSharedCause[]): InboxModel {
    return {
        ...createInboxAttentionFixture(HOME), sharedCauses,
        openApprovals: [], openUsageNotices: [], friendRequests: [], actionOperationEntries: [], workGroups: [],
        sessionPresentation: { sessionsNeedingAttention: [], readySessions: [], markAllReadTargets: [], pendingRequestHydrationTargets: [] },
        targetBySessionAddress: new Map(), pendingReadKeys: new Set(), readUnavailableReasonBySessionAddress: new Map(),
        markAllReadUnavailableReason: null, markAllPending: false, isLoading: false, spansHomes: false,
    } as unknown as InboxModel;
}

function seedNames() {
    storage.setState({ sessionListRowsByServerId: { [HOME]: Object.fromEntries(Object.entries(TITLES).map(([id, name]) => [id,
        buildSessionListRenderableFromSession(createSessionFixture({ id, serverId: HOME, encryptionMode: 'plain',
            metadata: { path: '/shop', host: 'workshop', name } }))])) } });
    storage.getState().applyMachines([createMachineFixture({ id: WORKSHOP,
        metadata: createMachineMetadataFixture({ host: 'workshop', displayName: 'Workshop' }) })], true, { sourceServerId: HOME });
}

/** One Inbox surface in a workspace tab; what it opens is said instead of drawn. */
function hosted<P extends object>(Surface: React.ComponentType<P>) {
    return function Hosted(props: P) {
        const [route, setRoute] = React.useState('/inbox');
        const navigation = React.useMemo<DestinationNavigation>(() => ({
            push: href => setRoute(String(href)), replace: href => setRoute(String(href)), back: () => setRoute('/inbox'),
        }), []);
        return <DestinationInstanceHost tabId="inbox-cause" ref={{ kind: 'inbox', params: {} }} pathname={route} focused visible navigation={navigation}>
            {route === '/inbox' ? <Surface {...props} /> : <Text testID="opened-destination">{route}</Text>}
        </DestinationInstanceHost>;
    };
}

async function renderNeedsYou(sharedCauses: readonly InboxSharedCause[]) {
    seedNames();
    const { InboxContent } = await import('../InboxContent');
    const Inbox = hosted((props: Readonly<{ causes: readonly InboxSharedCause[] }>) => <InboxContent model={model(props.causes)} view="needs_you" />);
    const screen = await renderScreen(<Inbox causes={sharedCauses} />);
    return { screen };
}

async function renderDetail(shown: InboxSharedCause) {
    seedNames();
    const { InboxCauseDetail } = await import('./InboxCauseDetail');
    const Detail = hosted(InboxCauseDetail);
    const screen = await renderScreen(<Detail cause={shown} />);
    return { screen, show: (next: InboxSharedCause) => screen.update(<Detail cause={next} />) };
}

it('stands in the Inbox as one row for everybody the computer holds up, and opens its own detail', async () => {
    const { screen } = await renderNeedsYou([cause('blocked', { tax: 'waiting', receipts: 'waiting', emails: 'needs_you' })]);
    expect(screen.findByTestId('inbox.empty')).toBeNull();
    expect(screen.getTextContent()).toContain(t('inbox.work.types.blocked'));
    expect(screen.getTextContent()).toContain(t('inbox.work.sharedCause.lastSeenWorking', { count: 3 }));
    expect(screen.findHostByTestId(`inbox.cause.${WORKSHOP}`)?.props.accessibilityLabel).toContain(t('sessionWork.workerFollow.offline'));

    await screen.pressByTestIdAsync(`inbox.cause.${WORKSHOP}`);
    const route = new URL(String(screen.findByTestId('opened-destination')?.props.children), 'https://app.test');
    expect(readInboxItemFocus(route.searchParams.get('item')!)).toEqual({ kind: 'cause', serverId: HOME, id: 'cause-workshop' });

    const empty = await renderNeedsYou([]);
    expect(empty.screen.findByTestId('inbox.empty')).not.toBeNull();
});

it('says who was working, who was not and what nobody knows, then only the progress each worker made itself', async () => {
    const { screen, show } = await renderDetail(cause('blocked', { tax: 'waiting', receipts: 'waiting', emails: 'needs_you' }));
    const says = (id: string) => screen.findHostByTestId(`inbox.cause.worker.${id}`)?.props.accessibilityLabel;
    expect(says('tax')).toContain(t('sessionWork.workerFollow.offline'));
    // A request of its own stays said while the computer is away.
    expect(says('emails')).toContain(t('inbox.work.sharedCause.needsYou'));
    expect(screen.getTextContent()).toContain(t('inbox.work.sharedCause.away.idle', { names: 'Stock list', name: 'Workshop', count: 1 }));
    expect(screen.findByTestId('inbox.cause.not-known')).not.toBeNull();

    await show(cause('repaired', { tax: 'resumed', receipts: 'waiting', emails: 'needs_you' }));
    expect(screen.getTextContent()).toContain(t('inbox.work.sharedCause.backOnline', { name: 'Workshop' }));
    expect(says('tax')).toContain(t('inbox.work.sharedCause.resumed'));
    expect(says('receipts')).toContain(t('inbox.work.sharedCause.noUpdate'));
    expect(says('emails')).toContain(t('inbox.work.sharedCause.needsYou'));
    expect(screen.findByTestId('inbox.cause.not-known')).toBeNull();
});

it('opens a worker by itself, and the computer', async () => {
    const first = await renderDetail(cause('blocked', { tax: 'waiting', receipts: 'waiting' }));
    await first.screen.pressByTestIdAsync('inbox.cause.worker.tax');
    expect(first.screen.findByTestId('opened-destination')?.props.children).toContain('tax');
    const second = await renderDetail(cause('blocked', { tax: 'waiting', receipts: 'waiting' }));
    await second.screen.pressByTestIdAsync('inbox.cause.menu.trigger');
    await vi.waitFor(() => expect(second.screen.findByTestId('inbox.cause.open-computer')).not.toBeNull());
    await second.screen.pressByTestIdAsync('inbox.cause.open-computer');
    // A menu closes before its row acts.
    await vi.waitFor(() => expect(second.screen.findByTestId('opened-destination')?.props.children).toContain(`/machines/${WORKSHOP}`));
});
