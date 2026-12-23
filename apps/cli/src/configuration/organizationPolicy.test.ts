import { describe, expect, it, vi } from 'vitest';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { loadOrganizationPolicy, loadOrganizationPolicyDraft, readMacosManagedPreference, resolveOrganizationPolicyFilePath } from '@happier-dev/cli-common/organizationPolicy/readOrganizationPolicyFile';
import { resolveProcessCustodySupportExecutable } from '@/subprocess/supervision/processCustody';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('machine organization policy file', () => {
  it.each([
    ['linux', '/etc/happier/policy.json'],
    ['darwin', '/Library/Application Support/Happier/policy.json'],
    ['win32', 'D:\\Programs\\Happier\\policy.json'],
  ] as const)('uses the fixed %s path', (platform, expected) => {
    expect(resolveOrganizationPolicyFilePath(platform, () => 'D:\\Programs')).toBe(expected);
  });

  it('opens an absent policy exactly once, without stat or env selection', () => {
    const readFile = vi.fn(() => { throw Object.assign(new Error('private OS details'), { code: 'ENOENT' }); });
    expect(loadOrganizationPolicy({ platform: 'linux', readFile, resolveProgramFiles: () => '' })).toEqual({ status: 'absent' });
    expect(readFile).toHaveBeenCalledExactlyOnceWith('/etc/happier/policy.json');
  });

  it('loads through the shared parser and never projects unreadable values', () => {
    expect(loadOrganizationPolicy({ platform: 'linux', readFile: () => Buffer.from('{"schemaVersion":1,"organization":"Example"}'), resolveProgramFiles: () => '' })).toMatchObject({ status: 'loaded', policy: { organization: 'Example' } });
    const result = loadOrganizationPolicy({ platform: 'linux', readFile: () => { throw Object.assign(new Error('secret-private-path'), { code: 'EACCES' }); }, resolveProgramFiles: () => '' });
    expect(result).toEqual({ status: 'invalid', error: { path: '/etc/happier/policy.json', code: 'file_unreadable' }, source: { kind: 'file', shadowedFile: false } });
    expect(JSON.stringify(result)).not.toContain('secret-private-path');
  });

  it('fails closed when the native Windows folder cannot be resolved', () => {
    const readFile = vi.fn(() => Buffer.alloc(0));
    const result = loadOrganizationPolicy({ platform: 'win32', readFile, resolveProgramFiles: () => { throw new Error('private native failure'); } });
    expect(result).toEqual({ status: 'invalid', error: { path: '$', code: 'path_unavailable' } });
    expect(readFile).not.toHaveBeenCalled();
  });

  it.runIf(process.platform === 'win32' && !process.versions.bun && Boolean(resolveProcessCustodySupportExecutable()))(
    'resolves the machine policy location when the Windows CLI runs from source under Node',
    async () => {
      const { configuration } = await import('@/configuration');
      expect(configuration.organizationPolicy).not.toMatchObject({
        status: 'invalid',
        error: { code: 'path_unavailable' },
      });
    },
  );

  it('rejects malformed UTF-8 instead of substituting policy text', () => {
    expect(loadOrganizationPolicy({ platform: 'linux', readFile: () => Buffer.from([0xff]), resolveProgramFiles: () => '' })).toEqual({ status: 'invalid', error: { path: '/etc/happier/policy.json', code: 'invalid_utf8' }, source: { kind: 'file', shadowedFile: false } });
  });

  it('distinguishes an unreadable draft from malformed bytes through the real file adapter', async () => {
    await withTempDir('organization-policy-draft-', async directory => {
      expect(loadOrganizationPolicyDraft(directory)).toEqual({ status: 'invalid', error: { path: '$', code: 'file_unreadable' } });
      const path = join(directory, 'policy.json');
      await writeFile(path, new Uint8Array([0xff]));
      expect(loadOrganizationPolicyDraft(path)).toEqual({ status: 'invalid', error: { path: '$', code: 'invalid_utf8' } });
    });
  });

  it('uses the machine preference even when the file is a valid fallback', () => {
    const readFile = vi.fn(() => Buffer.from('{"schemaVersion":1,"organization":"File organization"}'));
    const deps = { platform: 'darwin' as const, readFile, resolveProgramFiles: () => '', readManagedPreference: () => ({ status: 'invalid' as const, error: { path: '$', code: 'managed_payload_type_invalid' } }) };
    expect(loadOrganizationPolicy(deps)).toEqual({
      status: 'invalid', error: { path: '$', code: 'managed_payload_type_invalid' },
      source: { kind: 'macos_managed', shadowedFile: true },
    });
    expect(readFile).toHaveBeenCalledExactlyOnceWith('/Library/Application Support/Happier/policy.json');
  });

  it('falls back to the file when the machine preference is absent', () => {
    const readFile = () => Buffer.from('{"schemaVersion":1,"organization":"File organization"}');
    const deps = { platform: 'darwin' as const, readFile, resolveProgramFiles: () => '', readManagedPreference: () => ({ status: 'absent' as const }) };
    expect(loadOrganizationPolicy(deps)).toMatchObject({ status: 'loaded', source: { kind: 'file', shadowedFile: false } });
  });

  it.runIf(process.platform === 'darwin')('decodes an actual macOS managed plist through the installed policy owner', () => {
    const preference = fileURLToPath(new URL('../../../../packages/protocol/src/organizationPolicy/fixtures/macos-managed-policy.plist', import.meta.url));
    const result = loadOrganizationPolicy({
      platform: 'darwin', readFile: () => Buffer.from('{"schemaVersion":1,"organization":"File"}'),
      resolveProgramFiles: () => '', readManagedPreference: () => readMacosManagedPreference(preference),
    });
    expect(result).toMatchObject({
      status: 'loaded', source: { kind: 'macos_managed', shadowedFile: true },
      policy: { organization: 'Managed & Tested', limits: { permissionCeiling: 'read-only' } },
    });
  });
});
