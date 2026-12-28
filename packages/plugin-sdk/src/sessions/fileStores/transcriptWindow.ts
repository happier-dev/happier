/** @moduleRealm daemon */
import { readJsonlFileBackwardPage, readJsonlFileForwardLines, type JsonlForwardLineV1, type JsonlParsedLineV1, type JsonlSourceDiagnosticV1 } from './boundedJsonlScanner.js';

type TranscriptWindow = Readonly<{
  filePath: string;
  maxItems: number;
  maxSerializedBytes: number;
  signal: AbortSignal;
  needsMore(): boolean;
}> & (Readonly<{
  direction: 'older';
  endOffsetBytes: number;
  onPage(lines: readonly JsonlParsedLineV1[]): void;
}> | Readonly<{
  direction: 'newer';
  startOffsetBytes: number;
  fileSize: number;
  requireCompleteDiagnostics?: boolean;
  onLine(line: JsonlForwardLineV1): void;
}>);

/** Read bounded native JSONL windows while the adapter still needs eligible rows. */
export async function scanJsonlTranscriptWindow(params: TranscriptWindow): Promise<Readonly<{
  reachedBoundary: boolean;
  /** End of the complete prefix at the first backward window boundary. */
  tailOffsetBytes?: number;
  diagnostics: readonly JsonlSourceDiagnosticV1[];
  truncated: boolean;
}>> {
  const { filePath, maxItems, maxSerializedBytes, signal, needsMore } = params;
  const diagnostics: JsonlSourceDiagnosticV1[] = [];
  const recordBudget = Math.max(maxItems * 2, 32);
  let byteBudget = Math.min(Math.max(64 * 1024, maxSerializedBytes), 512 * 1024);
  let offset = params.direction === 'older' ? params.endOffsetBytes : params.startOffsetBytes;
  let reachedBoundary = params.direction === 'older' ? offset <= 0 : offset >= params.fileSize;
  let truncated = false;
  let tailOffsetBytes: number | null = null;

  while (!reachedBoundary && needsMore()) {
    signal.throwIfAborted();
    if (params.direction === 'older') {
      const page = await readJsonlFileBackwardPage({
        filePath, endOffsetBytes: offset, maxBytes: byteBudget, maxItems: recordBudget,
        includeMalformedRecords: true, signal,
      });
      if (offset === params.endOffsetBytes) tailOffsetBytes = page.tailOffsetBytes;
      if (page.diagnostics?.length) diagnostics.push(...page.diagnostics);
      params.onPage(page.items);
      reachedBoundary = page.reachedStart;
      if (page.nextEndOffsetBytes >= offset) break;
      offset = page.nextEndOffsetBytes;
    } else {
      const remaining = params.fileSize - offset;
      const complete = params.requireCompleteDiagnostics;
      const page = await readJsonlFileForwardLines({
        filePath, offsetBytes: offset,
        maxBytes: Math.max(1, complete ? remaining : Math.min(remaining, byteBudget)),
        maxItems: complete ? Math.max(1, remaining) : recordBudget,
        maxOversizeLineBytes: Math.max(1, remaining), signal,
        onDiagnostic: diagnostic => { diagnostics.push(diagnostic); },
        onLine: params.onLine,
      });
      truncated ||= page.truncated;
      reachedBoundary = page.reachedEnd;
      if (page.nextOffsetBytes <= offset || page.nextOffsetBytes >= params.fileSize) break;
      offset = page.nextOffsetBytes;
    }
    byteBudget = Math.min(byteBudget * 2, 1024 * 1024);
  }
  return { reachedBoundary, diagnostics, truncated, ...(tailOffsetBytes === null ? {} : { tailOffsetBytes }) };
}
