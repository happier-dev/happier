/** One semantic-diagnostic admission for retained-package and current CLI QA output. */
export function summarizeTypeScriptDiagnostics(text) {
  const lines = String(text).replace(/\u001b\[[0-9;]*m/g, '').split(/\r?\n/)
    .filter((line) => /\berror TS\d+:/.test(line));
  if (!lines.length) return null;
  // TypeScript's 1000-range diagnostics are parser failures. A partial source
  // edit must abort both retained-output admission and current CLI publication.
  if (lines.some(line => /\berror TS1\d{3}:/.test(line))) return null;
  const files = [...new Set(lines.flatMap((line) => {
    const match = line.match(/^(.+?)\(\d+,\d+\):\s*error TS\d+:/);
    return match ? [match[1].replaceAll('\\', '/')] : [];
  }))].sort();
  return { diagnosticSummary: lines.join('\n'), errorCount: lines.length, files };
}
