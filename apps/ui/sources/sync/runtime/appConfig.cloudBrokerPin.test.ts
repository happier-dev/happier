import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const platform = vi.hoisted(() => ({
    os: 'ios',
    embeddedManifest: undefined as unknown,
    updateConfig: undefined as unknown,
}));
vi.mock('react-native', () => ({ Platform: { get OS() { return platform.os; } } }));
vi.mock('expo-modules-core', () => ({
    requireOptionalNativeModule: (name: string) => name === 'ExponentConstants'
        ? { manifest: platform.embeddedManifest }
        : null,
}));
vi.mock('expo-constants', () => ({ default: { get expoConfig() { return platform.updateConfig; } } }));

import { isInstalledBrokerOAuthPin, loadAppConfig } from './appConfig';

async function publicKeyFromFixtureSeed(byte: number): Promise<string> {
    const { publicKey, secretKey } = await createXWingDraft11Recipient(new Uint8Array(32).fill(byte));
    secretKey.fill(0);
    return encodeBase64(publicKey, 'base64url');
}

function appConfigWithPin(pin: unknown) {
    return { extra: { app: { happierCloudBrokerPin: pin } } };
}

describe('Cloud Broker pin from the installed app', () => {
    let installedPin: {
        v: number;
        homeOrigin: string;
        homeId: string;
        brokerId: string;
        wrappingKey: { keyId: string; publicKey: string };
    };
    const rentalReceiptPublicKey = encodeBase64(new Uint8Array(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES), 'base64url');
    let updatePin: typeof installedPin & { rentalReceiptPublicKey: string };

    beforeAll(async () => {
        installedPin = {
            v: 1,
            homeOrigin: 'https://cloud.example.test',
            homeId: 'srv_cloud',
            brokerId: 'broker_cloud',
            wrappingKey: { keyId: 'key_installed', publicKey: await publicKeyFromFixtureSeed(17) },
        };
        updatePin = {
            ...installedPin,
            wrappingKey: { keyId: 'key_update', publicKey: await publicKeyFromFixtureSeed(29) },
            rentalReceiptPublicKey: encodeBase64(new Uint8Array(ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES).fill(1), 'base64url'),
        };
    });

    beforeEach(() => {
        vi.stubGlobal('__DEV__', false);
        platform.os = 'ios';
        platform.embeddedManifest = undefined;
        platform.updateConfig = appConfigWithPin(updatePin);
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.unstubAllEnvs();
    });

    it.each(['ios', 'android'])('preserves the %s installed pin when an update reports a different key', (os) => {
        platform.os = os;
        const pin = { ...installedPin, rentalReceiptPublicKey };
        const manifest = appConfigWithPin(pin);
        platform.embeddedManifest = os === 'android' ? JSON.stringify(manifest) : manifest;

        expect(loadAppConfig()).toHaveProperty('happierCloudBrokerPin', pin);
    });

    it('preserves a wrapping-only installed pin when an update adds a rental receipt key', () => {
        platform.embeddedManifest = appConfigWithPin(installedPin);

        const { happierCloudBrokerPin } = loadAppConfig();
        expect(happierCloudBrokerPin).toEqual(installedPin);
        expect(isInstalledBrokerOAuthPin(happierCloudBrokerPin)).toBe(false);
    });

    it('accepts all installed OAuth facts as one pin and refuses a partial pin', () => {
        const callbackUrl = 'https://broker.example.test/v1/broker/oauth/callback';
        const appCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';
        const full = { ...installedPin, callbackUrl, appCallbackUrl, proofLifetimeMs: 10000 };
        platform.embeddedManifest = appConfigWithPin(full);
        const { happierCloudBrokerPin } = loadAppConfig();
        expect(happierCloudBrokerPin).toEqual(full);
        expect(isInstalledBrokerOAuthPin(happierCloudBrokerPin)).toBe(true);

        platform.embeddedManifest = appConfigWithPin({ ...installedPin, callbackUrl });
        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it('does not trust an update when the installed app has no Cloud Broker pin', () => {
        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it('does not return a key to the Home-served web app', () => {
        platform.os = 'web';
        platform.embeddedManifest = appConfigWithPin({ ...installedPin, rentalReceiptPublicKey });

        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it.each(['tauri://localhost/', 'http://tauri.localhost/', 'https://tauri.localhost/'])(
        'reads the packaged desktop export at %s without accepting an update pin',
        (href) => {
            platform.os = 'web';
            vi.stubGlobal('location', new URL(href));
            vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => undefined });
            vi.stubEnv('APP_MANIFEST', JSON.stringify(appConfigWithPin(installedPin)));

            expect(loadAppConfig()).toHaveProperty('happierCloudBrokerPin', installedPin);
        },
    );

    it('does not take an update pin when the packaged desktop export has none', () => {
        platform.os = 'web';
        vi.stubGlobal('location', new URL('tauri://localhost/'));
        vi.stubGlobal('__TAURI_INTERNALS__', { invoke: () => undefined });
        vi.stubEnv('APP_MANIFEST', '{}');

        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it.each([
        ['browser serving the same files', 'https://home.example.test/', false],
        ['desktop renderer on a Home', 'https://home.example.test/', true],
        ['desktop dev renderer', 'http://localhost:8081/', true],
        ['desktop renderer on a neighboring origin', 'http://tauri.localhost:8081/', true],
        ['browser without a desktop bridge', 'http://tauri.localhost/', false],
    ])('refuses the same exported pin in a %s', (_context, href, desktop) => {
        platform.os = 'web';
        vi.stubGlobal('location', new URL(href));
        vi.stubGlobal('__TAURI_INTERNALS__', desktop ? { invoke: () => undefined } : undefined);
        vi.stubEnv('APP_MANIFEST', JSON.stringify(appConfigWithPin(installedPin)));

        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it.each([
        ['incorrect length', rentalReceiptPublicKey.slice(0, -1)],
        ['noncanonical encoding', rentalReceiptPublicKey.slice(0, -1) + 'B'],
    ])('refuses an embedded rental receipt key with %s', (_reason, key) => {
        platform.embeddedManifest = appConfigWithPin({ ...installedPin, rentalReceiptPublicKey: key });

        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it('rejects an invalid wrapping key even from the installed app config', () => {
        platform.embeddedManifest = appConfigWithPin({
            ...installedPin,
            wrappingKey: { ...installedPin.wrappingKey, publicKey: 'not-an-x-wing-key' },
        });

        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });
});
