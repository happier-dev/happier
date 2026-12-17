import { redactProcessArgv } from '@/processes/redaction/redactProcessCommand';
import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';

import { SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS } from '@/auth/sensitiveCliFlags';
import { assertCommandArguments, readRawFlagValue } from '@/cli/commands/shared/argvFlags';

import { expandAuthSecretsFromStdin } from './stdinSecrets';

describe('auth stdin secret document', () => {
  it('preserves leading-hyphen values for every JSON stdin secret alias', async () => {
    const secrets = {
      password: '--help',
      currentPassword: '-fixture-current',
      newPassword: '--new-password=fixture-new',
      recoveryKey: '-fixture-recovery',
      resetToken: '-fixture-reset',
      invitationToken: '-fixture-invitation',
      verificationToken: '-fixture-verification',
    };
    const processArgv = ['happier', 'auth', 'password', 'enroll', '--secrets-json-stdin'];
    const expanded = await expandAuthSecretsFromStdin(
      processArgv.slice(2),
      Readable.from([JSON.stringify({ v: 1, secrets })]),
    );
    const valueFlags = SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS.flatMap((entry) => 'stdinField' in entry ? [entry.flag] : []);

    expect(() => assertCommandArguments(expanded, { usage: '', startIndex: 2, valueFlags, maxPositionals: 0 }))
      .not.toThrow();
    for (const entry of SENSITIVE_CLI_VALUE_FLAG_DEFINITIONS) {
      if ('stdinField' in entry) {
        expect(readRawFlagValue(expanded, entry.flag)).toBe(secrets[entry.stdinField]);
      }
    }
  });

  it('rejects unknown fields and argv/stdin ambiguity', async () => {
    await expect(expandAuthSecretsFromStdin(
      ['password', 'change', '--secrets-json-stdin'],
      Readable.from(['{"v":1,"secrets":{"unknown":"secret"}}']),
    )).rejects.toThrow('Invalid auth secret field');
    await expect(expandAuthSecretsFromStdin(
      ['password', 'change', '--new-password', 'argv-secret', '--secrets-json-stdin'],
      Readable.from(['{"v":1,"secrets":{"newPassword":"stdin-secret"}}']),
    )).rejects.toThrow('Do not combine');
  });

  it('leaves secret-size validation to the canonical consuming protocol instead of inventing a stdin limit', async () => {
    const password = `valid-consumer-owned-prefix-${'x'.repeat(70 * 1024)}`;
    const expanded = await expandAuthSecretsFromStdin(
      ['email', 'login', '--secrets-json-stdin'],
      Readable.from([JSON.stringify({ v: 1, secrets: { password } })]),
    );

    expect(expanded).toEqual(['email', 'login', '--password', password]);
  });

  it('redacts every retained secret-bearing compatibility flag from diagnostics', () => {
    const secrets = ['PAT_VALUE_123', 'PASS_VALUE_123', 'KEY_VALUE_123', 'REC_VALUE_123', 'INV_VALUE_123', 'VER_VALUE_123', 'PROOF_VALUE_123'];
    const redacted = redactProcessArgv([
      '--api-token', secrets[0], '--password', secrets[1], '--recovery-key', secrets[2],
      '--key', secrets[3], `--invitation-token=${secrets[4]}`, '--verification-token', secrets[5],
      '--reauth-proof-json', secrets[6],
    ]).join(' ');
    for (const secret of secrets) expect(redacted).not.toContain(secret);
  });
});
