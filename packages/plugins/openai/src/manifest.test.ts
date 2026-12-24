import {
  derivePluginDaemonContributionRegistrationRights,
  ingestPluginManifestV2,
} from '@happier-dev/protocol';
import { HAPPIER_HOSTED_VOICE_CONTRIBUTION } from '@happier-dev/protocol/voice/settings/hostedConversation';
import { HAPPIER_HOSTED_VOICE_IDENTITY } from '@happier-dev/plugin-sdk/voice';
import { describe, expect, it } from 'vitest';

import { OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID } from './constants.js';
import { PLUGIN_MANIFEST } from './manifest.js';

describe('OpenAI Voice plugin manifest', () => {
  it('owns the standard OpenAI API-key Connected Account selected by qualified consumers', () => {
    expect(ingestPluginManifestV2(PLUGIN_MANIFEST)).toMatchObject({ ok: true });
    expect(PLUGIN_MANIFEST.contributes.connectedAccountDescriptors).toMatchObject([{
      id: 'openai',
      title: expect.objectContaining({ fallback: 'OpenAI API key' }),
      authentication: {
        defaultModeId: 'api-key',
        modes: [{
          id: 'api-key',
          kind: 'manual',
          directExport: {
            contractVersion: 'happier.team-credential-manual-connected-account-direct.v1',
          },
          outcomeReconciliation: 'none',
          fields: [{
            id: 'token',
            title: expect.objectContaining({ fallback: 'OpenAI API key' }),
            schema: { type: 'string', minLength: 1 },
            secret: true,
          }],
        }],
      },
    }]);
  });

  it('publishes its API-key descriptor for daemon runtime activation', () => {
    expect(derivePluginDaemonContributionRegistrationRights(
      PLUGIN_MANIFEST.contributes,
    )).toContainEqual(expect.objectContaining({
      family: 'connectedAccountDescriptors',
      localId: 'openai',
    }));
  });

  it('owns client-auth mediation in the Voice declaration without a private action route', () => {
    expect(PLUGIN_MANIFEST).not.toHaveProperty('hostAccess');
    expect(PLUGIN_MANIFEST.contributes).not.toHaveProperty('actions');
    expect(PLUGIN_MANIFEST.contributes.voiceProviders[0]?.credentials).toMatchObject({
      slot: { id: 'api_key', purpose: 'voice.client-auth' },
      hostMediated: {
        operations: [expect.objectContaining({
          id: 'client-auth',
          purpose: 'voice.client-auth',
          credentialSlotId: 'api_key',
        })],
      },
    });
  });

  it('advertises the shared realtime provider on every Voice client platform', () => {
    expect(PLUGIN_MANIFEST.contributes.voiceProviders[0]?.mark)
      .toEqual({ kind: 'connected_service', serviceId: 'openai' });
    expect(PLUGIN_MANIFEST.contributes.voiceProviders[0]?.platforms).toEqual([
      'web',
      'ios',
      'android',
    ]);
  });

  it('discloses processing and retention for BYO and custom OpenAI connections', () => {
    const settings = PLUGIN_MANIFEST.contributes.voiceProviders.find(
      provider => provider.id === OPENAI_VOICE_PROVIDER_CONTRIBUTION_ID,
    )?.settings;
    const disclosure = settings?.privacyDisclosure;
    expect(disclosure).toMatchObject({
      key: 'settingsVoice.realtimeProviders.openai.realtimePrivacyDisclosure',
    });
    const fallback = typeof disclosure === 'string' ? disclosure : disclosure?.fallback ?? '';
    expect(fallback).toMatch(/audio/iu);
    expect(fallback).toMatch(/conversation/iu);
    expect(fallback).toMatch(/OpenAI/iu);
    expect(fallback).toMatch(/own OpenAI account.*settings and terms/iu);
    expect(fallback).toMatch(/custom endpoint.*selected Provider connection/iu);
    expect(settings?.privacyFacts).toMatchObject({
      retention: { key: 'settingsVoice.pages.privacy.servicePolicy' },
    });
    expect(fallback).not.toMatch(/delete.*OpenAI|OpenAI.*delet/iu);
  });

  it('discloses hosted processing on the Happier Voice contribution', () => {
    expect(HAPPIER_HOSTED_VOICE_CONTRIBUTION).toMatchObject(HAPPIER_HOSTED_VOICE_IDENTITY);
    expect(HAPPIER_HOSTED_VOICE_CONTRIBUTION.declaration.id).toBe(HAPPIER_HOSTED_VOICE_IDENTITY.localId);
    const disclosure = HAPPIER_HOSTED_VOICE_CONTRIBUTION.declaration.settings?.privacyDisclosure;
    const fallback = typeof disclosure === 'string' ? disclosure : disclosure?.fallback ?? '';
    expect(fallback).toMatch(/voice bridge.*speech and model providers/iu);
    expect(fallback).toMatch(/outside Happier’s end-to-end encryption/iu);
  });

  it('declares one canonical prepare-phase credential slot for all OpenAI auth sources', () => {
    const contribution = PLUGIN_MANIFEST.contributes.voiceProviders[0];

    expect(contribution).not.toHaveProperty('accountMediation');
    expect(contribution).toMatchObject({
      id: 'realtime-openai',
      kind: 'conversation',
      capabilities: {
        turn: { cancelResponse: true, bargeIn: true },

      },
      credentials: {
        slot: {
          id: 'api_key',
          purpose: 'voice.client-auth',
        },
        requirement: { kind: 'when_setting_equals', settingId: 'billingMode', value: 'byo' },
        sources: [
          {
            kind: 'savedSecret',
            operationProjections: [{
              kind: 'recipientCredential',
              operation: 'client-auth',
              phase: 'prepare',
              format: 'bearer',
            }],
          },
          {
            kind: 'connectedAccount',
            service: { pluginId: 'happier.voice.openai', localId: 'openai' },
            operationProjections: [{
              kind: 'materializedHttpHeaders',
              operation: 'client-auth',
              phase: 'prepare',
              request: {
                kind: 'httpHeaders',
                origin: 'https://api.openai.com',
                headerNames: ['authorization'],
              },
              requiredHeaderNames: ['authorization'],
              allowedHeaderNames: ['authorization'],
            }],
          },
          {
            kind: 'connectedAccount',
            service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' },
            operationProjections: [{
              kind: 'materializedHttpHeaders',
              operation: 'client-auth',
              phase: 'prepare',
              request: {
                kind: 'httpHeaders',
                origin: 'https://api.openai.com',
                headerNames: ['authorization', 'chatgpt-account-id'],
              },
              requiredHeaderNames: ['authorization'],
              allowedHeaderNames: ['authorization', 'chatgpt-account-id'],
            }],
          },
        ],
      },
    });
  });
});
