import { afterEach, expect, it, vi } from 'vitest';
import { resolveOrganizationPolicyFilePath } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';

import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { withTempDir } from '@/testkit/fs/tempDir';

const policy = vi.hoisted(() => ({ path: '', read: (): Buffer<ArrayBuffer> => Buffer.from('') }));
vi.mock('node:fs', async importOriginal => {
  const fs = await importOriginal<typeof import('node:fs')>();
  // The installed policy lives at a machine-wide system path.
  const readFileSync = vi.fn(fs.readFileSync).mockImplementation((path, options) =>
    path === policy.path ? policy.read() : fs.readFileSync(path, options));
  return { ...fs, default: { ...fs, readFileSync }, readFileSync };
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function policyDocument(required: readonly string[]): Buffer<ArrayBuffer> {
  return Buffer.from(JSON.stringify({ schemaVersion: 4, organization: 'Example',
    plugins: { catalog: { url: 'https://plugins.example.com/catalog.json' }, required } }));
}

it.each([
  { required: ['acme.ticket-tool'], missing: true },
  { required: [], missing: false },
])('gives plugin advice for the policy it showed ($required)', async ({ required, missing }) => {
  await withTempDir('happier-policy-show-', async happyHomeDir => {
    vi.stubEnv('HAPPIER_HOME_DIR', happyHomeDir);
    const { reloadConfiguration } = await import('@/configuration');
    reloadConfiguration();
    const { runOrganizationPolicyCli } = await import('./organizationPolicy');
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const output = captureStdoutJsonOutput();
    policy.path = resolveOrganizationPolicyFilePath(process.platform);
    const original = policyDocument(required);
    const replacement = policyDocument(['acme.replacement']);
    // An administrator replaces the file as the command prints its policy.
    policy.read = () => output.chunks.length === 0 ? original : replacement;
    try {
      await runOrganizationPolicyCli(['policy', 'show', '--json']);
      expect(output.json()).toMatchObject({ ok: true, data: { status: 'loaded', policy: { plugins: { required } } } });
      const advice = stderr.mock.calls.map(([text]) => String(text)).join('');
      expect(advice.includes('acme.ticket-tool')).toBe(missing);
      expect(advice).not.toContain('acme.replacement');
    } finally { output.restore(); }
  });
});
