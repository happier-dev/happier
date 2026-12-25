import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { projectPath } from '@/projectPath';

describe('updateAccountSettingsV2WithRetry source-mode random bytes', () => {
  it('updates encrypted account settings successfully when run from source', () => {
    const cliProjectDir = projectPath();
    const script = `
import { accountSettingsParse, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { updateAccountSettingsV2WithRetry } from './src/settings/accountSettings/updateAccountSettingsV2WithRetry.ts';

const secret = new Uint8Array(32).fill(7);
const credentials = {
  token: 't',
  encryption: { type: 'legacy', secret },
};

const initialCiphertext = sealAccountScopedBlobCiphertext({
  kind: 'account_settings',
  material: { type: 'legacy', secret },
  payload: { ...accountSettingsParse({ schemaVersion: 2 }), analyticsOptOut: false },
  randomBytes: () => new Uint8Array(24).fill(1),
  writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
});

let postedContent = null;
const result = await updateAccountSettingsV2WithRetry({
  credentials,
  mutation: {
    operations: [{ op: 'set', key: 'analyticsOptOut', value: true }],
  },
  deps: {
    fetchSettings: async () => ({
      content: { t: 'encrypted', c: initialCiphertext },
      version: 10,
    }),
    resolveAccountEncryptionMode: async () => 'e2ee',
    updateSettings: async (req) => {
      postedContent = req.content;
      return { success: true, version: 11 };
    },
  },
});

if (!postedContent || postedContent.t !== 'encrypted') {
  throw new Error('missing encrypted content');
}
if (result.status !== 'applied') {
  throw new Error(\`unexpected account settings result: \${result.status}\`);
}

const opened = openAccountScopedBlobCiphertext({
  kind: 'account_settings',
  material: { type: 'legacy', secret },
  ciphertext: postedContent.c,
});

console.log(JSON.stringify({
  version: result.version,
  updated: opened?.value?.analyticsOptOut === true,
}));
`;

    const result = spawnSync(
      process.execPath,
      ['--conditions=happier-source', '--import', pathToFileURL(join(cliProjectDir, '../../packages/cli-common/registerSourceRuntime.mjs')).href,
        '--input-type=module', '-e', script],
      {
        cwd: cliProjectDir,
        encoding: 'utf-8',
      },
    );

    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout.trim())).toEqual({ version: 11, updated: true });
  });
});
