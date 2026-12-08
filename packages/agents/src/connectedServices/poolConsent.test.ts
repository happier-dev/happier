import { describe, expect, it } from 'vitest';

import {
    isConnectedServiceAccountUsageReadsEnabled,
    isConnectedServiceProviderAccountAccessAllowed,
    resolveAgentAccountUsageReadServices,
    resolveConnectedServiceAccountUsageReads,
    resolveConnectedServicePoolConsentPolicy,
} from './poolConsent.js';

describe('connected service account-usage reads', () => {
    it('admits Antigravity provider-account access only for pool members, with the FAQ notice', () => {
        expect(resolveConnectedServicePoolConsentPolicy('antigravity')).toEqual({
            required: true,
            learnMoreUrl: 'https://antigravity.google/docs/faq',
        });
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: false })).toBe(false);
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: true })).toBe(true);
    });

    it('applies the same rule to Gemini accounts', () => {
        expect(resolveConnectedServicePoolConsentPolicy('gemini').required).toBe(true);
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'gemini', poolMember: false })).toBe(false);
    });

    it('keeps the released per-agent Google values working and lets the per-service switch decide once set', () => {
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: false,
            settings: { legacyByAgentId: { agy: true } } })).toBe(true);
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: false,
            settings: { legacyByAgentId: { agy: false, gemini: true } } })).toBe(false);
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: false,
            settings: { byServiceId: { antigravity: true } } })).toBe(true);
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: false,
            settings: { byServiceId: { antigravity: false }, legacyByAgentId: { agy: true } } })).toBe(false);
        // Pool membership stays a consent for Google services even with the switch off.
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'antigravity', poolMember: true,
            settings: { byServiceId: { antigravity: false } } })).toBe(true);
    });

    it('reads usage by default for services that declare default-on reads, and stops when the switch is off', () => {
        expect(resolveConnectedServiceAccountUsageReads('claude-subscription')).toMatchObject({
            defaultEnabled: true, confirmBeforeEnabling: false,
        });
        expect(resolveConnectedServicePoolConsentPolicy('openai-codex')).toEqual({ required: false, learnMoreUrl: null });
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'claude-subscription', poolMember: false })).toBe(true);
        expect(isConnectedServiceAccountUsageReadsEnabled({ serviceId: 'openai-codex', settings: null })).toBe(true);
        // Off means off for default-on services, pool members included.
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'openai-codex', poolMember: true,
            settings: { byServiceId: { 'openai-codex': false } } })).toBe(false);
    });

    it('lists the declared services of an agent and nothing for an agent without a quota reader', () => {
        expect(resolveAgentAccountUsageReadServices('agy')).toEqual([{
            serviceId: 'antigravity', defaultEnabled: false, confirmBeforeEnabling: true,
            learnMoreUrl: 'https://antigravity.google/docs/faq',
        }]);
        expect(resolveAgentAccountUsageReadServices('claude').map((entry) => entry.serviceId)).toEqual(['claude-subscription']);
        expect(resolveAgentAccountUsageReadServices('opencode')).toEqual([]);
    });

    it('leaves services without a declaration unrestricted', () => {
        expect(resolveConnectedServiceAccountUsageReads('anthropic')).toBeNull();
        expect(isConnectedServiceProviderAccountAccessAllowed({ serviceId: 'anthropic', poolMember: false,
            settings: { byServiceId: { anthropic: false } } })).toBe(true);
    });
});
