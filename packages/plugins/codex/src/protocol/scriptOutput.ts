type CodexScriptStatus =
  | Readonly<{ kind: 'completed' | 'failed' | 'terminated'; line: string }>
  | Readonly<{ kind: 'running'; line: string; cellId: string }>;

export function asCodexScriptTextPart(value: unknown): Readonly<Record<string, unknown>> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const part = value as Record<string, unknown>;
  return part.type === 'input_text' ? part : null;
}

export function readCodexScriptStatus(output: unknown): CodexScriptStatus | undefined {
  // Codex can send a string or put the status in the first content part.
  const text = Array.isArray(output) ? asCodexScriptTextPart(output[0])?.text : output;
  if (typeof text !== 'string') return undefined;
  const line = text.split('\n', 1)[0];
  if (line === 'Script completed') return { kind: 'completed', line };
  if (line.startsWith('Script failed')) return { kind: 'failed', line };
  if (line === 'Script terminated') return { kind: 'terminated', line };
  const cellId = /^Script running with cell ID (\S+)$/.exec(line)?.[1];
  return cellId ? { kind: 'running', line, cellId } : undefined;
}

function readContentChunk(value: unknown): readonly unknown[] | null {
  if (!Array.isArray(value)) return null;
  const status = readCodexScriptStatus(value);
  if (!status) return null;
  return value.map((part: unknown, index) => {
    const content = asCodexScriptTextPart(part);
    if (!content || typeof content.text !== 'string' || Object.keys(content).length !== 2) return part;
    // The host's timing and output label consume the inline preview before the returned text.
    const isTimingHeader = index === 0 && value.length > 1
      && /^\nWall time \d+(?:\.\d+)? seconds?\nOutput:\s*$/.test(content.text.slice(status.line.length));
    return { type: 'text', text: isTimingHeader ? status.line : content.text };
  });
}

/** Read native content from a Script return or the ordered chunks of a yielded cell. */
export function readCodexScriptOutputParts(output: unknown): readonly unknown[] | null {
  const content = readContentChunk(output);
  if (content || !Array.isArray(output)) return content;
  let hasContentChunks = false;
  const parts = output.flatMap((chunk: unknown) => {
    const decoded = readContentChunk(chunk);
    if (!decoded) return [chunk];
    hasContentChunks = true;
    return decoded;
  });
  return hasContentChunks ? parts : null;
}
