import { describe, expect, it } from 'vitest';
import { validateServerConfigValue } from '@happier-dev/protocol/serverConfig/serverConfigCodec';
import { validateHomeSettingsWrite } from '@happier-dev/protocol/serverConfig/homeSettingsWrite';

import { readProviderOffers, resolveProviderOffers } from './providerOffers';
import { BILLING_SERVER_CONFIG } from '../billing/billingServerConfig';

const offer = {
    pluginId: 'happier.machine.vercel', descriptorId: 'vercel-account', kind: 'affiliate',
    url: 'https://vercel.com/signup?ref=happier', userBenefit: 'An introductory credit',
    audience: 'no_connected_account', platformModes: ['web'], regions: ['NL'],
    approvedAt: '2026-01-01T00:00:00.000Z', validUntil: '2026-06-01T00:00:00.000Z',
    internalNote: 'Operator receives 20% commission', dealTerms: '20% commission',
} as const;

describe('Provider offers', () => {
    it('refuses model and coding agent provider offers before publication', () => {
        for (const pluginId of ['happier.model.openai', 'happier.agent.codex', 'happier.voice.anthropic']) {
            expect(readProviderOffers({ HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [{ ...offer, pluginId }] }) }).ok).toBe(false);
            expect(validateServerConfigValue(BILLING_SERVER_CONFIG.HAPPIER_PROVIDER_OFFERS__CONFIG,
                JSON.stringify({ v: 1, offers: [{ ...offer, pluginId }] })).ok).toBe(false);
        }
        expect(readProviderOffers({ HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [offer] }) }).ok).toBe(true);
    });

    it('filters eligibility and projects no private deal terms in deterministic provider order', () => {
        const second = { ...offer, pluginId: 'happier.machine.railway', descriptorId: 'railway-account', url: 'https://railway.com/', audience: 'all' } as const;
        const parsed = readProviderOffers({ HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [offer, second] }) });
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const resolved = resolveProviderOffers(parsed.offers, { region: 'NL', platformMode: 'web', connectedServices: [], now: new Date('2026-02-01T00:00:00.000Z') });
        expect(resolved.map(entry => entry.pluginId)).toEqual(['happier.machine.railway', 'happier.machine.vercel']);
        expect(JSON.stringify(resolved)).not.toContain('commission');
        expect(resolveProviderOffers(parsed.offers, { region: 'NL', platformMode: 'web', connectedServices: [
            { pluginId: offer.pluginId, descriptorId: offer.descriptorId },
        ], now: new Date('2026-02-01T00:00:00.000Z') })).toHaveLength(1);
        expect(resolveProviderOffers(parsed.offers, { region: 'US', platformMode: 'ios', connectedServices: [], now: new Date('2026-02-01T00:00:00.000Z') })).toEqual([]);
        expect(resolveProviderOffers(parsed.offers, { region: 'NL', platformMode: 'web', connectedServices: [], now: new Date('2025-12-01T00:00:00.000Z') })).toEqual([]);
    });

    it('defaults to empty and refuses offers approved for longer than twelve months', () => {
        expect(readProviderOffers({})).toEqual({ ok: true, offers: [] });
        expect(readProviderOffers({ HAPPIER_PROVIDER_OFFERS__CONFIG: JSON.stringify({ v: 1, offers: [
            { ...offer, validUntil: '2027-02-01T00:00:00.000Z' },
        ] }) }).ok).toBe(false);
    });

    it('uses the audited owner settings path without exposing private terms as a plain setting', () => {
        const key = 'HAPPIER_PROVIDER_OFFERS__CONFIG';
        const configured = JSON.stringify({ v: 1, offers: [offer] });
        expect(validateHomeSettingsWrite(BILLING_SERVER_CONFIG, {
            values: { [key]: configured },
        })).toMatchObject({ ok: false, reason: 'secret_in_values' });
        expect(validateHomeSettingsWrite(BILLING_SERVER_CONFIG, {
            values: {}, secrets: { [key]: { replace: configured } },
        }).ok).toBe(true);
        expect(validateHomeSettingsWrite(BILLING_SERVER_CONFIG, {
            values: {}, secrets: { [key]: { replace: JSON.stringify({ v: 1, offers: [{ ...offer, pluginId: 'happier.model.openai' }] }) } },
        }).ok).toBe(false);
    });
});
