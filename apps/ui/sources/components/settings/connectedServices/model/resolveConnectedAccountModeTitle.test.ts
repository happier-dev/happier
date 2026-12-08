import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

describe('resolveConnectedAccountModeTitle', () => {
    it('keeps a plugin title and names an untitled mode by what it asks, never by its id', async () => {
        const { resolveConnectedAccountModeTitle } = await import('./resolveConnectedAccountModeTitle');

        expect(resolveConnectedAccountModeTitle({ kind: 'manual', title: 'API key' })).toBe('API key');
        expect(resolveConnectedAccountModeTitle({ kind: 'manual', title: '' })).toBe('connectedServicesSettings.modeManual');
        expect(resolveConnectedAccountModeTitle({ kind: 'oauthDeviceCode', title: '' })).toBe('connectedServicesSettings.modeDeviceCode');
        expect(resolveConnectedAccountModeTitle({ kind: 'oauthAuthorizationCode', title: '' })).toBe('connectedServicesSettings.modeBrowser');
    });

    it('names a setup method by its declared title, so two browser modes never read the same', async () => {
        const { resolveConnectedAccountSetupMethodTitle } = await import('./resolveConnectedAccountModeTitle');

        expect(resolveConnectedAccountSetupMethodTitle({ kind: 'oauthAuthorizationCode', title: 'Sign in with Cloudflare' })).toBe('Sign in with Cloudflare');
        expect(resolveConnectedAccountSetupMethodTitle({ kind: 'oauthAuthorizationCode', title: '' })).toBe('connectedServicesSettings.methodBrowser');
        expect(resolveConnectedAccountSetupMethodTitle({ kind: 'oauthDeviceCode', title: '' })).toBe('connectedServicesSettings.methodCode');
        expect(resolveConnectedAccountSetupMethodTitle({ kind: 'manual', title: 'API token' })).toBe('API token');
    });

    // Providers ORCH ruling 5 (lab credentials crConnect triageWait): a sign-in and a pasted credential are one method
    // and its quiet alternative, each naming the other; two pasted credentials stay peers in one choice.
    it('names each of a sign-in and a pasted credential as the other one\'s alternative, and leaves two pasted credentials peers', async () => {
        const { resolveConnectedAccountSetupMethodSwitchLabels } = await import('./resolveConnectedAccountModeTitle');

        expect(resolveConnectedAccountSetupMethodSwitchLabels([
            { kind: 'oauthAuthorizationCode', title: '' },
            { kind: 'manual', title: 'Access token' },
        ], 'Vercel')).toEqual(['connectedServicesSettings.methodInsteadBrowser', 'connectedServicesSettings.methodInsteadToken']);
        expect(resolveConnectedAccountSetupMethodSwitchLabels([
            { kind: 'oauthAuthorizationCode', title: 'Sign in with Google' },
            { kind: 'manual', title: 'Import native login', credentialOrigin: 'native_import' },
        ], 'Antigravity')).toEqual(['connectedServicesSettings.methodInstead', 'connectedServicesSettings.methodInsteadImport']);
        expect(resolveConnectedAccountSetupMethodSwitchLabels([
            { kind: 'manual', title: 'API key', apiKey: true },
            { kind: 'oauthDeviceCode', title: '' },
        ], 'Acme')).toEqual(['connectedServicesSettings.methodInsteadApiKey', 'connectedServicesSettings.methodInsteadCode']);
        expect(resolveConnectedAccountSetupMethodSwitchLabels([
            { kind: 'manual', title: '', apiKey: true },
            { kind: 'manual', title: 'Google service account' },
        ], 'Gemini')).toEqual([undefined, undefined]);
        expect(resolveConnectedAccountSetupMethodSwitchLabels([
            { kind: 'oauthAuthorizationCode', title: '' },
            { kind: 'oauthDeviceCode', title: '' },
            { kind: 'manual', title: 'Access token' },
        ], 'Acme')).toEqual([undefined, undefined, undefined]);
    });
});
