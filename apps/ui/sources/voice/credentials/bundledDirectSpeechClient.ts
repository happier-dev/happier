import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import type { VoiceSpeechInputMimeType, VoiceProviderContribution, VoiceSpeechSettingsCorrespondence } from '@happier-dev/protocol/plugins/contributions/voice';
import type { SessionVoicePreferenceV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';

import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { randomUUID } from '@/platform/randomUUID';
import { openLocalUploadSourceReader, type LocalUploadSource } from '@/sync/runtime/files/localUploadSourceReader';
import type { getBundledDirectSpeech } from '@/voice/registry/internalContributions';
import { runtimeFetchManualResponse } from '@/utils/system/runtimeFetch';
import { runWithServerAccountScopeRequestGuard } from '@/sync/runtime/orchestration/serverScopedRpc/serverAccountScopeRequestGuard';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { captureAccountVoiceSpeechCredential, type BoundAccountVoiceSpeechSettings } from './accountVoiceOperationService';
import { VoiceCredentialClientError } from './selectedMachineClient';

const transport = createFetchPluginHttpRuntime(runtimeFetchManualResponse);

export function createBundledDirectSpeechClient(input: Readonly<{
  runtime: NonNullable<ReturnType<typeof getBundledDirectSpeech>>;
  providerId: string;
  contribution: PluginContributionIdentityV1;
  declaration: Extract<VoiceProviderContribution, { kind: 'speech' }>;
  admitted?: BoundAccountVoiceSpeechSettings;
}>) {
  const { runtime } = input;
  const lifetime = input.admitted?.lifetime ?? captureActiveServerAccountScopeLifetime();
  const serverId = lifetime?.scope.serverId ?? getAppliedActiveServerSnapshot().serverId;
  const isCurrent = () => lifetime?.isCurrent() === true;
  const credential = captureAccountVoiceSpeechCredential({ ...input, isCurrent });
  async function run<T>(
    settings: VoiceSpeechSettingsCorrespondence['settings'],
    callerSignal: AbortSignal | null | undefined,
    operation: (context: Readonly<{
      signal: AbortSignal;
      settings: VoiceSpeechSettingsCorrespondence['settings'];
      readApiKey(): Promise<string | null>;
      http: Pick<typeof transport, 'request'>;
    }>) => Promise<T>,
  ): Promise<T> {
    return await runWithServerAccountScopeRequestGuard({
      scope: { serverId },
      accountLifetime: input.admitted?.lifetime,
      isCurrent,
      signal: callerSignal ?? undefined,
      staleError: () => new VoiceCredentialClientError('cancelled'),
    }, async guard => {
      const result = await operation({
        settings,
        signal: guard.signal,
        readApiKey: async () => {
          try {
            return await credential.readApiKey(guard.signal);
          } catch (error) {
            guard.check();
            throw error;
          }
        },
        http: {
          async request(request, options) {
            credential.assertCurrent(guard.signal);
            try {
              return await transport.request(request, options);
            } catch (error) {
              guard.check();
              if (error instanceof Error && 'code' in error && error.code === 'outcome_unknown') {
                throw new VoiceCredentialClientError('speech_endpoint_unreachable');
              }
              throw new VoiceCredentialClientError('provider_response_invalid');
            }
          },
        },
      });
      guard.check();
      return result;
    });
  }

  return Object.freeze({
    async fetchCatalog(catalog: 'models' | 'voices', settings: VoiceSpeechSettingsCorrespondence['settings'], signal?: AbortSignal | null) {
      if (!('catalog' in runtime)) throw new VoiceCredentialClientError('provider_unavailable');
      return await run(settings, signal, context => runtime.catalog.list({ catalog }, context));
    },
    async transcribe(params: Readonly<{
      correspondence: VoiceSpeechSettingsCorrespondence;
      source: LocalUploadSource;
      mimeType: VoiceSpeechInputMimeType;
      signal?: AbortSignal | null;
    }>) {
      const request = params.correspondence.transcribe;
      if (!request || !('transcribe' in runtime)) throw new VoiceCredentialClientError('provider_unavailable');
      return await run(params.correspondence.settings, params.signal, async context => {
        const reader = await openLocalUploadSourceReader(params.source);
        try {
          const limit = input.declaration.limits?.transcribe?.maxInputBytes;
          if (!reader.sizeBytes || !limit || reader.sizeBytes > limit) {
            throw new VoiceCredentialClientError('transfer_failed');
          }
          const bytes = await reader.readBytes(0, reader.sizeBytes);
          const result = await runtime.transcribe({
            ...request, requestId: randomUUID(), bytes, mimeType: params.mimeType,
          }, context);
          return result.text;
        } finally {
          await reader.close();
        }
      });
    },
    async synthesize(params: Readonly<{
      correspondence: VoiceSpeechSettingsCorrespondence;
      input: string;
      appliedVoice?: SessionVoicePreferenceV1 | null;
      signal?: AbortSignal | null;
    }>) {
      const request = params.correspondence.synthesize;
      if (!request?.format) throw new VoiceCredentialClientError('provider_settings_invalid');
      if (!('synthesize' in runtime)) throw new VoiceCredentialClientError('provider_unavailable');
      const { format } = request;
      const result = await run(params.correspondence.settings, params.signal, context =>
        runtime.synthesize({ ...request, format, requestId: randomUUID(), input: params.input }, context));
      return { bytes: result.bytes, mimeType: result.mimeType, appliedVoice: params.appliedVoice };
    },
  });
}
