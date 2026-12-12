import { Platform } from 'react-native';

import { t } from '@/text';
import { canDownloadWebFile, downloadWebFile } from '@/sync/runtime/files/downloadWebFile';
import { shareNativeDownload } from '@/sync/runtime/files/nativeCacheFileSink';

import type { VoiceHistoryExportArtifact } from './voiceHistoryConsumer';

const NATIVE_EXPORT_WRITE_BUFFER_BYTES = 64 * 1024;

export type VoiceHistoryExportTargetRuntime = Readonly<{
  platformOS: string;
  saveWeb(artifact: VoiceHistoryExportArtifact): Promise<void>;
  shareNative(artifact: VoiceHistoryExportArtifact): Promise<void>;
}>;

export async function saveVoiceHistoryExportArtifactWithRuntime(
  artifact: VoiceHistoryExportArtifact,
  runtime: VoiceHistoryExportTargetRuntime,
): Promise<void> {
  if (runtime.platformOS === 'web') {
    await runtime.saveWeb(artifact);
    return;
  }
  await runtime.shareNative(artifact);
}

export async function saveVoiceHistoryExportArtifactToWeb(
  artifact: VoiceHistoryExportArtifact,
): Promise<void> {
  if (!canDownloadWebFile()) {
    throw new Error('Voice History export is unavailable on this platform');
  }
  // Web's standard object-URL download boundary requires a concrete Blob-parts
  // sequence and one complete Blob, so unlike the native file sink it cannot
  // provide a bounded-memory guarantee. Keep that unavoidable materialization
  // here at the platform owner; do not hide a cap or concatenate a second
  // whole-document string in the History consumer.
  downloadWebFile(new Blob([...artifact.chunks()], {
    type: artifact.mimeType,
  }), artifact.fileName);
}

export async function shareVoiceHistoryExportArtifactNative(
  artifact: VoiceHistoryExportArtifact,
): Promise<void> {
  const result = await shareNativeDownload({
    name: artifact.fileName,
    mimeType: artifact.mimeType,
    dialogTitle: t('settingsVoice.history.exportTitle'),
  }, async (sink) => {
    // Keep the existing target as the streaming owner, but coalesce the
    // producer's small JSON fragments before crossing the native file boundary.
    // Oversized producer chunks split only between Unicode code points, so every
    // native write is actually bounded without changing document order.
    let bufferedChunks: string[] = [];
    let bufferedBytes = 0;
    const flush = async (): Promise<void> => {
      if (bufferedChunks.length === 0) return;
      await sink.writeBytes(new TextEncoder().encode(bufferedChunks.join('')));
      bufferedChunks = [];
      bufferedBytes = 0;
    };
    const utf8ByteLength = (codePoint: number): number => {
      if (codePoint <= 0x7f) return 1;
      if (codePoint <= 0x7ff) return 2;
      return codePoint <= 0xffff ? 3 : 4;
    };
    const appendChunk = async (chunk: string): Promise<void> => {
      let segmentStart = 0;
      let segmentBytes = 0;
      for (let index = 0; index < chunk.length;) {
        const codePoint = chunk.codePointAt(index);
        if (codePoint === undefined) break;
        const codePointWidth = codePoint > 0xffff ? 2 : 1;
        const codePointBytes = utf8ByteLength(codePoint);
        if (bufferedBytes + segmentBytes + codePointBytes > NATIVE_EXPORT_WRITE_BUFFER_BYTES) {
          if (segmentStart < index) {
            bufferedChunks.push(chunk.slice(segmentStart, index));
            bufferedBytes += segmentBytes;
          }
          await flush();
          segmentStart = index;
          segmentBytes = 0;
        }
        segmentBytes += codePointBytes;
        index += codePointWidth;
        if (bufferedBytes + segmentBytes >= NATIVE_EXPORT_WRITE_BUFFER_BYTES) {
          bufferedChunks.push(chunk.slice(segmentStart, index));
          bufferedBytes += segmentBytes;
          await flush();
          segmentStart = index;
          segmentBytes = 0;
        }
      }
      if (segmentStart < chunk.length) {
        bufferedChunks.push(chunk.slice(segmentStart));
        bufferedBytes += segmentBytes;
      }
    };
    for (const chunk of artifact.chunks()) {
      await appendChunk(chunk);
    }
    await flush();
  });
  if (result.status === 'cache_unavailable') throw new Error(result.error);
  if (result.status !== 'shared') throw new Error(t('files.fileSharingUnavailable'));
}

export async function saveVoiceHistoryExportArtifact(
  artifact: VoiceHistoryExportArtifact,
): Promise<void> {
  await saveVoiceHistoryExportArtifactWithRuntime(artifact, {
    platformOS: Platform.OS,
    saveWeb: saveVoiceHistoryExportArtifactToWeb,
    shareNative: shareVoiceHistoryExportArtifactNative,
  });
}
