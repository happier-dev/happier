import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';

import { seedUsageQaAccount, USAGE_QA_PRESETS } from '../usageAnalytics';

async function main() {
  const { values } = parseArgs({
    options: {
      'server-url': { type: 'string' },
      'key-file': { type: 'string' },
      preset: { type: 'string', default: 'small' },
    },
  });
  const baseUrl = values['server-url'];
  const keyFile = values['key-file'];
  const preset = values.preset;
  if (!baseUrl || !keyFile || (preset !== 'small' && preset !== 'scale')) {
    process.stderr.write(`Usage: seedUsageQaMain.ts --server-url <disposable QA Home URL> --key-file <new private path> --preset <${Object.keys(USAGE_QA_PRESETS).join('|')}>\n`);
    process.exitCode = 2;
    return;
  }
  const url = new URL(baseUrl);
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid QA Home URL');
  }

  await mkdir(dirname(keyFile), { recursive: true, mode: 0o700 });
  const file = await open(keyFile, 'wx', 0o600);
  try {
    const seeded = await seedUsageQaAccount({
      baseUrl: baseUrl.replace(/\/+$/, ''),
      preset,
      async saveRecoveryKey(key) {
        await file.writeFile(`${key}\n`);
      },
    });
    process.stdout.write(`${JSON.stringify({ preset, ...seeded.counts, quotaRecords: seeded.quota.length })}\n`);
  } finally {
    await file.close();
  }
}

await main().catch(error => {
  // Network, URL and schema exceptions may embed input values. Known fixture failures use static text.
  const reason = error instanceof Error && error.message.startsWith('Usage QA ') ? error.message : 'Usage QA seed failed';
  process.stderr.write(`${reason}\n`);
  process.exitCode = 1;
});
