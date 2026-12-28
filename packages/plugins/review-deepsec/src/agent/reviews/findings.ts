import { createHash } from 'node:crypto';
import type { FileSystemService } from '@happier-dev/plugin-sdk/fs';
import type { ReviewFinding } from '@happier-dev/plugin-sdk/reviews';

import type { DeepSecExportFinding } from './exportOutput.js';

/** Read each named file via the host, matching the native scan before using its line anchors. */
export async function withDeepSecFindingKeys(findings: readonly ReviewFinding[], hashes: ReadonlyMap<string, string>,
  fs: Pick<FileSystemService, 'readFile'>, signal: AbortSignal): Promise<readonly ReviewFinding[]> {
  const findingsByPath = new Map<string, ReviewFinding[]>();
  for (const finding of findings) {
    const path = finding.filePath;
    if (!path || !finding.ruleId || finding.ruleId === 'other' || finding.startLine === undefined || !hashes.get(path)) continue;
    const sameFile = findingsByPath.get(path);
    if (sameFile) sameFile.push(finding);
    else findingsByPath.set(path, [finding]);
  }
  const keys = new Map<string, string>();
  for (const [filePath, entries] of findingsByPath) {
    let source: string;
    try {
      const bytes = await fs.readFile({ root: 'workspace', relativePath: filePath }, { signal });
      source = new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes).replaceAll('\r\n', '\n');
    } catch {
      // An unavailable or unreadable source has no proven anchor.
      signal.throwIfAborted();
      continue;
    }
    if (createHash('sha256').update(source).digest('hex') !== hashes.get(filePath)) continue;
    const lines = source.split('\n').map(line => line.trim());
    const occurrenceCounts = new Map<string, number>();
    for (const entry of entries) {
      const text = lines[(entry.startLine ?? 0) - 1];
      if (text) occurrenceCounts.set(text, 0);
    }
    for (const line of lines) {
      const count = occurrenceCounts.get(line);
      if (count !== undefined) occurrenceCounts.set(line, count + 1);
    }
    const duplicates = new Set<string>();
    const byKey = new Map<string, string>();
    for (const entry of entries) {
      const text = lines[(entry.startLine ?? 0) - 1];
      if (!text || occurrenceCounts.get(text) !== 1) continue;
      const digest = createHash('sha256').update(JSON.stringify([entry.ruleId, filePath, text])).digest('hex');
      const key = `deepsec:${digest}`;
      if (byKey.has(key)) duplicates.add(key);
      else byKey.set(key, entry.id);
    }
    for (const [key, id] of byKey) {
      if (!duplicates.has(key)) keys.set(id, key);
    }
  }
  return findings.map(finding => {
    const toolFindingKey = keys.get(finding.id);
    return toolFindingKey ? { ...finding, toolFindingKey } : finding;
  });
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() || 'DeepSec finding';
}

function mapSeverity(normalized: string): ReviewFinding['severity'] {
  if (normalized === 'critical' || normalized === 'blocker') return 'blocker';
  if (normalized === 'high' || normalized === 'high_bug' || normalized === 'error') return 'high';
  if (normalized === 'medium' || normalized === 'moderate' || normalized === 'warning') return 'medium';
  if (normalized === 'low') return 'low';
  if (normalized === 'nit' || normalized === 'info' || normalized === 'informational') return 'nit';
  return 'medium';
}

function taxonomyFamily(ruleId: string | undefined): string | undefined {
  const normalized = String(ruleId ?? '').trim().toUpperCase();
  if (normalized.startsWith('CWE-')) return 'cwe';
  if (normalized.startsWith('CVE-')) return 'cve';
  return undefined;
}

export function normalizeDeepSecFindings(entries: readonly DeepSecExportFinding[]): readonly ReviewFinding[] {
  return entries.map((entry, index): ReviewFinding => {
    const { filePath } = entry.anchor;
    const line = entry.anchor.kind === 'line' ? entry.anchor.line : undefined;
    const ruleId = entry.ruleId?.trim() || undefined;
    const severity = (entry.severity ?? '').trim().toLowerCase();
    const category = severity === 'high_bug' || severity === 'bug' ? 'correctness' : 'security';
    const taxonomy = category === 'security' ? ruleId : undefined;
    return {
      id: `deepsec-${index + 1}`,
      title: firstLine(entry.body),
      severity: mapSeverity(severity),
      category,
      filePath,
      ...(line !== undefined ? { startLine: line, endLine: line } : {}),
      summary: entry.body,
      ...(ruleId ? { ruleId } : {}),
      ...(taxonomy ? { taxonomy: { family: taxonomyFamily(ruleId) ?? 'security', id: taxonomy } } : {}),
    };
  });
}
