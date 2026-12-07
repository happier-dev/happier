import { beforeEach, describe, expect, it, vi } from 'vitest';

// DNS is the system boundary this policy must not cross per request.
const dnsLookup = vi.hoisted(() => vi.fn(async () => [{ address: '127.0.0.1', family: 4 }]));
vi.mock('node:dns/promises', () => ({ lookup: dnsLookup, default: { lookup: dnsLookup } }));

import { assertVoiceSpeechHttpRecipient } from './voiceSpeechHttpPolicy';

describe('Voice speech HTTP endpoint policy', () => {
    const policy = Object.freeze({
        normalizedBaseUrl: 'http://192.168.1.20:11434/v1',
        origin: 'http://192.168.1.20:11434',
        insecureHttpConfirmed: true,
    });

    beforeEach(() => {
        dnsLookup.mockClear();
    });

    it('reaches a confirmed LAN endpoint with no DNS lookup', () => {
        expect(() => assertVoiceSpeechHttpRecipient({
            policy,
            requestUrl: 'http://192.168.1.20:11434/v1/audio/speech',
        })).not.toThrow();
        expect(dnsLookup).not.toHaveBeenCalled();
    });

    it('requires the exact machine-bound consent before HTTP', () => {
        expect(() => assertVoiceSpeechHttpRecipient({
            policy: { ...policy, insecureHttpConfirmed: false },
            requestUrl: 'http://192.168.1.20:11434/v1/audio/speech',
        })).toThrow(expect.objectContaining({ code: 'provider_unavailable' }));
    });

    it('keeps the credential on the configured origin and base path', () => {
        for (const requestUrl of [
            'http://attacker.example/v1/audio/speech',
            'http://192.168.1.20:11435/v1/audio/speech',
            'http://192.168.1.20:11434/v2/audio/speech',
            'http://192.168.1.20:11434/v1/audio/speech?redirect=http://attacker.example',
        ]) {
            expect(() => assertVoiceSpeechHttpRecipient({ policy, requestUrl }))
                .toThrow(expect.objectContaining({ code: 'provider_unavailable' }));
        }
        expect(dnsLookup).not.toHaveBeenCalled();
    });
});
