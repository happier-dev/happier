import { projectPluginFailureMessage } from '@happier-dev/protocol/plugins/failureProjection';
import { ACP_AUTH_REQUIRED } from '@/agent/acp/connection/acpRequestErrorCodes';
import { redactTranscriptSecrets } from '@/api/session/client/transport/transcriptSecretRedaction';
import { SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

/** Keep the original public line boundary before redaction can trim native context. */
export function projectNativeStartupFailureMessage(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const firstLine = value.split(/[\r\n\u2028\u2029]/u, 1)[0]?.trim();
  if (!firstLine) return undefined;
  // A crashed program prints where it stopped first and its error further down.
  const errorLine = /^(?:(?:node:|file:|[a-z]:\\|\/).*:\d+|Traceback \(most recent call last\):)$/iu.test(firstLine)
    ? value.split(/[\r\n\u2028\u2029]/u).findLast(line => /^[\w.]*(?:Error|Exception)(?: \[[^\]]+\])?:/u.test(line)) : undefined;
  const safe = projectPluginFailureMessage(errorLine ?? firstLine).trim();
  return safe || undefined;
}

/** An Agent's sentence for a person: without JSON-RPC's fixed opening and the identity the ACP connection adds for logs. */
export function projectNativeTurnFailureReason(cause: SessionRuntimeIssueV1['failureCause']): string | undefined {
  if (cause?.phase !== 'turn' && cause?.phase !== 'turn_start') return undefined;
  const sentence = projectNativeStartupFailureMessage(redactTranscriptSecrets(cause.providerErrorMessage ?? ''))
    ?.replace(/^Internal error(?:: |$)/u, '').replace(/(?:^|[:;] )(?:service|errorName)=[^;]+(?:; errorName=[^;]+)?$/u, '').trim();
  return sentence?.slice(0, SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH) || undefined;
}

export function projectNativeStartupFailureCauseMessage(cause: SessionRuntimeIssueV1['failureCause']): string | undefined {
  if (cause?.phase !== 'client_start' && cause?.phase !== 'thread_open') return undefined;
  return projectNativeCauseMessage(cause.providerErrorMessage);
}

export function projectNativeAcpAuthenticationFailureMessage(cause: SessionRuntimeIssueV1['failureCause']): string | undefined {
  if (cause?.phase !== 'authentication' || cause.failureReason !== 'authentication_required'
    || cause.providerErrorCode !== ACP_AUTH_REQUIRED) return undefined;
  return projectNativeCauseMessage(cause.providerErrorMessage);
}

function projectNativeCauseMessage(message: string | undefined): string | undefined {
  return projectNativeStartupFailureMessage(redactTranscriptSecrets(message ?? ''))
    ?.slice(0, SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH);
}

function readOwnValue(value: object, key: string): unknown {
  try { const property = Object.getOwnPropertyDescriptor(value, key); return property && 'value' in property ? property.value : undefined; }
  catch { return undefined; }
}

/** JSON-RPC's internal error has a fixed message; an Agent puts its own sentence in `data`, as text. */
export function readNativeInternalErrorReason(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || readOwnValue(error, 'code') !== -32603) return undefined;
  const rawData = readOwnValue(error, 'data');
  // The ACP peer moves that text, redacted, into `data.details` and behind the fixed message.
  const details = rawData && typeof rawData === 'object' ? readOwnValue(rawData, 'details') : undefined;
  const data = typeof details === 'string' && readOwnValue(error, 'message') === `Internal error: ${details}` ? details : rawData;
  if (typeof data !== 'string') return undefined;
  const firstLine = data.split(/[\r\n\u2028\u2029]/u, 1)[0];
  return projectNativeCauseMessage(firstLine);
}

/** Native diagnostic projection only: never read structured data, stderr, stack or accessors. */
export function readNativeStartupFailureDetail(error: unknown): Readonly<{
  providerErrorCode?: string | number;
  providerErrorMessage?: string;
}> {
  const text = (value: unknown): string | undefined =>
    projectNativeStartupFailureMessage(value)?.slice(0, SESSION_RUNTIME_ISSUE_PREVIEW_MAX_LENGTH);
  const seen = new Set<object>();
  let current = error;
  let detail: { providerErrorCode?: string | number; providerErrorMessage?: string } = {};
  if (typeof current === 'string') return { providerErrorMessage: text(current) };
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current);
    const code = readOwnValue(current, 'code');
    const message = readNativeInternalErrorReason(current) ?? text(readOwnValue(current, 'message'));
    const nativeCode = typeof code === 'number' && Number.isSafeInteger(code) ? code : text(code);
    if (message || nativeCode !== undefined) detail = {
      ...(nativeCode === undefined ? {} : { providerErrorCode: nativeCode }),
      ...(message ? { providerErrorMessage: message } : {}),
    };
    current = readOwnValue(current, 'cause');
    if (typeof current === 'string') {
      const message = text(current);
      if (message) detail = { providerErrorMessage: message };
    }
  }
  return detail;
}
