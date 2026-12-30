import { projectPluginFailureText } from '../diagnostics.js';

/** Keep the native summary and leave SQL literals, source excerpts and credentials out of the result. */
export function databaseStatementDiagnostic(message: string, privateValues: readonly string[]): string | undefined {
    let summary = message.split(/\r?\n/u, 1)[0]?.trim();
    if (!summary) return undefined;
    for (const value of privateValues) {
        if (value) summary = summary.replaceAll(value, '[REDACTED]');
    }
    summary = summary.replace(/'(?:''|[^'])*'/gu, "'[REDACTED]'");
    return projectPluginFailureText(new Error(summary));
}
