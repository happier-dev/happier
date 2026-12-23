/** One declaration of secret CLI flags and their supported stdin aliases. */
export const SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS = Object.freeze([
  { flag: '--api-token' },
  { flag: '--prompt' },
  { flag: '--password', stdinField: 'password' },
  { flag: '--current-password', stdinField: 'currentPassword' },
  { flag: '--new-password', stdinField: 'newPassword' },
  { flag: '--key', stdinField: 'recoveryKey' },
  { flag: '--recovery-key' },
  { flag: '--token', stdinField: 'resetToken' },
  { flag: '--invitation-token', stdinField: 'invitationToken' },
  { flag: '--verification-token', stdinField: 'verificationToken' },
  { flag: '--reauth-proof-json' },
  { flag: '--client-certificate' },
  { flag: '--client-key' },
] as const);

export const SENSITIVE_CLI_VALUE_FLAG_NAMES = Object.freeze(
  SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS.map(({ flag }) => flag),
);

const SENSITIVE_CLI_VALUE_FLAGS: ReadonlySet<string> = new Set(SENSITIVE_CLI_VALUE_FLAG_NAMES);

export function isSensitiveCliValueFlag(flag: string): boolean {
  return SENSITIVE_CLI_VALUE_FLAGS.has(flag);
}
