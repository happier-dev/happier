import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

import { handlePluginsCommand } from './plugins';

describe('plugins pack command', () => {
  let previousExitCode: typeof process.exitCode;
  let stdout: ReturnType<typeof captureConsoleText>;

  beforeEach(() => {
    previousExitCode = process.exitCode;
    process.exitCode = 0;
    stdout = captureConsoleText();
  });

  afterEach(() => {
    stdout.restore();
    process.exitCode = previousExitCode;
  });

  it('prints usage successfully when help is requested', async () => {
    await handlePluginsCommand(['pack', '--help', '--json']);

    expect(stdout.text()).toContain('plugins pack <path>');
    expect(process.exitCode).toBe(0);
  });

  it('returns a single JSON failure when the plugin path is missing', async () => {
    await handlePluginsCommand(['pack', '--out', 'plugin.tgz', '--json']);

    expect(process.exitCode).toBe(1);
    expect(JSON.parse(stdout.text())).toMatchObject({
      v: 1,
      ok: false,
      kind: 'plugins_pack',
      error: {
        code: 'pack_failed',
        diagnostics: [{ code: 'plugin_source_missing' }],
      },
    });
  });
});
