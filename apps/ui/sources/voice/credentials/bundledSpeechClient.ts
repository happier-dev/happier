import { DAEMON_VOICE_SPEECH_INPUT_MAX_BYTES, DaemonVoiceSpeechDownloadAbortResponseSchema, DaemonVoiceSpeechDownloadChunkResponseSchema, DaemonVoiceSpeechDownloadFinalizeResponseSchema, DaemonVoiceSpeechSettingsActionResponseSchema, DaemonVoiceSpeechSynthesizeResponseSchema, DaemonVoiceSpeechTranscribeResponseSchema, DaemonVoiceSpeechTranscribeUploadAbortResponseSchema, DaemonVoiceSpeechTranscribeUploadChunkResponseSchema, DaemonVoiceSpeechTranscribeUploadFinalizeResponseSchema, DaemonVoiceSpeechTranscribeUploadInitResponseSchema } from '@happier-dev/protocol/daemon/voiceSpeech';
import { VoiceProviderCatalogResponseSchema } from '@happier-dev/protocol/voice/providerOperations';
import { resolveVoiceSpeechSettingsCorrespondence, type VoiceSpeechSettingsCorrespondence } from '@happier-dev/protocol/plugins/contributions/voice';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import type { PluginSettingsActionResult } from '@happier-dev/plugin-sdk/settings';
import type { SessionVoicePreferenceV1 } from '@happier-dev/protocol/sessions/instructions/sessionVoicePreferenceV1';
import type { LocalUploadSource } from '@/sync/runtime/files/localUploadSourceReader';
import { openLocalUploadSourceReader } from '@/sync/runtime/files/localUploadSourceReader';
import { downloadInChunks, uploadBulkPayloadFromFile } from '@/sync/domains/transfers/runtime/transferRuntime/carriers/chunkTransferClient';
import { randomUUID } from '@/platform/randomUUID';
import { storage } from '@/sync/domains/state/storage';
import { getBundledDirectSpeech } from '@/voice/registry/internalContributions';
import { createBundledDirectSpeechClient } from './bundledDirectSpeechClient';
import type { VoiceProviderRegistryEntry } from '@/voice/registry/providerRegistry';

import {
  createSelectedVoiceMachineClient,
  parseCredentialResponse,
  type SelectedVoiceMachineClientDeps,
  type BoundVoiceMachineOperation,
  VoiceCredentialClientError,
} from './selectedMachineClient';

function getSpeechTarget(entry: VoiceProviderRegistryEntry) {
  if (entry.kind !== 'voice.speech-engine.v1') {
    throw new VoiceCredentialClientError('provider_unavailable');
  }
  if (entry.declaration?.kind !== 'speech') {
    throw new VoiceCredentialClientError('provider_unavailable');
  }
  return Object.freeze({
    declaration: entry.declaration,
    ref: Object.freeze({
      pluginId: entry.pluginId,
      localId: entry.declaration.id,
    }),
  });
}

type AdmittedSpeechPlacement = import('./accountVoiceOperationService').BoundAccountVoiceSpeechSettings
  & Readonly<{ machine: BoundVoiceMachineOperation | null }>;

type SpeechPlacement =
  | { kind: 'machine'; operation: BoundVoiceMachineOperation }
  | { kind: 'app'; config: VoiceSpeechSettingsCorrespondence['settings']; operation: ReturnType<typeof createBundledDirectSpeechClient> };

export class BundledSpeechDaemonClient {
  private readonly machine;

  constructor(deps?: Partial<SelectedVoiceMachineClientDeps>) {
    this.machine = createSelectedVoiceMachineClient(deps);
  }

  bindOperation(entry: VoiceProviderRegistryEntry, originMachineId?: string | null, admitted?: AdmittedSpeechPlacement): SpeechPlacement {
    const target = getSpeechTarget(entry);
    const machine = admitted ? admitted.machine : this.machine.tryBindOperation(originMachineId);
    if (machine) return { kind: 'machine', operation: machine };
    const runtime = getBundledDirectSpeech(entry);
    if (!runtime) throw new VoiceCredentialClientError('machine_unavailable');
    const settings = entry.providerSettings;
    const envelope = (admitted?.settings ?? storage.getState().settings).voiceSettingsV1.providers[entry.providerId];
    try {
      const { settings: config } = resolveVoiceSpeechSettingsCorrespondence({
        contribution: target.declaration,
        settings: settings?.parseStoredConfig(envelope?.config ?? settings.defaultConfig),
      });
      return { kind: 'app', config, operation: createBundledDirectSpeechClient({
        runtime, providerId: entry.providerId, contribution: target.ref, declaration: target.declaration, admitted,
      }) };
    } catch {
      throw new VoiceCredentialClientError('provider_settings_invalid');
    }
  }

  async fetchCatalog(entry: VoiceProviderRegistryEntry, catalog: 'models' | 'voices', signal?: AbortSignal | null,
    originMachineId?: string | null, placement?: SpeechPlacement, accountSettingsVersionHint?: number) {
    const target = getSpeechTarget(entry);
    const selected = placement ?? this.bindOperation(entry, originMachineId);
    if (selected.kind === 'app') {
      return selected.operation.fetchCatalog(catalog, selected.config, signal);
    }
    const response = parseCredentialResponse(VoiceProviderCatalogResponseSchema, await selected.operation.invoke(
      RPC_METHODS.DAEMON_VOICE_SPEECH_CATALOG,
      { target: target.ref, catalog, ...(accountSettingsVersionHint === undefined ? {} : { accountSettingsVersionHint }) },
      signal,
    ));
    if (!response.ok) throw new VoiceCredentialClientError('invalid_response');
    return response.items;
  }

  async executeSettingsAction(params: Readonly<{
    entry: VoiceProviderRegistryEntry;
    actionId: string;
    expectedSettingsVersion: number;
    signal?: AbortSignal | null;
  }>): Promise<PluginSettingsActionResult> {
    const target = getSpeechTarget(params.entry);
    const response = parseCredentialResponse(DaemonVoiceSpeechSettingsActionResponseSchema, await this.machine.invoke(
      RPC_METHODS.DAEMON_VOICE_SPEECH_SETTINGS_ACTION_EXECUTE,
      {
        target: target.ref,
        actionId: params.actionId,
        expectedSettingsVersion: params.expectedSettingsVersion,
      },
      params.signal,
    ));
    if (!response.ok) throw new VoiceCredentialClientError('invalid_response');
    return Object.freeze({ patch: response.patch });
  }

  async transcribe(params: Readonly<{
    entry: VoiceProviderRegistryEntry;
    source: LocalUploadSource;
    mimeType: 'audio/wav' | 'audio/mpeg' | 'audio/mp4' | 'audio/webm' | 'audio/ogg';
    fileName: string;
    capturePurpose?: 'conversation' | 'dictation';
    correspondence?: VoiceSpeechSettingsCorrespondence;
    /** Target captured when the originating attempt started, if it had one. */
    originMachineId?: string | null;
    signal?: AbortSignal | null;
  }>, placement?: SpeechPlacement): Promise<string> {
    const target = getSpeechTarget(params.entry);
    // Upload init, chunk, finalize, abort and transcribe all name one daemon's
    // `uploadId`; the target is resolved once so no phase can land elsewhere.
    const selected = placement ?? this.bindOperation(params.entry, params.originMachineId);
    if (selected.kind === 'app') {
      if (!params.correspondence) throw new VoiceCredentialClientError('provider_settings_invalid');
      return selected.operation.transcribe({ ...params, correspondence: params.correspondence });
    }
    const machine = selected.operation;
    const reader = await openLocalUploadSourceReader(params.source);
    try {
      if (!reader.sizeBytes || reader.sizeBytes > DAEMON_VOICE_SPEECH_INPUT_MAX_BYTES) {
        throw new VoiceCredentialClientError('transfer_failed');
      }
      const uploaded = await uploadBulkPayloadFromFile({
        fileReader: { ...reader, sizeBytes: reader.sizeBytes },
        closeFileReader: false,
        init: async () => parseCredentialResponse(DaemonVoiceSpeechTranscribeUploadInitResponseSchema, await machine.invoke(
          RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_INIT,
          {
            target: target.ref,
            sizeBytes: reader.sizeBytes,
            mimeType: params.mimeType,
            fileName: params.fileName,
          },
          params.signal,
        )),
        sendChunk: async (payload) => parseCredentialResponse(DaemonVoiceSpeechTranscribeUploadChunkResponseSchema, await machine.invoke(
          RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_CHUNK, payload, params.signal,
        )),
        finalize: async (payload) => parseCredentialResponse(DaemonVoiceSpeechTranscribeUploadFinalizeResponseSchema, await machine.invoke(
          RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_FINALIZE, payload, params.signal,
        )),
        abort: async (payload) => parseCredentialResponse(DaemonVoiceSpeechTranscribeUploadAbortResponseSchema, await machine.invoke(
          RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE_UPLOAD_ABORT, payload,
        )),
        signal: params.signal ?? null,
      });
      if (!uploaded.success) throw new VoiceCredentialClientError('transfer_failed');
      const response = parseCredentialResponse(DaemonVoiceSpeechTranscribeResponseSchema, await machine.invoke(
        RPC_METHODS.DAEMON_VOICE_SPEECH_TRANSCRIBE,
        {
          target: target.ref,
          requestId: randomUUID(),
          mimeType: params.mimeType,
          uploadId: uploaded.uploadId,
          ...(params.capturePurpose ? { capturePurpose: params.capturePurpose } : {}),
        },
        params.signal,
      ));
      if (!response.ok) throw new VoiceCredentialClientError('invalid_response');
      return response.text;
    } finally {
      await reader.close();
    }
  }

  async synthesize(params: Readonly<{
    entry: VoiceProviderRegistryEntry;
    input: string;
    voicePreference?: SessionVoicePreferenceV1;
    appliedVoice?: SessionVoicePreferenceV1 | null;
    correspondence?: VoiceSpeechSettingsCorrespondence;
    /** Target captured when the originating attempt started, if it had one. */
    originMachineId?: string | null;
    signal?: AbortSignal | null;
  }>, placement?: SpeechPlacement): Promise<Readonly<{ bytes: Uint8Array; mimeType: 'audio/mpeg' | 'audio/wav'; appliedVoice?: SessionVoicePreferenceV1 | null }>> {
    const target = getSpeechTarget(params.entry);
    // Synthesis publishes a `downloadId` that only the synthesizing daemon can
    // serve, so chunk, finalize and abort stay bound to that same machine.
    const selected = placement ?? this.bindOperation(params.entry, params.originMachineId);
    if (selected.kind === 'app') {
      if (!params.correspondence) throw new VoiceCredentialClientError('provider_settings_invalid');
      return selected.operation.synthesize({ ...params, correspondence: params.correspondence });
    }
    const machine = selected.operation;
    const { signal, entry: _entry, originMachineId: _originMachineId, input } = params;
    const started = parseCredentialResponse(DaemonVoiceSpeechSynthesizeResponseSchema, await machine.invoke(
      RPC_METHODS.DAEMON_VOICE_SPEECH_SYNTHESIZE,
      {
        target: target.ref,
        input,
        ...(params.voicePreference ? { voicePreference: params.voicePreference } : {}),
        requestId: randomUUID(),
      },
      signal,
    ));
    if (!started.ok) throw new VoiceCredentialClientError('invalid_response');
    const chunks: Uint8Array[] = [];
    const result = await downloadInChunks({
      init: async () => ({ success: true as const, ...started }),
      readChunk: async (payload) => parseCredentialResponse(DaemonVoiceSpeechDownloadChunkResponseSchema, await machine.invoke(
        RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_CHUNK, payload, signal,
      )),
      finalize: async (payload) => parseCredentialResponse(DaemonVoiceSpeechDownloadFinalizeResponseSchema, await machine.invoke(
        RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_FINALIZE, payload, signal,
      )),
      abort: async (payload) => parseCredentialResponse(DaemonVoiceSpeechDownloadAbortResponseSchema, await machine.invoke(
        RPC_METHODS.DAEMON_VOICE_SPEECH_DOWNLOAD_ABORT, payload,
      )),
      writeBytes: async (bytes) => { chunks.push(bytes); },
      signal: signal ?? null,
    });
    if (!result.ok) throw new VoiceCredentialClientError('transfer_failed');
    const size = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
    return { bytes, mimeType: started.mimeType,
      ...(started.appliedVoice !== undefined ? { appliedVoice: started.appliedVoice } : {}) };
  }
}

export const bundledSpeechDaemonClient = new BundledSpeechDaemonClient();
