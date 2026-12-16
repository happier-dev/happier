import { saveFileBytes } from '@/sync/runtime/files/saveFileBytes';

import type { TranscriptExportFormat } from './serializeTranscript';

/** One Session's transcript, or a selection from it, named and handed to the platform's save sheet one way. */
export async function saveSessionTranscriptFile(
  params: Readonly<{
    sessionId: string;
    selection: boolean;
    format: TranscriptExportFormat;
    text: string;
    isCurrent: () => boolean;
  }>,
): Promise<
  | Readonly<{ saved: true; fileName: string; byteCount: number }>
  | Readonly<{ saved: false }>
> {
  const json = params.format === 'json';
  const fileName = `happier-${params.sessionId.replace(/[^a-zA-Z0-9_-]/g, '_')}${params.selection ? '-selection' : ''}.${json ? 'json' : 'md'}`;
  const bytes = new TextEncoder().encode(params.text);
  const status = await saveFileBytes({
    bytes,
    fileName,
    mimeType: json ? 'application/json' : 'text/markdown',
    action: 'save',
    isCurrent: params.isCurrent,
  });
  return status === 'saved'
    ? { saved: true, fileName, byteCount: bytes.byteLength }
    : { saved: false };
}
