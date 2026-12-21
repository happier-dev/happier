import { describe, expect, it } from 'vitest';

import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';

import { t } from '@/text';
import { listPluginInstallConsentFacts, presentPluginInstallApprovalRows } from './pluginInstallApprovalFacts';

const review = createPluginInstallationReviewFixture({
  displayName: 'Speech',
  version: '2.0.0',
  publisherIdentity: { status: 'unverified', id: 'acme', displayName: 'Acme' },
  requiredHostAccess: [
    {
      id: 'network',
      capability: 'network',
      reason: 'Call the service.',
      authorizationClass: 'cooperativeDisclosure',
      normalizedScope: {
        methods: ['POST'],
        targets: [{ kind: 'fixedOrigin', origin: 'https://speech.example' }],
      },
    },
    {
      id: 'accounts',
      capability: 'connectedAccounts',
      reason: 'Use your account.',
      authorizationClass: 'hostResourceSelection',
      normalizedScope: { serviceRefs: ['oauth'], operations: ['use'] },
    },
  ],
  requestInterceptors: [
    { id: 'auth', origins: ['https://api.example'], priority: 0 },
  ],
  rawCredentialAccess: [
    {
      accessMode: 'raw',
      contribution: { pluginId: 'acme.example', localId: 'speech' },
      credentialSlot: {
        id: 'api_key',
        title: 'API key',
        purpose: 'voice.speech',
      },
      sourceClass: { kind: 'savedSecret', secretKinds: ['apiKey'] },
      realm: 'daemon',
      phase: 'speech',
      request: { kind: 'environment', keys: ['VOICE_TOKEN'] },
    },
  ],
});

describe('listPluginInstallConsentFacts', () => {
  const pending = {
    kind: 'reviewRequired',
    reviewKind: 'installation',
    pendingChangeId: 'p1',
    reason: 'authorityExpansion',
    currentVersion: '1.0.0',
    review,
  } as const;

  it('keeps the Machine’s observed rights distinct from unknown on a reopened consent review', () => {
    const observed = {
      ...pending,
      authorityExpansion: [],
      review: createPluginInstallationReviewFixture({
        daemonRights: {
          freshness: 'current',
          observation: {
            version: 1, observedAt: 1, daemonUid: 0, daemonUsername: 'root', daemonIdentity: 'root',
            rootEquivalentGroups: [], passwordlessSudoToRoot: 'denied', managedDropIn: 'absent',
            tailscaledOperator: { authorization: 'allowed' },
          },
        },
      }),
    };
    const combined = listPluginInstallConsentFacts(observed).filter(fact => fact.key === 'daemonRights');
    expect(combined).toHaveLength(1);
    expect(combined[0]?.value).toContain('last reported administrator power');
    expect(combined[0]?.value).toContain('Tailscale');

    const reopen = (change: typeof observed) => presentPluginInstallApprovalRows([{
      kind: 'value', path: 'preview.pluginInstall.pendingReview', title: 'Review', value: JSON.stringify(change),
    }]).filter(row => row.path === 'preview.pluginInstall.pendingReview#daemonRights');
    expect(reopen(observed)).toMatchObject([{ value: combined[0]?.value }]);
    const unknown = reopen({ ...observed, review: createPluginInstallationReviewFixture() });
    expect(unknown).toHaveLength(1);
    expect(unknown[0]).toMatchObject({ value: expect.stringContaining('administrator power is unknown') });
    expect(unknown[0]).not.toMatchObject({ value: expect.stringContaining('Tailscale') });
  });

  it('displays the Connect Account scope for a changed required declaration and deduplicates Agent purposes', () => {
    const requiredHostAccess = review.requiredHostAccess.filter((entry) => entry.capability === 'connectedAccounts');
    const fact = { key: 'settingsPlugins.installReviewSections.requiredAccess', value: 'Connected accounts' };
    for (const authorityExpansion of [
      ['requiredHostAccess'],
      ['requiredHostAccess', 'connectedAccountPurpose'],
    ] as const) {
      expect(listPluginInstallConsentFacts({
        ...pending, authorityExpansion: [...authorityExpansion], review: { ...review, requiredHostAccess },
      })).toMatchObject([{ key: 'identity' }, { key: 'daemonRights' }, fact]);
    }
    expect(listPluginInstallConsentFacts({
      ...pending, authorityExpansion: ['connectedAccountPurpose'], review: { ...review, requiredHostAccess: [] },
    })).toMatchObject([{ key: 'identity' }, { key: 'daemonRights' }, fact]);
  });

  it('summarizes a first install with the publisher and disclosed scopes', () => {
    expect(listPluginInstallConsentFacts({
      ...pending, reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
    })).toMatchObject([
      { key: 'identity', value: `Speech · 2.0.0\n${t('settingsPlugins.installReviewSections.publisherUnverified', { id: 'acme', displayName: 'Acme' })}` },
      { key: 'daemonRights' },
      { key: 'settingsPlugins.installReviewSections.requiredAccess', value: 'Network, Connected accounts' },
      { key: 'settingsPlugins.installReviewSections.requestInterceptors', value: 'https://api.example' },
      { key: 'settingsPlugins.installReviewSections.rawCredentials', value: 'API key' },
    ]);
  });

  it('shows the changed scope and the replaced version in an update review', () => {
    expect(listPluginInstallConsentFacts({
      ...pending,
      authorityExpansion: ['rawCredentialAccess'],
      review: { ...review, publisherIdentity: { status: 'unavailable' } },
    })).toMatchObject([
      { key: 'identity', value: 'Speech · 2.0.0\n1.0.0 → 2.0.0' },
      { key: 'daemonRights' },
      { key: 'settingsPlugins.installReviewSections.rawCredentials', value: 'API key' },
    ]);
  });
});
