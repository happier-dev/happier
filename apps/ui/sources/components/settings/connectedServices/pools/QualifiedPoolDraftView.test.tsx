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
afterEach(async () => { await standardCleanup(); });

it('names the real collection draft as the pool is typed, clears on leaving and never creates before submit', async () => {
    const create = vi.fn();
    function DraftRow() {
        return <CollectionDraftRow testID="pool-draft-title" titles={useCollectionDraftTitle()} placeholder="Untitled pool" />;
    }
    const element = (shown: boolean) => <CollectionDraftTitleScope><DraftRow />{shown ? <QualifiedPoolDraftView
        serviceLabel="Work service" accounts={[]} creating={false} onCreate={create} onDiscard={() => {}}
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

it('submits the selected owned account and share when their id strings match', async () => {
    const create = vi.fn();
    const teamCredential = { teamId: 'team-one', resourceId: 'same-id' };
    const screen = await renderScreen(<QualifiedPoolDraftView
        serviceLabel="Work service" accounts={[{ accountId: 'same-id', name: 'Personal account', identity: null }]}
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
