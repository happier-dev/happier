import * as React from 'react';
import { expect, it, vi } from 'vitest';

import type { InboxSharedCause } from '@/activity/presentation/inboxSharedCauses';
import { DestinationInstanceHost, type DestinationNavigation } from '@/components/appShell/workspace/DestinationInstanceHost';
import { Text } from '@/components/ui/text/Text';
import { createMachineFixture, createMachineMetadataFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createInboxAttentionFixture } from '@/dev/testkit/fixtures/inboxFixtures';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: () => '/inbox' }).module;
});

const HOME = 'home-a';
const WORKSHOP = 'workshop-id';
const TITLES = { tax: 'Tax service', receipts: 'Customer receipts', emails: 'Shipping emails' };
type Standing = InboxSharedCause['affected'][number]['standing'];

function cause(standing: InboxSharedCause['standing'], workers: Partial<Record<keyof typeof TITLES, Standing>>): InboxSharedCause {
    return { kind: 'machine', key: 'cause-workshop', serverId: HOME, machineId: WORKSHOP, standing,
        sinceMs: Date.now() - 600_000, repairedAtMs: standing === 'repaired' ? Date.now() - 60_000 : null, idleCount: 1,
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

async function renderNeedsYou(sharedCauses: readonly InboxSharedCause[]) {
    storage.setState({ sessionListRowsByServerId: { [HOME]: Object.fromEntries(Object.entries(TITLES).map(([id, name]) => [id,
        buildSessionListRenderableFromSession(createSessionFixture({ id, serverId: HOME, encryptionMode: 'plain',
            metadata: { path: '/shop', host: 'workshop', name } }))])) } });
    storage.getState().applyMachines([createMachineFixture({ id: WORKSHOP,
        metadata: createMachineMetadataFixture({ host: 'workshop', displayName: 'Workshop' }) })], true, { sourceServerId: HOME });
    const { InboxContent } = await import('../InboxContent');
    function HostedInbox(props: Readonly<{ causes: readonly InboxSharedCause[] }>) {
        const [route, setRoute] = React.useState('/inbox');
        const navigation = React.useMemo<DestinationNavigation>(() => ({
            push: href => setRoute(String(href)), replace: href => setRoute(String(href)), back: () => setRoute('/inbox'),
        }), []);
        return <DestinationInstanceHost tabId="inbox-cause" ref={{ kind: 'inbox', params: {} }} pathname={route} focused visible navigation={navigation}>
            {route === '/inbox' ? <InboxContent model={model(props.causes)} view="needs_you" /> : <Text testID="opened-destination">{route}</Text>}
        </DestinationInstanceHost>;
    }
    const screen = await renderScreen(<HostedInbox causes={sharedCauses} />);
    return { screen, show: (causes: readonly InboxSharedCause[]) => screen.update(<HostedInbox causes={causes} />) };
}

it('shows one offline computer with each worker it holds up, then only the progress each worker made itself', async () => {
    const { screen, show } = await renderNeedsYou([cause('blocked', { tax: 'waiting', receipts: 'waiting', emails: 'needs_you' })]);
    const text = () => screen.getTextContent();
    const worker = (id: string) => screen.findHostByTestId(`inbox.cause.worker.${id}`)?.props.accessibilityLabel;

    expect(screen.findByTestId('inbox.empty')).toBeNull();
    expect(text()).toContain(t('inbox.work.sharedCause.offline', { name: 'Workshop' }));
    expect(text()).toContain(t('inbox.work.sharedCause.holdsUp', { count: 3 }));
    expect(worker('tax')).toBe(`Tax service, ${t('inbox.work.sharedCause.waiting')}`);
    expect(worker('emails')).toBe(`Shipping emails, ${t('inbox.work.sharedCause.needsYou')}`);

    await show([cause('repaired', { tax: 'resumed', receipts: 'unknown', emails: 'needs_you' })]);
    expect(text()).toContain(t('inbox.work.sharedCause.backOnline', { name: 'Workshop' }));
    expect(text()).toContain(t('inbox.work.sharedCause.resumedOf', { resumed: 1, count: 3 }));
    expect(worker('receipts')).toBe(`Customer receipts, ${t('inbox.work.sharedCause.noUpdate')}`);
    expect(screen.findByTestId(`inbox.cause.${WORKSHOP}.open`)).toBeNull();

    await show([]);
    expect(screen.findByTestId('inbox.empty')).not.toBeNull();
});

it('opens the computer to repair it, and a worker by itself', async () => {
    const { screen } = await renderNeedsYou([cause('blocked', { tax: 'waiting', receipts: 'waiting' })]);
    await screen.pressByTestIdAsync(`inbox.cause.${WORKSHOP}.open`);
    expect(screen.findByTestId('opened-destination')?.props.children).toContain(`/machines/${WORKSHOP}`);

    const second = await renderNeedsYou([cause('blocked', { tax: 'waiting', receipts: 'waiting' })]);
    await second.screen.pressByTestIdAsync('inbox.cause.worker.tax');
    expect(second.screen.findByTestId('opened-destination')?.props.children).toContain('tax');
});
