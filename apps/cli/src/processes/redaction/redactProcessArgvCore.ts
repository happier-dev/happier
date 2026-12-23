import { isBaseCredentialDiagnosticKey, splitSensitiveDiagnosticKeySegments } from '@happier-dev/protocol/diagnostics/sensitive-keys';
import { isSensitiveCliValueFlag, SENSITIVE_CLI_VALUE_FLAG_NAMES } from '@/auth/sensitiveCliFlags';

// A shell word may join quoted/unquoted fragments or contain escaped whitespace.
const SECRET_VALUE_SOURCE = String.raw`(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|\\[\s\S]|[^\s"'\\])*`;
const SECRET_FLAG_PATTERN = new RegExp(String.raw`((?:--?|\/)(?:api[-_]?key|auth|bearer|password|passwd|pwd|secret|token)(?:=|\s+))(${SECRET_VALUE_SOURCE})`, 'gi');
// Happier's own secret flags come from their CLI owner; the generic list above covers other tools.
const HAPPIER_SECRET_FLAG_SOURCE = SENSITIVE_CLI_VALUE_FLAG_NAMES.join('|');
const HAPPIER_SECRET_FLAG_PATTERN = new RegExp(String.raw`(^|\s)(?:"(${HAPPIER_SECRET_FLAG_SOURCE})=(?:\\[\s\S]|[^"\\])*(?:"|$)${SECRET_VALUE_SOURCE}|'(${HAPPIER_SECRET_FLAG_SOURCE})=[^']*(?:'|$)${SECRET_VALUE_SOURCE}|((?:${HAPPIER_SECRET_FLAG_SOURCE})(?:=|\s+))${SECRET_VALUE_SOURCE})`, 'g');
const SECRET_ENV_NAME_SOURCE = '(?=[A-Za-z_])[A-Za-z0-9_]*(?:api[-_]?key|auth|bearer|password|passwd|pwd|secret|token)[A-Za-z0-9_]*';
const QUOTED_SECRET_ENV_ASSIGNMENT_PATTERN = new RegExp(String.raw`(^|\s)(?:"(${SECRET_ENV_NAME_SOURCE})=(?:\\[\s\S]|[^"\\])*(?:"|$)|'(${SECRET_ENV_NAME_SOURCE})=[^']*(?:'|$))`, 'gi');
const SECRET_ENV_ASSIGNMENT_PATTERN = new RegExp(`((?:^|[\\s{,])${SECRET_ENV_NAME_SOURCE}=)(${SECRET_VALUE_SOURCE})`, 'gi');
const URL_USERINFO_PATTERN = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^\s\/?#"'<>]*@/gu;
const BEARER_PATTERN = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi;
const PROVIDER_KEY_PATTERN = /\b(?:sk|pk|rk|ghp|github_pat|glpat|xox[baprs])[-_][A-Za-z0-9._-]{8,}\b/g;
const AWS_ACCESS_KEY_ID_PATTERN = /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g;
const GOOGLE_API_KEY_PATTERN = /\bAIza[0-9A-Za-z_-]{30,}\b/g;
const PREFIXED_PROVIDER_TOKEN_PATTERN = /\b(?:hf|npm)_[A-Za-z0-9]{16,}\b/g;
const SECRET_ARGUMENT_NAME = /^(?:--?|\/)(?:api[-_]?key|auth|bearer|password|passwd|pwd|secret|token)$/iu;
const SECRET_ENV_ARGUMENT_NAME = new RegExp(`^${SECRET_ENV_NAME_SOURCE}$`, 'iu');
const PRIVATE_CONTAINER_TOKEN_PATTERN = /--(?:unit|job)(?:=|\s|$)/u;

const PROCESS_CREDENTIAL_SEGMENTS = new Set([
  'auth',
  'authentication',
  'credential',
  'credentials',
  'password',
  'proof',
  'recovery',
  'secret',
]);

export type PrivateContainerPredicate = (value: string) => boolean;

export function isSensitiveProcessDiagnosticKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/gu, '');
  if (normalized === 'notsecret' || normalized === 'notauthentication') return false;
  if (isBaseCredentialDiagnosticKey(key)) return true;
  const segments = splitSensitiveDiagnosticKeySegments(key);
  return segments.some((segment) => PROCESS_CREDENTIAL_SEGMENTS.has(segment))
    || segments.at(-1) === 'token'
    || (segments.length === 1 && segments[0] === 'session')
    || segments.some((segment, index) => segment === 'session' && segments[index + 1] === 'id');
}

export function redactProcessTextWith(command: string, isPrivateContainer: PrivateContainerPredicate): string {
  return command
    .replace(/(--(?:unit|job)(?:=|\s+))("[^"\n]*"|'[^'\n]*'|[^\s]+)/gu, (match, prefix: string, value: string) => {
      const unquoted = /^["']/u.test(value) ? value.slice(1, -1) : value;
      return isPrivateContainer(unquoted) ? `${prefix}[REDACTED]` : match;
    })
    .replace(/(\bHAPPIER_PROCESS_OWNER=)("[^"\n]*"|'[^'\n]*'|[^\s]+)/gu, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(QUOTED_SECRET_ENV_ASSIGNMENT_PATTERN, (_match, prefix: string, doubleQuotedName: string | undefined, singleQuotedName: string | undefined) =>
      `${prefix}${doubleQuotedName ?? singleQuotedName}=[REDACTED]`)
    .replace(SECRET_ENV_ASSIGNMENT_PATTERN, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(URL_USERINFO_PATTERN, (_match, scheme: string) => `${scheme}[REDACTED]@`)
    .replace(HAPPIER_SECRET_FLAG_PATTERN, (_match, boundary: string, doubleFlag: string | undefined, singleFlag: string | undefined, prefix: string | undefined) =>
      `${boundary}${prefix ?? `${doubleFlag ?? singleFlag}=`}[REDACTED]`)
    .replace(SECRET_FLAG_PATTERN, (_match, prefix: string) => `${prefix}[REDACTED]`)
    .replace(BEARER_PATTERN, 'Bearer [REDACTED]')
    .replace(PROVIDER_KEY_PATTERN, '[REDACTED]')
    .replace(AWS_ACCESS_KEY_ID_PATTERN, '[REDACTED]')
    .replace(GOOGLE_API_KEY_PATTERN, '[REDACTED]')
    .replace(PREFIXED_PROVIDER_TOKEN_PATTERN, '[REDACTED]');
}

export function redactProcessArgvWith(
  command: readonly string[],
  isPrivateContainer: PrivateContainerPredicate,
): string[] {
  let secretValue = false;
  let containerValue = false;
  return command.map(argument => {
    const hideValue = secretValue;
    // A flag-shaped value may also be followed by a real secret value. Keep
    // recognizing adjacent flag spellings even when this argument is hidden.
    secretValue = SECRET_ARGUMENT_NAME.test(argument) || isSensitiveCliValueFlag(argument)
      || (argument.trim().startsWith('-') && !argument.includes('=')
        && isSensitiveProcessDiagnosticKey(argument.trim().replace(/^-+/u, '')));
    if (hideValue) return '[REDACTED]';
    if (containerValue) { containerValue = false; if (isPrivateContainer(argument)) return '[REDACTED]'; }
    const assignmentIndex = argument.indexOf('=');
    if (assignmentIndex >= 0 && /^--(?:unit|job)$/u.test(argument.slice(0, assignmentIndex))
      && isPrivateContainer(argument.slice(assignmentIndex + 1))) return `${argument.slice(0, assignmentIndex + 1)}[REDACTED]`;
    if (assignmentIndex >= 0 && (argument.slice(0, assignmentIndex) === 'HAPPIER_PROCESS_OWNER'
      || SECRET_ARGUMENT_NAME.test(argument.slice(0, assignmentIndex))
      || isSensitiveCliValueFlag(argument.slice(0, assignmentIndex))
      || isSensitiveProcessDiagnosticKey(argument.slice(0, assignmentIndex).replace(/^-+/u, ''))
      || SECRET_ENV_ARGUMENT_NAME.test(argument.slice(0, assignmentIndex)))) {
      return `${argument.slice(0, assignmentIndex + 1)}[REDACTED]`;
    }
    containerValue = argument === '--unit' || argument === '--job';
    return redactProcessTextWith(argument, isPrivateContainer);
  });
}

function commandMayReferencePrivateContainer(command: readonly string[]): boolean {
  for (let i = 0; i < command.length; i += 1) {
    if (PRIVATE_CONTAINER_TOKEN_PATTERN.test(command[i]!)) return true;
  }
  return false;
}

const neverPrivateContainer: PrivateContainerPredicate = () => false;

/**
 * Cold-path-safe argv redaction: loads `@/processes/ownerTag` (and its configuration
 * dependency graph) only when an argument actually mentions `--unit` or `--job`.
 */
export async function redactProcessArgvAsync(command: readonly string[]): Promise<string[]> {
  if (!commandMayReferencePrivateContainer(command)) {
    return redactProcessArgvWith(command, neverPrivateContainer);
  }
  const { parseHappierLinuxScopeName, parseWindowsJobCustodyOwnerTag } = await import('@/processes/ownerTag');
  return redactProcessArgvWith(
    command,
    (value) => parseHappierLinuxScopeName(value) !== null || parseWindowsJobCustodyOwnerTag(value) !== null,
  );
}
