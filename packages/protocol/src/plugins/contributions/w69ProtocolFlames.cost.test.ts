import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  derivePluginAccountContributionRegistrationRights,
  derivePluginAccountExecutionArtifactSlots,
  derivePluginClientContributionRegistrationRights,
  derivePluginContributionRegistrationRights,
  derivePluginDaemonContributionRegistrationRights,
  getPluginContributionCatalogEntryV2,
  listDeclaredPluginContributionFamilies,
  listPluginContributionIdentities,
} from './catalog.js';
import { parseKeybindingRule } from '../../actions/settings/keyboardPreferenceMutations.js';
import {
  ConnectedAccountUiProjectionEntryV1Schema,
  projectConnectedAccountDescriptorV1,
} from '../../connect/connectedAccountUiProjectionV1.js';
import { PluginConnectedAccountDescriptorContributionV2Schema } from '../../connect/pluginConnectedAccountAuthenticationV2.js';

describe('W69-WEB-A14-FLAMES protocol cost contracts', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('T1: catalog registration-right derivation avoids String.split and scans only host-eligible manifest keys', () => {
    const baseContributes: Record<string, unknown> = {
      actions: [
        { id: 'daemon-act', execution: { target: 'daemon' } },
        { id: 'acct-act', execution: { target: 'account', account: { artifactId: 'acct-art', exportName: 'run' } } },
        { id: 'client-act', execution: { target: 'client', client: { artifactId: 'ui-art', exportName: 'open' }, platforms: ['web', 'ios'] } },
      ],
      resources: [
        { id: 'pkg-res', source: 'packaged' },
        { id: 'dyn-daemon', source: 'dynamic' },
        { id: 'dyn-acct', source: 'dynamic', execution: { target: 'account', account: { artifactId: 'acct-art', exportName: 'res' } } },
      ],
      connectedAccountDescriptors: [
        {
          id: 'acct-svc',
          title: 'Account Service',
          authentication: {
            kind: 'oauth',
            account: { artifactId: 'acct-art', exportName: 'auth' },
          },
        },
      ],
      voiceProviders: [
        {
          id: 'voice-web',
          kind: 'conversation',
          client: { artifactId: 'ui-art', exportName: 'voice' },
          platforms: ['web'],
        },
      ],
      ui: {
        views: [{ id: 'main-view' }],
        renderers: [{ id: 'main-renderer' }],
      },
      themes: [{ id: 'aurora' }],
    };

    const readKeys = new Set<string>();
    const trackedContributes = new Proxy(baseContributes, {
      get(target, prop, receiver) {
        if (typeof prop === 'string') readKeys.add(prop);
        return Reflect.get(target, prop, receiver);
      },
    });

    const splitSpy = vi.spyOn(String.prototype, 'split');

    readKeys.clear();
    const accountSlots = derivePluginAccountExecutionArtifactSlots(trackedContributes);
    const accountSlotKeyReads = readKeys.size;

    readKeys.clear();
    const accountRights = derivePluginAccountContributionRegistrationRights(trackedContributes, {
      artifactId: 'acct-art',
      exportName: 'run',
    });
    const accountRightKeyReads = readKeys.size;

    readKeys.clear();
    const clientRights = derivePluginClientContributionRegistrationRights(trackedContributes, {
      artifactId: 'ui-art',
      exportName: 'open',
      platform: 'web',
    });
    const clientRightKeyReads = readKeys.size;

    readKeys.clear();
    const daemonRights = derivePluginDaemonContributionRegistrationRights(trackedContributes);
    const daemonRightKeyReads = readKeys.size;

    const allRights = derivePluginContributionRegistrationRights(baseContributes);
    const splitCalls = splitSpy.mock.calls.length;
    splitSpy.mockRestore();

    // Exact semantic parity across all host partitions.
    expect(accountSlots.map((slot) => slot.contributionId)).toEqual([
      'acct-act',
      'resources/dyn-acct',
      'connectedAccountDescriptors/acct-svc',
    ]);
    expect(accountRights).toHaveLength(1);
    expect(accountRights[0]?.localId).toBe('acct-act');
    expect(clientRights).toHaveLength(1);
    expect(clientRights[0]?.localId).toBe('client-act');
    expect(daemonRights.map((r) => `${r.family}:${r.localId}`)).toEqual([
      'actions:daemon-act',
      'resources:dyn-daemon',
      'connectedAccountDescriptors:acct-svc',
    ]);
    expect(allRights).toHaveLength(8);
    expect(getPluginContributionCatalogEntryV2('ui.views')?.manifestKey).toBe('ui.views');
    expect(getPluginContributionCatalogEntryV2('missing.key')).toBeNull();
    expect(listDeclaredPluginContributionFamilies(baseContributes)).toContain('ui.views');
    expect(listPluginContributionIdentities(baseContributes)).toContainEqual({ family: 'ui.views', localId: 'main-view' });

    // Cost contracts (RED on baseline: splitCalls ~350+, key reads ~65 per host query!).
    expect(splitCalls).toBe(0);
    // One read per Account-eligible family: Provider definitions joined them with Account execution.
    expect(accountSlotKeyReads).toBeLessThanOrEqual(5);
    expect(accountRightKeyReads).toBeLessThanOrEqual(5);
    expect(clientRightKeyReads).toBeLessThanOrEqual(6);
    expect(daemonRightKeyReads).toBeLessThanOrEqual(28);
  });

  it('T2: parseKeybindingRule avoids String.split and RegExp.test on ASCII keybindings while preserving all edge cases', () => {
    const splitSpy = vi.spyOn(String.prototype, 'split');
    const regexSpy = vi.spyOn(RegExp.prototype, 'test');

    const cases = [
      'Mod+K',
      'Ctrl+Shift+2',
      'Alt+/',
      'Enter',
      'Escape',
      'Shift+=',
      'Mod+,',
      ' CmdOrCtrl + Alt + ArrowUp ',
      'Ctrl+K Ctrl+C',
      'Ctrl+K,Ctrl+C',
      'Ctrl+K+C',
      '?',
      'a',
      '9',
    ];
    const results = cases.map((binding) => parseKeybindingRule(binding));
    const splitCalls = splitSpy.mock.calls.length;
    const regexCalls = regexSpy.mock.calls.length;
    splitSpy.mockRestore();
    regexSpy.mockRestore();

    expect(results[0]).toMatchObject({ binding: 'Mod+K', mod: true, key: 'k', code: 'KeyK' });
    expect(results[1]).toMatchObject({ binding: 'Ctrl+Shift+2', ctrl: true, shift: true, key: '2', code: 'Digit2' });
    expect(results[2]).toMatchObject({ binding: 'Alt+/', alt: true, key: '/', code: 'Slash' });
    expect(results[5]).toMatchObject({ binding: 'Shift+=', shift: true, key: '=', code: 'Equal' });
    expect(results[6]).toMatchObject({ binding: 'Mod+,', mod: true, key: ',' });
    expect(results[7]).toMatchObject({ mod: true, alt: true, key: 'ArrowUp', code: 'ArrowUp' });
    expect(results[8]?.key).toBeUndefined();
    expect(results[9]?.key).toBeUndefined();
    expect(results[10]?.key).toBeUndefined();
    expect(results[11]).toMatchObject({ key: '?', code: 'Slash' });
    expect(results[12]).toMatchObject({ key: 'a', code: 'KeyA' });
    expect(results[13]).toMatchObject({ key: '9', code: 'Digit9' });

    // Cost contracts (RED on baseline: splitCalls === 14, regexCalls > 20!).
    expect(splitCalls).toBe(0);
    expect(regexCalls).toBe(0);
  });

  it('T3: projectConnectedAccountDescriptorV1 preserves exact schema output across optional fields', () => {
    const fullDescriptor = PluginConnectedAccountDescriptorContributionV2Schema.parse({
      id: 'acme-cloud',
      title: 'Acme Cloud',
      description: 'Acme connected account',
      ui: { shortName: 'Acme' },
      authentication: {
        defaultModeId: 'manual',
        modes: [{ id: 'manual', kind: 'manual', outcomeReconciliation: 'none', fields: [] }],
      },
      capabilities: ['usage'],
      recoveryCredits: { supported: true },
      billingUrl: 'https://acme.example.com/billing',
    });

    const diagnostics = ['ok'];
    const projected = projectConnectedAccountDescriptorV1({
      descriptor: fullDescriptor,
      serviceId: 'acme-cloud',
      pluginId: 'acme.cloud',
      provenance: 'first_party',
      sourceKind: 'bundled',
      availability: { state: 'available', reason: 'account_declaration' },
      diagnostics,
      nativeLoginRequiredBy: [],
    });

    expect(projected.id).toBe('acme-cloud');
    expect(projected.description).toBe('Acme connected account');
    expect(projected.billingUrl).toBe('https://acme.example.com/billing');
    expect(projected.capabilities).toEqual(['usage']);
    expect(projected.diagnostics).toEqual(['ok']);
    expect(projected.diagnostics).not.toBe(diagnostics);
    expect('nativeLoginRequiredBy' in projected).toBe(false);
    expect('usageIdentity' in projected).toBe(false);
    expect('accountStatusConsent' in projected).toBe(false);
    expect(ConnectedAccountUiProjectionEntryV1Schema.safeParse(projected).success).toBe(true);
  });
});
