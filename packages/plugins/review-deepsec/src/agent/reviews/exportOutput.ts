import type { ReviewCommentAnchorV1 } from '@happier-dev/plugin-sdk/reviews';

export type DeepSecExportFinding = Readonly<{
  anchor: Extract<ReviewCommentAnchorV1, { kind: 'file' | 'line' }>;
  severity: string;
  ruleId?: string;
  body: string;
  confidence: 'high' | 'low';
  tags: readonly string[];
}>;

export function normalizeSafeOutputPath(filePath: string): string | null {
  const slashNormalized = filePath.trim().replace(/\\/g, '/');
  if (
    !slashNormalized
    || /[\0\r\n]/.test(slashNormalized)
    || slashNormalized.startsWith('/')
    || slashNormalized.startsWith('~')
    || /^[A-Za-z]:/.test(slashNormalized)
  ) {
    return null;
  }
  const segments = slashNormalized.split('/').filter((segment) => segment && segment !== '.');
  if (segments.length === 0 || segments.includes('..')) return null;
  return segments.join('/');
}

export function markdownCode(value: string): string {
  const ticks = value.match(/`+/g) ?? [];
  const fence = '`'.repeat(ticks.reduce((length, span) => Math.max(length, span.length + 1), 1));
  return ticks.length ? `${fence} ${value} ${fence}` : `${fence}${value}${fence}`;
}

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** DeepSec 2.3.12 export --format json --out: a JSON array, without console progress. */
export function parseDeepSecExport(json: string): readonly DeepSecExportFinding[] {
  const findings: unknown = JSON.parse(json);
  if (!Array.isArray(findings)) throw new Error('DeepSec export did not contain a findings array.');
  return findings.map(parseDeepSecExportFinding);
}

export function parseDeepSecExportFinding(value: unknown): DeepSecExportFinding {
  const finding = record(value);
  const metadata = record(finding?.metadata);
  const filePath = typeof metadata?.filePath === 'string' ? normalizeSafeOutputPath(metadata.filePath) : null;
  const title = typeof finding?.title === 'string' ? finding.title.trim() : '';
  const description = typeof finding?.description === 'string' ? finding.description.trim() : '';
  const severity = typeof finding?.severity === 'string' ? finding.severity.trim() : '';
  const lines: unknown = metadata?.lineNumbers;
  if (!filePath || !title || !description || !severity || !Array.isArray(lines)) {
    throw new Error('DeepSec export contained an invalid finding.');
  }
  // DeepSec accepts any number from the model, such as 0 for a finding about a whole file.
  const validLines = lines.filter((line): line is number => Number.isSafeInteger(line) && line >= 1);
  const [firstLine, ...otherLines] = [...new Set(validLines)].sort((a, b) => a - b);
  const references = otherLines.map(line => markdownCode(`${filePath}:${line}`)).join(', ');
  const prefix = `[${severity}] `;
  return {
    anchor: firstLine === undefined ? { kind: 'file', filePath }
      : { kind: 'line', filePath, line: firstLine },
    severity,
    ...(typeof metadata?.vulnSlug === 'string' && metadata.vulnSlug.trim() ? { ruleId: metadata.vulnSlug.trim() } : {}),
    body: `${title.startsWith(prefix) ? title.slice(prefix.length) : title}\n\n${description}${references ? `\n\n${references}` : ''}`,
    confidence: firstLine === undefined ? 'low' : 'high',
    tags: firstLine === undefined ? ['deepsec.low_confidence_anchor'] : [],
  };
}
