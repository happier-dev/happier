import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol/account/settings/accountSettings';

import { isConnectedAccountStatusConsented, resolveConnectedAccountStatusConsentContext } from './connectedAccountStatusConsent';
import type { ResolvedContributionRegistry } from '@/plugins/projection/registry/types';

const service = { pluginId: 'acme.agent', localId: 'acme-account' };
const consent = { notice: 'Reads usage from the provider account service.', learnMoreUrl: 'https://provider.test/faq' };

function registry(input: Readonly<{ declared: boolean; usage?: boolean }>): Pick<ResolvedContributionRegistry, 'agents' | 'connectedAccountDescriptorsById'> {
  const descriptor = { pluginId: service.pluginId, definition: { id: service.localId, title: 'Acme',
    ...(input.usage ? { capabilities: ['usage'] } : {}),
    ...(input.declared ? { accountStatusConsent: consent } : {}) } };
  return {
    connectedAccountDescriptorsById: new Map([[`${service.pluginId}/${service.localId}`, descriptor]]),
    agents: [
      // A same-plugin local service reference and a foreign Agent that does not use the service.
      { identity: { pluginId: 'acme.agent', localId: 'acme' }, richDefinition: { definition: { connectedAccounts: [{ service: 'acme-account' }] } } },
      { identity: { pluginId: 'other.agent', localId: 'other' }, richDefinition: { definition: { connectedAccounts: [{ service: 'other-account' }] } } },
    ],
  } as unknown as Pick<ResolvedContributionRegistry, 'agents' | 'connectedAccountDescriptorsById'>;
}

describe('connected account status consent', () => {
  it('reads nothing without consent, and either the Agent setting or pool membership consents on its own', () => {
    const context = resolveConnectedAccountStatusConsentContext(registry({ declared: true }), service);
    expect(context).toEqual({ service, consent, agents: [{ pluginId: 'acme.agent', localId: 'acme' }] });
    const off = accountSettingsParse({});
    const on = accountSettingsParse({ connectedAccountStatusEnabledByTargetKey: { 'agent:acme.agent/acme': true } });
    const otherAgent = accountSettingsParse({ connectedAccountStatusEnabledByTargetKey: { 'agent:other.agent/other': true } });
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: off })).toBe(false);
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: null })).toBe(false);
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: otherAgent })).toBe(false);
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: on })).toBe(true);
    expect(isConnectedAccountStatusConsented({ context, poolMember: true, accountSettings: off })).toBe(true);
  });

  it('turns off a default-on usage reader only through its Read account usage switch, pool members included', () => {
    const context = resolveConnectedAccountStatusConsentContext(registry({ declared: false, usage: true }), service);
    expect(context).toEqual({ service, consent: null, agents: [{ pluginId: 'acme.agent', localId: 'acme' }] });
    const off = accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { 'acme.agent/acme-account': false } });
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: accountSettingsParse({}) })).toBe(true);
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: off })).toBe(false);
    expect(isConnectedAccountStatusConsented({ context, poolMember: true, accountSettings: off })).toBe(false);
  });

  it('lets the per-service switch decide a consent service once set, while pool membership still consents', () => {
    const context = resolveConnectedAccountStatusConsentContext(registry({ declared: true }), service);
    const on = accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { 'acme.agent/acme-account': true } });
    const off = accountSettingsParse({ connectedServicesAccountUsageReadsByServiceIdV1: { 'acme.agent/acme-account': false },
      connectedAccountStatusEnabledByTargetKey: { 'agent:acme.agent/acme': true } });
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: on })).toBe(true);
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: off })).toBe(false);
    expect(isConnectedAccountStatusConsented({ context, poolMember: true, accountSettings: off })).toBe(true);
  });

  it('keeps every service that declares no consent gate and reads no usage readable', () => {
    const context = resolveConnectedAccountStatusConsentContext(registry({ declared: false }), service);
    expect(context).toBeNull();
    expect(isConnectedAccountStatusConsented({ context, poolMember: false, accountSettings: accountSettingsParse({}) })).toBe(true);
  });
});
