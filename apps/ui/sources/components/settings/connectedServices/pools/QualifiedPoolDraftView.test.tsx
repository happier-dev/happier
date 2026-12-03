import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { CollectionDraftRow } from '@/components/ui/lists/collection/CollectionList';
import { CollectionDraftTitleScope, useCollectionDraftTitle } from '@/components/ui/lists/collection/CollectionDraftTitle';
import { QualifiedPoolDraftView } from './QualifiedPoolDraftView';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
// The consent dialog is a platform boundary: answer it by pressing the next scripted button.
const dialog = vi.hoisted(() => ({ answers: [] as string[], messages: [] as Array<string | undefined> }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: {
    alertAsync: async (_title, message, buttons) => {
        dialog.messages.push(message);
        const answer = dialog.answers.shift();
        buttons?.find((button) => button.text === answer)?.onPress?.();
    },
} }).module);
afterEach(async () => { await standardCleanup(); });

it('names the real collection draft as the pool is typed, clears on leaving and never creates before submit', async () => {
    const create = vi.fn();
    function DraftRow() {
        return <CollectionDraftRow testID="pool-draft-title" titles={useCollectionDraftTitle()} placeholder="Untitled pool" />;
    }
    const element = (shown: boolean) => <CollectionDraftTitleScope><DraftRow />{shown ? <QualifiedPoolDraftView
        service={{ pluginId: 'acme.agent.work', localId: 'work-account' }} serviceLabel="Work service" accounts={[]} creating={false} onCreate={create} onDiscard={() => {}}
    /> : null}</CollectionDraftTitleScope>;
    const screen = await renderScreen(element(true));
    const field = screen.tree.root.findAll(node => node.props.testID === 'connected-services-pool-draft:name'
        && typeof node.props.onDraftChange === 'function')[0];
    expect(field).toBeDefined();
    // Until it is named, the page is called what its draft row is called.
    expect(screen.getTextContent()).toContain('connectedServicesCollection.newPoolDraft(service=Work service)');
    await act(async () => { field!.props.onDraftChange(' Work pool '); });
    expect(screen.findHostByTestId('pool-draft-title')!.findAll(node => node.children.includes('Work pool'))).not.toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
    await screen.update(element(false));
    expect(screen.findHostByTestId('pool-draft-title')!.findAll(node => node.children.includes('Untitled pool'))).not.toHaveLength(0);
    expect(create).not.toHaveBeenCalled();
});

const CONSENT_SERVICE = { pluginId: 'acme.agent.relay', localId: 'relay-account' } as const;
const PLAIN_SERVICE = { pluginId: 'acme.agent.plain', localId: 'plain-account' } as const;
const CONSENT_NOTICE = 'Reads usage from the relay account service.';
const NOTICE_ID = 'connected-services-pool-draft:account-status-consent';

async function installConsentDescriptors() {
    const { installConnectedAccountDescriptorProjection } = await import('@/sync/domains/connectedServices/connectedServiceRegistry');
    const { advanceConnectedAccountDescriptorProjectionState, createConnectedAccountDescriptorProjectionLoadingState } =
        await import('@/sync/domains/connectedServices/connectedAccountDescriptorProjection');
    const { ConnectedAccountUiProjectionEntryV1Schema } = await import('@happier-dev/protocol/connect/connectedAccountUiProjectionV1');
    const descriptor = (service: typeof CONSENT_SERVICE | typeof PLAIN_SERVICE, consent: boolean) => ConnectedAccountUiProjectionEntryV1Schema.parse({
        id: service.localId, pluginId: service.pluginId, serviceId: service.localId,
        provenance: 'external', sourceKind: 'plugin', title: service.localId,
        authentication: { defaultModeId: 'oauth', modes: [{ id: 'oauth', kind: 'oauthDeviceCode', outcomeReconciliation: 'none' }] },
        capabilities: ['usage'], availability: { state: 'available', reason: 'enabled' }, diagnostics: [],
        ...(consent ? { accountStatusConsent: {
            notice: { key: 'relay.accountStatusNotice', fallback: CONSENT_NOTICE },
            learnMoreUrl: 'https://relay.example.test/faq',
        } } : {}),
    });
    installConnectedAccountDescriptorProjection(advanceConnectedAccountDescriptorProjectionState(
        createConnectedAccountDescriptorProjectionLoadingState('consent-test'),
        { kind: 'ready', descriptors: [descriptor(CONSENT_SERVICE, true), descriptor(PLAIN_SERVICE, false)], conflicts: [] },
    ));
}

function draft(service: typeof CONSENT_SERVICE | typeof PLAIN_SERVICE, onCreate: () => void) {
    return <QualifiedPoolDraftView service={service} serviceLabel="Relay" accounts={[]} creating={false}
        onCreate={onCreate} onDiscard={() => {}} />;
}

async function nameAndCreate(screen: Awaited<ReturnType<typeof renderScreen>>) {
    const field = screen.tree.root.findAll(node => node.props.testID === 'connected-services-pool-draft:name'
        && typeof node.props.onDraftChange === 'function')[0];
    await act(async () => { field!.props.onDraftChange('Relay pool'); });
    await screen.pressByTestIdAsync('connected-services-pool-draft:create');
}

it('asks account-status consent before creating a pool for a service that declares it', async () => {
    await installConsentDescriptors();
    // Real Action admission and URL opening; Linking is the native OS boundary.
    await import('@/sync/ops/actions/defaultActionExecutor');
    const { Linking } = await import('react-native');
    const openSpy = vi.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
    const create = vi.fn();
    const screen = await renderScreen(draft(CONSENT_SERVICE, create));
    expect(screen.findHostByTestId(NOTICE_ID)).toBeNull();

    dialog.answers = ['connectedServices.accountStatusConsent.learnMore', 'common.cancel'];
    await nameAndCreate(screen);
    await vi.waitFor(() => expect(openSpy).toHaveBeenCalledWith('https://relay.example.test/faq'));
    expect(dialog.messages).toEqual([CONSENT_NOTICE, CONSENT_NOTICE]);
    expect(create).not.toHaveBeenCalled();

    dialog.answers = ['common.continue'];
    await screen.pressByTestIdAsync('connected-services-pool-draft:create');
    await vi.waitFor(() => expect(create).toHaveBeenCalledWith({ displayName: 'Relay pool', accountIds: [] }));
    openSpy.mockRestore();
});

it('creates a pool for a service without consent-gated account status without asking', async () => {
    await installConsentDescriptors();
    dialog.messages = [];
    const create = vi.fn();
    const screen = await renderScreen(draft(PLAIN_SERVICE, create));
    await nameAndCreate(screen);
    await vi.waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(dialog.messages).toEqual([]);
});

it('submits the selected owned account and share when their id strings match', async () => {
    const create = vi.fn();
    const teamCredential = { teamId: 'team-one', resourceId: 'same-id' };
    const screen = await renderScreen(<QualifiedPoolDraftView
        service={PLAIN_SERVICE} serviceLabel="Work service" accounts={[{ accountId: 'same-id', name: 'Personal account', identity: null }]}
        sharedCandidates={[
            { teamCredential, title: 'Team account', eligible: true },
            { teamCredential: { ...teamCredential, resourceId: 'unavailable' }, title: 'Unavailable account', eligible: false },
        ]}
        creating={false} onCreate={create} onDiscard={() => {}}
    />);
    expect(screen.findHostByTestId('connected-services-pool-draft:member:team:unavailable')).toBeNull();
    await act(async () => screen.changeTextByTestId('connected-services-pool-draft:name:field', 'Mixed pool'));
    await screen.pressByTestIdAsync('connected-services-pool-draft:member:same-id');
    await screen.pressByTestIdAsync('connected-services-pool-draft:member:team:same-id');
    await screen.pressByTestIdAsync('connected-services-pool-draft:create');
    expect(create).toHaveBeenCalledWith({ displayName: 'Mixed pool', accountIds: ['same-id'], teamCredentials: [teamCredential] });
});
