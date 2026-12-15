import { existsSync, readdirSync, openSync, readSync, closeSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readNonBlankOpaqueIdentifier } from '@/utils/opaqueIdentifiers';

function readFirstLineUtf8(filePath: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, 'r');
    const buf = Buffer.alloc(4096);
    const bytes = readSync(fd, buf, 0, buf.length, 0);
    if (bytes <= 0) return null;
    const text = buf.toString('utf8', 0, bytes);
    const idx = text.indexOf('\n');
    const firstLine = (idx >= 0 ? text.slice(0, idx) : text).trim();
    return firstLine.length > 0 ? firstLine : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function coerceStringContentFromJsonlRecord(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const message = (value as any).message;
  const content = message?.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  const parts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if ((item as any).type !== 'text') continue;
    const text = (item as any).text;
    if (typeof text === 'string' && text.trim().length > 0) parts.push(text);
  }
  const joined = parts.join('\n').trim();
  return joined.length > 0 ? joined : null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function resolveClaudeSubagentJsonlPath(params: Readonly<{
  projectDir: string;
  claudeSessionId: string;
  agentId: string;
  sidechainId?: string | undefined;
  metadataIndex?: ClaudeSubagentMetadataIndex;
}>): string | null {
  const sanitizedSessionId = String(params.claudeSessionId ?? '').trim();
  if (!sanitizedSessionId) return null;
  const sanitizedAgentId = String(params.agentId ?? '').trim();

  const subagentsDir = join(params.projectDir, sanitizedSessionId, 'subagents');
  const sidechainId = readNonBlankOpaqueIdentifier(params.sidechainId) ?? '';
  if (sidechainId) {
    const fromMeta = (params.metadataIndex ?? new ClaudeSubagentMetadataIndex()).resolve(subagentsDir, sidechainId);
    if (fromMeta) return fromMeta;
  }

  if (!sanitizedAgentId) return null;

  const direct = join(subagentsDir, `agent-${sanitizedAgentId}.jsonl`);
  if (existsSync(direct)) return direct;

  // Agent Teams uses display-like agent ids (e.g. "Alpha@team") but writes JSONL files
  // with an internal hashed agent id. Fall back to scanning subagent file headers.
  const atIndex = sanitizedAgentId.indexOf('@');
  if (atIndex <= 0) return null;
  const nameGuess = sanitizedAgentId.slice(0, atIndex).trim();
  if (!nameGuess) return null;

  let entries: string[] = [];
  try {
    entries = readdirSync(subagentsDir);
  } catch {
    return null;
  }

  const youAreRe = new RegExp(`\\bYou\\s+are\\s+${escapeRegExp(nameGuess)}\\b`, 'i');
  const summaryRe = new RegExp(`summary\\s*=\\s*\"\\s*${escapeRegExp(nameGuess)}`, 'i');
  // Newer Claude Agent Teams subagent JSONL headers may start with a teammate-message like:
  //   <teammate-message teammate_id="team-lead" summary="Spawn Alpha agent">
  // Match any summary attribute value that contains the agent name as a word boundary.
  const summaryContainsNameRe = new RegExp(
    `summary\\s*=\\s*["'][^"']*\\b${escapeRegExp(nameGuess)}\\b[^"']*["']`,
    'i',
  );

  for (const fileName of entries) {
    if (!fileName.startsWith('agent-') || !fileName.endsWith('.jsonl')) continue;
    const candidate = join(subagentsDir, fileName);
    const firstLine = readFirstLineUtf8(candidate);
    if (!firstLine) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(firstLine);
    } catch {
      continue;
    }
    const content = coerceStringContentFromJsonlRecord(parsed);
    if (!content) continue;
    if (youAreRe.test(content) || summaryRe.test(content) || summaryContainsNameRe.test(content)) return candidate;
  }

  return null;
}

type MetadataEntry = Readonly<{ version: string; toolUseId: string | null }>;

function readMetadataToolUseId(contents: string): string | null {
  try {
    const parsed: unknown = JSON.parse(contents);
    return parsed && typeof parsed === 'object' && 'toolUseId' in parsed
      ? readNonBlankOpaqueIdentifier(parsed.toolUseId)
      : null;
  } catch {
    // A provider write may be incomplete. The next changed version gets parsed again.
    return null;
  }
}

/** One collector owns the last observed file versions. Lookups share a scan only within a synchronous batch. */
export class ClaudeSubagentMetadataIndex {
  private files = new Map<string, MetadataEntry>();
  private current: { directory: string; paths: Map<string, string> } | undefined;

  beginBatch(): void {
    this.current = undefined;
  }

  resolve(directory: string, sidechainId: string): string | null {
    if (this.current?.directory !== directory) {
      this.current = { directory, paths: this.scan(directory) };
    }
    const path = this.current.paths.get(sidechainId);
    return path && existsSync(path) ? path : null;
  }

  private scan(directory: string): Map<string, string> {
    const paths = new Map<string, string>();
    const previous = this.files;
    this.files = new Map();
    let entries: string[];
    try {
      entries = readdirSync(directory);
    } catch {
      return paths;
    }
    for (const name of entries) {
      if (!name.startsWith('agent-') || !name.endsWith('.meta.json')) continue;
      const path = join(directory, name);
      try {
        const stat = statSync(path, { bigint: true });
        const version = `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
        const prior = previous.get(path);
        const entry = prior?.version === version
          ? prior
          : { version, toolUseId: readMetadataToolUseId(readFileSync(path, 'utf8')) };
        this.files.set(path, entry);
        // Keep the first match in directory order, even while its transcript is missing.
        if (entry.toolUseId && !paths.has(entry.toolUseId)) {
          paths.set(entry.toolUseId, path.replace(/\.meta\.json$/, '.jsonl'));
        }
      } catch {
        // A missing/unreadable file has no reusable result. Retry on the next batch.
      }
    }
    return paths;
  }
}
