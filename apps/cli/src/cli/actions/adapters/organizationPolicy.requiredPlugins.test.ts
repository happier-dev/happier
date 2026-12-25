import { afterEach, expect, it, vi } from 'vitest';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';

// The company's policy file is a machine-wide system path that a test can't write.
const policy = vi.hoisted(() => ({ raw: '' }));
vi.mock('@/configuration/organizationPolicy', () => ({ loadCliOrganizationPolicy: () => parseOrganizationPolicyV1(policy.raw) }));

afterEach(() => { vi.restoreAllMocks(); });

it.each([
  { required: ['acme.ticket-tool'], missing: true },
  { required: [], missing: false },
])('tells an administrator which required plugins are not on this computer ($required)', async ({ required, missing }) => {
  policy.raw = JSON.stringify({ schemaVersion: 4, organization: 'Example',
    plugins: { catalog: { url: 'https://plugins.example.com/catalog.json' }, required } });
  const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
  const output = captureStdoutJsonOutput();
  try {
    const { runOrganizationPolicyCli } = await import('./organizationPolicy');
    await runOrganizationPolicyCli(['policy', 'show', '--json']);
    expect(output.json()).toMatchObject({ ok: true, data: { status: 'loaded' } });
    expect(stderr.mock.calls.some(([text]) => String(text).includes('acme.ticket-tool'))).toBe(missing);
  } finally { output.restore(); }
});
