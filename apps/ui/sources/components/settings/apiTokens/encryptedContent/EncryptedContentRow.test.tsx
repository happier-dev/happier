import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { HAPPIER_CLOUD_ORIGIN } from '@happier-dev/cli-common/happierCloud';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('react-native-reanimated', async () => (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

const { EncryptedContentRow, isEncryptedContentConsentOffered } = await import('./EncryptedContentRow');

afterEach(() => { standardCleanup(); });

const KEY = 'settingsApiTokens.encryptedContentConsent';

function Host(props: Readonly<{ presentation: 'consent' | 'manage'; resource: string; recorded?: boolean; onChange?: (next: boolean) => void }>) {
    const [value, setValue] = React.useState(props.recorded ?? false);
    // A consent draft follows the switch; Manage shows only what the Home recorded, so its value is not changed here.
    return <EncryptedContentRow presentation={props.presentation} resource={props.resource} home="Mira’s Home"
        value={value} onValueChange={(next) => { props.onChange?.(next); if (props.presentation === 'consent') setValue(next); }} />;
}

describe('EncryptedContentRow', () => {
    it('on a consent draft, says what turning it on does and follows the switch', async () => {
        const screen = await renderScreen(<Host presentation="consent" resource="https://home.mirakovac.dev/mcp" />);
        expect(screen.getTextContent()).toContain(`${KEY}.body`);
        expect(screen.getTextContent()).not.toContain(`${KEY}.refusedBody`);
        await act(async () => { screen.findByTestId('encrypted-content:switch')!.props.onValueChange(true); });
        expect(screen.findByTestId('encrypted-content:switch')!.props.value).toBe(true);
    });

    it('in Manage, an older connection without the consent leads with the refusal and keeps the recorded value', async () => {
        const changes: boolean[] = [];
        const screen = await renderScreen(<Host presentation="manage" resource="https://home.mirakovac.dev/mcp" onChange={(next) => changes.push(next)} />);
        expect(screen.getTextContent()).toContain(`${KEY}.refusedBody`);
        await act(async () => { screen.findByTestId('encrypted-content:switch')!.props.onValueChange(true); });
        expect(changes).toEqual([true]);
        expect(screen.findByTestId('encrypted-content:switch')!.props.value).toBe(false);
    });

    it('names who runs the server from the connection’s own address', async () => {
        const cloud = await renderScreen(<Host presentation="consent" resource={`${HAPPIER_CLOUD_ORIGIN}/mcp`} />);
        expect(cloud.getTextContent()).toContain(`${KEY}.operatorHappier`);
        const own = await renderScreen(<Host presentation="consent" resource="https://home.mirakovac.dev/mcp" />);
        expect(own.getTextContent()).toContain(`${KEY}.operatorHost`);
    });

    it('waits while a change saves, and says when it was not saved', async () => {
        const screen = await renderScreen(<EncryptedContentRow presentation="manage" resource="https://home.example/mcp" home="h"
            value onValueChange={() => {}} pending failed />);
        expect(screen.findByTestId('encrypted-content:switch')!.props.disabled).toBe(true);
        expect(screen.findByTestId('encrypted-content:failed')).toBeTruthy();
    });
});

describe('EncryptedContentRow announcement', () => {
    it('announces its changed statement unless the host announces the change itself', async () => {
        const row = (announceChange?: boolean) => <EncryptedContentRow presentation="consent" resource="https://home.example/mcp"
            home="h" value={false} onValueChange={() => {}} announceChange={announceChange} />;
        expect((await renderScreen(row())).findByTestId('encrypted-content')!.props.accessibilityLiveRegion).toBe('polite');
        expect((await renderScreen(row(false))).findByTestId('encrypted-content')!.props.accessibilityLiveRegion).toBe('none');
    });
});

describe('isEncryptedContentConsentOffered', () => {
    const oauth = { ...API_TOKEN_FULL_GRANT_V1, oauth: { resource: 'https://home.example/mcp', scope: 'mcp:tools' } };
    const root = { grant: oauth, parentTokenId: null, embedConfig: null };
    it('offers it only for a root assistant connection on an encrypted Account', () => {
        expect(isEncryptedContentConsentOffered('e2ee', root)).toBe(true);
        expect(isEncryptedContentConsentOffered('plain', root)).toBe(false);
        expect(isEncryptedContentConsentOffered(null, root)).toBe(false);
        expect(isEncryptedContentConsentOffered('e2ee', { ...root, parentTokenId: 'parent' })).toBe(false);
        expect(isEncryptedContentConsentOffered('e2ee', { ...root, grant: API_TOKEN_FULL_GRANT_V1 })).toBe(false);
    });
});
