import { describe, expect, it } from 'vitest';

import { createPluginInstallationReviewFixture } from '@happier-dev/protocol/testing/pluginInstallationReviewFixture';

import { t } from '@/text';
import { listPluginInstallConsentFacts } from './pluginInstallApprovalFacts';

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

  it('displays the Connect Account scope for a changed required declaration and deduplicates Agent purposes', () => {
    const requiredHostAccess = review.requiredHostAccess.filter((entry) => entry.capability === 'connectedAccounts');
    const fact = { key: 'settingsPlugins.installReviewSections.requiredAccess', value: 'Connected accounts' };
    for (const authorityExpansion of [
      ['requiredHostAccess'],
      ['requiredHostAccess', 'connectedAccountPurpose'],
    ] as const) {
      expect(listPluginInstallConsentFacts({
        ...pending, authorityExpansion: [...authorityExpansion], review: { ...review, requiredHostAccess },
      })).toMatchObject([{ key: 'identity' }, fact]);
    }
    expect(listPluginInstallConsentFacts({
      ...pending, authorityExpansion: ['connectedAccountPurpose'], review: { ...review, requiredHostAccess: [] },
    })).toMatchObject([{ key: 'identity' }, fact]);
  });

  it('summarizes a first install with the publisher and disclosed scopes', () => {
    expect(listPluginInstallConsentFacts({
      ...pending, reason: 'firstInstall', currentVersion: null, authorityExpansion: [],
    })).toMatchObject([
      { key: 'identity', value: `Speech · 2.0.0\n${t('settingsPlugins.installReviewSections.publisherUnverified', { id: 'acme', displayName: 'Acme' })}` },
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
      { key: 'settingsPlugins.installReviewSections.rawCredentials', value: 'API key' },
    ]);
  });
});
