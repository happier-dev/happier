import { registerSensitiveDiagnosticValues } from '@happier-dev/protocol/bugs/reports/redaction';
import type { SensitiveDiagnosticValuesLease } from '@happier-dev/protocol';

import { registerSessionTranscriptSecret } from '@/api/session/client/transport/transcriptSecretRedaction';

const INACTIVE_LEASE: SensitiveDiagnosticValuesLease = Object.freeze({ close: () => undefined });

/**
 * Register just the secret values admitted by the launch materializers for this
 * Session's lifetime. Transcript registration stays in the hosted Session's scope.
 */
export function beginSessionLaunchSecretRedaction(
    launchSecretValues: readonly string[],
): SensitiveDiagnosticValuesLease {
    const values = [...new Set(launchSecretValues)].filter((value) => value.length > 0);
    if (values.length === 0) return INACTIVE_LEASE;
    const diagnostic = registerSensitiveDiagnosticValues(values);
    const releaseTranscriptSecrets = values.map((value) => registerSessionTranscriptSecret(value));
    let closed = false;
    return Object.freeze({
        close: () => {
            if (closed) return;
            closed = true;
            for (const release of releaseTranscriptSecrets) release();
            diagnostic.close();
        },
    });
}
