import { afterEach, expect, it } from 'vitest';
import { loadOrganizationPolicy } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { configuration } from '@/configuration';
import { captureConsoleText, captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { dispatchCli } from './dispatch';

const originalPolicy = configuration.organizationPolicy;
afterEach(() => { Object.defineProperty(configuration, 'organizationPolicy', { value: originalPolicy }); });

it('keeps help available while showing only the typed organization policy diagnostic', async () => {
  Object.defineProperty(configuration, 'organizationPolicy', { value: { status: 'invalid', error: { path: 'home.url', code: 'invalid_format' } } });
  const output = captureConsoleText();
  try {
    await dispatchCli({ args: ['--help'], rawArgv: ['happier', '--help'], terminalRuntime: null });
    expect(output.text()).toContain('organization_policy_invalid');
    expect(output.text()).toContain('home.url');
    expect(output.text()).toContain('invalid_format');
    expect(output.text()).toMatch(/Usage\b/);
  } finally { output.restore(); }
});

it('preserves the installed policy refusal when MCP selects an explicit Home', async () => {
  const policy = loadOrganizationPolicy({
    platform: 'linux',
    readFile: () => Buffer.from('{'),
    resolveProgramFiles: () => { throw new Error('Expected the Linux policy location'); },
  });
  Object.defineProperty(configuration, 'organizationPolicy', { value: policy });
  const output = captureStdoutJsonOutput();
  const previousExitCode = process.exitCode;
  const args = ['--server-url', 'https://mcp.home.test', 'mcp', 'serve', '--json'];
  try {
    await dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });
    expect(output.json()).toMatchObject({
      ok: false,
      kind: 'cli_dispatch',
      error: { code: 'organization_policy_invalid' },
    });
  } finally {
    output.restore();
    process.exitCode = previousExitCode;
  }
});
