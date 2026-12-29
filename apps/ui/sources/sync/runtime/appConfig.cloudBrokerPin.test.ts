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

import { loadAppConfig } from './appConfig';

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
    let updatePin: typeof installedPin;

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
        };
    });

    beforeEach(() => {
        vi.stubGlobal('__DEV__', false);
        platform.os = 'ios';
        platform.embeddedManifest = undefined;
        platform.updateConfig = appConfigWithPin(updatePin);
    });

    afterEach(() => vi.unstubAllGlobals());

    it.each(['ios', 'android'])('preserves the %s installed pin when an update reports a different key', (os) => {
        platform.os = os;
        const manifest = appConfigWithPin(installedPin);
        platform.embeddedManifest = os === 'android' ? JSON.stringify(manifest) : manifest;

        expect(loadAppConfig()).toHaveProperty('happierCloudBrokerPin', installedPin);
    });

    it('accepts all installed OAuth facts as one pin and refuses a partial pin', () => {
        const callbackUrl = 'https://broker.example.test/v1/broker/oauth/callback';
        const appCallbackUrl = 'https://app.example.test/oauth/connected-account/callback';
        const full = { ...installedPin, callbackUrl, appCallbackUrl, proofLifetimeMs: 10000 };
        platform.embeddedManifest = appConfigWithPin(full);
        expect(loadAppConfig()).toHaveProperty('happierCloudBrokerPin', full);

        platform.embeddedManifest = appConfigWithPin({ ...installedPin, callbackUrl });
        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it('does not trust an update when the installed app has no Cloud Broker pin', () => {
        expect(loadAppConfig()).not.toHaveProperty('happierCloudBrokerPin');
    });

    it('does not return a key to the Home-served web app', () => {
        platform.os = 'web';
        platform.embeddedManifest = appConfigWithPin(installedPin);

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
