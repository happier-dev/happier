import { describe, expect, it } from 'vitest';

import {
    canSafelyAutoAdoptCanonicalServerUrl,
    isInsecureRemoteHttpServerUrl,
    isLocalishHostname,
    isLoopbackServerUrl,
    isLocalishServerUrl,
} from './serverUrlClassification';

describe('serverUrlClassification', () => {
    it('detects local-ish hostnames', () => {
        expect(isLocalishHostname('localhost')).toBe(true);
        expect(isLocalishHostname('127.0.0.1')).toBe(true);
        expect(isLocalishHostname('192.168.1.2')).toBe(true);
        expect(isLocalishHostname('100.64.0.1')).toBe(true);
        expect(isLocalishHostname('my-nas')).toBe(true);
        expect(isLocalishHostname('api.happier.dev')).toBe(false);
    });

    it('detects local-ish server URLs by hostname', () => {
        expect(isLocalishServerUrl('http://127.0.0.1:3005')).toBe(true);
        expect(isLocalishServerUrl('http://192.168.0.2:3005')).toBe(true);
        expect(isLocalishServerUrl('https://api.happier.dev')).toBe(false);
    });

    it('treats the complete IPv4 loopback range as unreachable from another device', () => {
        expect(isLoopbackServerUrl('http://127.0.0.2:3005')).toBe(true);
        expect(isLoopbackServerUrl('http://127.255.255.254:3005')).toBe(true);
        expect(isLoopbackServerUrl('http://192.168.0.2:3005')).toBe(false);
    });

    it('detects insecure remote http URLs', () => {
        expect(isInsecureRemoteHttpServerUrl('http://api.happier.dev')).toBe(true);
        expect(isInsecureRemoteHttpServerUrl('http://127.0.0.1:3005')).toBe(false);
    });

    it.each([
        'http://localhost:3005', 'http://[::1]:3005', 'http://10.0.0.4:3005', 'http://172.16.0.4:3005', 'http://192.168.1.4:3005',
        'http://169.254.1.4:3005', 'http://[fd7a:115c:a1e0::1]:3005', 'http://100.64.0.1:3005', 'http://100.127.255.254:3005',
        'http://box.tailnet.ts.net:3005', 'http://box.tailnet.ts.net.:3005', 'http://box.local:3005', 'http://box:3005',
    ])('knows that %s stays on a private network', (address) => {
        expect(isInsecureRemoteHttpServerUrl(address)).toBe(false);
    });

    it.each([
        'http://203.0.113.4:3005', 'http://172.32.0.4:3005', 'http://100.128.0.1:3005', 'http://100.63.255.255:3005',
        'http://ts.net.example.test', 'http://evilts.net', 'http://10.example.test', 'http://[2001:db8::1]:3005',
    ])('knows that others can read %s on the way', (address) => {
        expect(isInsecureRemoteHttpServerUrl(address)).toBe(true);
    });

    it('does not count a tailnet name as a local address: it can also be public over HTTPS', () => {
        expect(isLocalishHostname('box.tailnet.ts.net')).toBe(false);
    });

    it('auto-adopts only for safe upgrades', () => {
        expect(canSafelyAutoAdoptCanonicalServerUrl({
            currentUrl: 'http://127.0.0.1:3005',
            advertisedUrl: 'https://canonical.example.test',
        })).toBe(true);

        expect(canSafelyAutoAdoptCanonicalServerUrl({
            currentUrl: 'http://public.example.test',
            advertisedUrl: 'https://public.example.test',
        })).toBe(true);

        expect(canSafelyAutoAdoptCanonicalServerUrl({
            currentUrl: 'http://public.example.test',
            advertisedUrl: 'https://canonical.example.test',
        })).toBe(false);

        expect(canSafelyAutoAdoptCanonicalServerUrl({
            currentUrl: 'https://public.example.test',
            advertisedUrl: 'http://public.example.test',
        })).toBe(false);
    });
});
