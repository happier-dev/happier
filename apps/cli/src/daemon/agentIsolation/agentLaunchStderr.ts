import { Writable } from 'node:stream';
import { readCredentialRedactionValues } from '@happier-dev/cli-common/plugins/http';
import { redactBugReportSensitiveText, trimBugReportTextToMaxBytes } from '@happier-dev/protocol/bugs/reports/redaction';
import { isBaseCredentialDiagnosticKey } from '@happier-dev/protocol/diagnostics/sensitive-keys';
import { createProviderRedactionLease } from '@/providers/spawn/redaction';
import type { AgentLaunchPayload } from './agentLaunchFrame';
import { AGENT_LAUNCH_DIAGNOSTIC_PREVIEW_MAX_LENGTH } from './agentLaunchDiagnostics';

export function createAgentLaunchStderr(payload: AgentLaunchPayload) {
  // The frame is the selected material owner; never put it or an OS exception
  // (which can contain argv) in a diagnostic. Protect exact values even when
  // the child splits a Provider key across writes or emits it without a label.
  const lease = createProviderRedactionLease({
    values: [
      ...Object.entries(payload.environment)
        .filter(([key]) => isBaseCredentialDiagnosticKey(key))
        .map(([, value]) => value),
      ...payload.selectedMaterials.flatMap(file => {
        const text = Buffer.from(file.contentBase64, 'base64').toString('utf8');
        const values = [text];
        // Credential files may be JSON while the native error prints only a
        // value. Extract strings for redaction, without imposing a file format.
        try {
          JSON.parse(text, (_key, value: unknown) => {
            if (typeof value === 'string' && value.length) values.push(value);
            return value;
          });
        } catch { /* Non-JSON material remains protected as exact text. */ }
        return values;
      }),
    ].flatMap(rawCredential => readCredentialRedactionValues({ rawCredential })),
  });
  const sanitizer = lease.createStreamingSanitizer();
  let tail = '';
  const retain = (value: string) => {
    const combined = tail + value;
    // Keep labels across writes while they fit. Before truncation can remove
    // a label, redact its value as well as the already-sanitized frame secrets.
    tail = Buffer.byteLength(combined) <= AGENT_LAUNCH_DIAGNOSTIC_PREVIEW_MAX_LENGTH
      ? combined
      : trimBugReportTextToMaxBytes(redactBugReportSensitiveText(combined), AGENT_LAUNCH_DIAGNOSTIC_PREVIEW_MAX_LENGTH);
  };
  const stream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      retain(sanitizer.push(chunk));
      callback();
    },
    final(callback) { retain(sanitizer.flush()); callback(); },
  });
  return { stream, readTail: () => redactBugReportSensitiveText(tail), close: lease.close };
}
