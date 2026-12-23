import { PluginError } from '@happier-dev/plugin-sdk';
import type { TriageSourceFailureV1 } from '@happier-dev/triage-protocol/v1';

export function disconnectedSource() {
  return {
    kind: 'unavailable',
    code: 'sourceUnavailable',
    remedy: 'Connect the repository in PRs & Issues, then try the pull request again.',
  } as const;
}

export function disconnectedSourceError(): PluginError {
  const refused = disconnectedSource();
  return new PluginError({
    code: refused.code, message: refused.remedy, effectAttempted: false, details: refused,
  });
}

export function sourceResourceReadError(failure: TriageSourceFailureV1): PluginError {
  const remedy = failure.class === 'authentication'
    ? 'Reconnect the source account in PRs & Issues, then try the pull request again.' : undefined;
  return new PluginError({
    code: failure.code, effectAttempted: false, details: failure,
    message: [remedy, failure.detail].filter(Boolean).join(' ')
      || 'The pull request could not be read from its connected source.',
  });
}
