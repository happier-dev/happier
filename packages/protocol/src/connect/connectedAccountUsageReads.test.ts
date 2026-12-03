import { describe, expect, it } from 'vitest';

import { accountSettingsParse } from '../account/settings/accountSettings.js';
import {
    hasConnectedAccountUsageReadsSwitch,
    resolveConnectedAccountUsageReadsEnabled,
    updateConnectedAccountUsageReads,
} from './connectedAccountUsageReads.js';

const codex = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
const consentService = { pluginId: 'acme.agent', localId: 'acme-account' };
const consentAgent = 'agent:acme.agent/acme';

describe('Read account usage switch', () => {
    it('is on by default for a usage reader without a consent declaration, and off once switched off', () => {
        expect(resolveConnectedAccountUsageReadsEnabled({ service: codex, consentRequired: false, consentAgentTargets: [],
            accountSettings: accountSettingsParse({}) })).toBe(true);
        expect(resolveConnectedAccountUsageReadsEnabled({ service: codex, consentRequired: false, consentAgentTargets: [],
            accountSettings: accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { 'happier.agent.codex/openai-codex': false } }) })).toBe(false);
    });

    it('reads a 0.2 value written under the released built-in service id', () => {
        expect(resolveConnectedAccountUsageReadsEnabled({ service: codex, consentRequired: false, consentAgentTargets: [],
            accountSettings: accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { 'openai-codex': false } }) })).toBe(false);
    });

    it('keeps a consent service off by default and honours the earlier per-Agent value until the switch is set', () => {
        const read = (settings: unknown) => resolveConnectedAccountUsageReadsEnabled({ service: consentService, consentRequired: true,
            consentAgentTargets: [consentAgent], accountSettings: accountSettingsParse(settings) });
        expect(read({})).toBe(false);
        expect(read({ connectedAccountStatusEnabledByTargetKey: { [consentAgent]: true } })).toBe(true);
        expect(read({ connectedAccountStatusEnabledByTargetKey: { [consentAgent]: true },
            connectedServicesAccountUsageReadsByServiceIdV1: { 'acme.agent/acme-account': false } })).toBe(false);
    });

    it('writes the qualified key and drops the released alias', () => {
        expect(updateConnectedAccountUsageReads({ valuesByServiceKey: { 'openai-codex': false, other: true },
            serviceKey: 'happier.agent.codex/openai-codex', value: true })).toEqual({ other: true, 'happier.agent.codex/openai-codex': true });
        expect(updateConnectedAccountUsageReads({ valuesByServiceKey: { 'happier.agent.codex/openai-codex': false },
            serviceKey: 'happier.agent.codex/openai-codex', value: null })).toEqual({});
    });

    it('offers the switch to usage readers and consent services only', () => {
        expect(hasConnectedAccountUsageReadsSwitch({ capabilities: ['usage'] })).toBe(true);
        expect(hasConnectedAccountUsageReadsSwitch({ capabilities: [], accountStatusConsent: { notice: 'x', learnMoreUrl: 'https://x.test' } })).toBe(true);
        expect(hasConnectedAccountUsageReadsSwitch({ capabilities: ['scmHostingToken'] })).toBe(false);
    });
});
