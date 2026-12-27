import { isRecord, PluginError, type PluginDiagnosticData } from '@happier-dev/plugin-sdk';

export const CURSOR_WORKSPACE_TRUST_REQUIRED = 'cursor_workspace_trust_required';

/**
 * Cursor 2026.12.15 refuses `session/new` and `session/load` in an untrusted folder with JSON-RPC
 * -32600 and `data.workspacePath`; its ACP server sends that pair for nothing else.
 */
export function projectCursorWorkspaceTrustEvidence(evidence:
  | Readonly<{ kind: 'request_error'; code: number | string | null; data: unknown }>
  | Readonly<{ kind: 'prompt_response' }>,
): PluginDiagnosticData | null {
  if (evidence.kind !== 'request_error' || evidence.code !== -32600) return null;
  if (!isRecord(evidence.data) || typeof evidence.data.workspacePath !== 'string') return null;
  return { code: CURSOR_WORKSPACE_TRUST_REQUIRED, severity: 'error' };
}

export function isCursorWorkspaceTrustRefusal(error: unknown): boolean {
  return error instanceof Error && 'diagnostic' in error && isRecord(error.diagnostic)
    && error.diagnostic.code === CURSOR_WORKSPACE_TRUST_REQUIRED;
}

/** The host-owned startup refusal a person can act on; Happier never trusts the folder for them. */
export function cursorWorkspaceTrustRequiredError(): PluginError {
  const code = CURSOR_WORKSPACE_TRUST_REQUIRED;
  return new PluginError({ code, retryable: false,
    message: 'Cursor needs this folder to be trusted before it starts. Run cursor-agent in the folder and trust it, then start the session again.',
    details: { failureCause: { code, phase: 'client_start', failureReason: 'unclassified_provider_error', retryable: false } },
  });
}
