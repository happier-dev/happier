import type { Readable } from 'node:stream';

import { SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS } from '@/auth/sensitiveCliFlags';
import { argvBeforeOptionTerminator } from '@/cli/commands/shared/argvFlags';

const AUTH_SECRET_FLAGS: Readonly<Record<string, string>> = Object.freeze(Object.fromEntries(
  SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS.flatMap(entry => 'stdinField' in entry ? [[entry.stdinField, entry.flag]] : []),
));

export class AuthSecretsStdinError extends Error {}

function appendSecretFlag(output: string[], flag: string, secret: string): void {
  // A separate argv token beginning with a hyphen is parsed as another option.
  if (secret.startsWith('-')) output.push(`${flag}=${secret}`);
  else output.push(flag, secret);
}

export async function expandAuthSecretsFromStdin(
  args: readonly string[],
  input: Readable = process.stdin,
): Promise<string[]> {
  const jsonFlag = '--secrets-json-stdin';
  const recoveryKeyFlag = '--recovery-key-stdin';
  const options = argvBeforeOptionTerminator(args);
  const jsonCount = options.filter((arg) => arg === jsonFlag).length;
  const recoveryKeyCount = options.filter((arg) => arg === recoveryKeyFlag).length;
  if (!jsonCount && !recoveryKeyCount) return [...args];
  if (jsonCount + recoveryKeyCount !== 1) throw new AuthSecretsStdinError('Use one auth secrets stdin option.');
  if (recoveryKeyCount) {
    if (options.some((arg) => arg === '--recovery-key' || arg.startsWith('--recovery-key='))) {
      throw new AuthSecretsStdinError('Do not combine --recovery-key with --recovery-key-stdin.');
    }
  }

  const chunks: Buffer[] = [];
  for await (const chunk of input) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    chunks.push(bytes);
  }

  const entered = Buffer.concat(chunks).toString('utf8');
  const output = options.filter((arg) => arg !== jsonFlag && arg !== recoveryKeyFlag);
  if (recoveryKeyCount) {
    appendSecretFlag(output, '--recovery-key', entered);
    return output.concat(args.slice(options.length));
  }

  let value: unknown;
  try {
    value = JSON.parse(entered);
  } catch {
    throw new AuthSecretsStdinError('Auth secrets stdin must be valid JSON.');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new AuthSecretsStdinError('Auth secrets stdin must be an object.');
  }
  const record = value as Record<string, unknown>;
  if (record.v !== 1 || !record.secrets || typeof record.secrets !== 'object' || Array.isArray(record.secrets)
    || Object.keys(record).some((key) => key !== 'v' && key !== 'secrets')) {
    throw new AuthSecretsStdinError('Auth secrets stdin must be {"v":1,"secrets":{...}}.');
  }

  for (const [key, secret] of Object.entries(record.secrets as Record<string, unknown>)) {
    const flag = AUTH_SECRET_FLAGS[key];
    if (!flag || typeof secret !== 'string' || secret.length === 0) {
      throw new AuthSecretsStdinError(`Invalid auth secret field: ${key}.`);
    }
    if (output.some((arg) => arg === flag || arg.startsWith(`${flag}=`))) {
      throw new AuthSecretsStdinError(`Do not combine ${flag} with its stdin secret field.`);
    }
    appendSecretFlag(output, flag, secret);
  }
  return output.concat(args.slice(options.length));
}
