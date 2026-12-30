import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';

import { createEmptyAccountBootstrapHttpResponse } from '@/dev/testkit/fixtures/accountBootstrapHttpBoundary';
import { createLegacyAccountEncryptionCurrentnessFixture, createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { installDisconnectedServerSocketBoundary, restoreServerAccountForTest } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { encodeBase64 } from '@/encryption/base64';

// posthog-react-native is the vendor boundary: record what reaches the SDK.
const posthog = vi.hoisted(() => ({ calls: [] as Array<[string, ...unknown[]]>, distinctId: null as string | null }));
vi.mock('posthog-react-native', () => ({
    default: class {
        capture(...args: unknown[]) { posthog.calls.push(['capture', ...args]); }
        screen(...args: unknown[]) { posthog.calls.push(['screen', ...args]); }
        group(...args: unknown[]) { posthog.calls.push(['group', ...args]); }
        identify(id: string, ...args: unknown[]) { posthog.calls.push(['identify', id, ...args]); posthog.distinctId = id; }
        getDistinctId() { return posthog.distinctId ?? 'generated'; }
        reset() { posthog.distinctId = null; }
        async flush() {}
        async optIn() {}
        async optOut() {}
    },
}));
vi.mock('@/config', async importOriginal => {
    const original = await importOriginal<typeof import('@/config')>();
    return { ...original, config: { ...original.config, postHogKey: 'ph_test_key', postHogHost: 'https://posthog.example.test',
        happierAnalyticsUrl: undefined, happierAnalyticsKey: undefined } };
});
installDisconnectedServerSocketBoundary();

beforeAll(async () => { await import('@/sync/syncEngine'); }, 180_000);
const disposers: Array<() => Promise<void>> = [];
afterEach(async () => { for (const dispose of disposers.splice(0).reverse()) await dispose(); });

function home(name: string, options: Readonly<{ encrypted: boolean; settings: Record<string, unknown>; held?: Promise<void>; onSettingsRead?: () => void }>) {
    const key = new Uint8Array(32).fill(name.length);
    const accountId = `account-${name}`;
    const serverIdentityId = `srv_privacy_${name}`;
    const content = options.encrypted ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
        writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
        material: { type: 'legacy', secret: key }, payload: options.settings, randomBytes: length => new Uint8Array(length).fill(1),
    }) } : { t: 'plain', v: options.settings };
    return {
        serverUrl: `https://privacy-${name}.example.test`, serverIdentityId,
        credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
            ...(options.encrypted ? { secret: encodeBase64(key, 'base64url') } : {}) },
        request: async (input: RequestInfo | URL, init?: RequestInit) => {
            const route = new URL(String(input)).pathname;
            if (route === '/v1/features' || route === '/v1/features/authenticated') {
                return Response.json(createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } }));
            }
            if (route === '/v2/account/settings' && (init?.method ?? 'GET') === 'GET') {
                options.onSettingsRead?.();
                await options.held;
                return Response.json({ content, version: 4 });
            }
            if (route === '/v1/account/encryption/currentness') {
                return Response.json(options.encrypted ? createLegacyAccountEncryptionCurrentnessFixture({ secret: key })
                    : createPlainAccountEncryptionCurrentnessFixture());
            }
            return createEmptyAccountBootstrapHttpResponse(route, init);
        },
    };
}

it.each([
    ['an encrypted Account that refuses', true, true],
    ['a Plain Account that allows', false, false],
] as const)('sends nothing for the next Home before its choice is known: %s', async (_name, encrypted, analyticsOptOut) => {
    const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
    const { settingsDefaults } = await import('@/sync/domains/settings/settings');
    const { tracking, getTrackingAnonymousUserId } = await import('@/track');
    if (!tracking) throw new Error('expected tracking to be enabled');
    const suffix = encrypted ? 'refusing' : 'plain';
    const first = home(`first-${suffix}`, { encrypted: true, settings: { analyticsOptOut: false, crashReportsOptOut: false } });
    const restored = await restoreServerAccountForTest({ ...first, prepareHome: async ({ id }) => {
        saveAccountSettings({ serverId: id, accountId: `account-first-${suffix}` }, { ...settingsDefaults, analyticsOptOut: false, crashReportsOptOut: false }, 4);
    } });
    disposers.push(restored.dispose);
    await vi.waitFor(() => expect(globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__).toBe(false), { timeout: 5000 });
    const firstId = getTrackingAnonymousUserId();
    expect(firstId).toBeTruthy();
    tracking.capture('first_home');
    expect(posthog.calls).toContainEqual(['capture', 'first_home', expect.anything()]);
    posthog.calls.length = 0;

    let release = () => {};
    const held = new Promise<void>(resolve => { release = resolve; });
    let read = false;
    const next = await restoreServerAccountForTest({ activation: 'switch', additionalRequestOrigins: [first.serverUrl],
        ...home(`next-${suffix}`, { encrypted, held, onSettingsRead: () => { read = true; }, settings: { analyticsOptOut, crashReportsOptOut: analyticsOptOut } }) });
    disposers.push(next.dispose);
    await vi.waitFor(() => expect(read).toBe(true), { timeout: 5000 });
    tracking.capture('before_choice');
    expect(posthog.calls).toEqual([]);
    expect(posthog.distinctId).toBeNull();
    expect(getTrackingAnonymousUserId()).not.toBe(firstId);
    expect(Boolean(getTrackingAnonymousUserId())).toBe(encrypted);
    expect(globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__).toBeUndefined();

    release();
    await vi.waitFor(() => expect(globalThis.__HAPPIER_CRASH_REPORTS_OPTOUT__).toBe(analyticsOptOut), { timeout: 5000 });
    tracking.capture('after_choice');
    expect(posthog.calls.map(([method, name]) => [method, name])).toEqual(analyticsOptOut ? [] : [['capture', 'before_choice'], ['capture', 'after_choice']]);
    expect(posthog.distinctId).toBeNull();
});
