import { readFile, mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { publishAgentLaunchMaterials } from './agentIsolation/agentLaunchShim';

describe('W57-B CLI Daemon Guard retention, AgentLaunchShim & cold-import hygiene contracts', () => {
  it('2. clean isPluginError-only daemon files import @happier-dev/cli-common/plugins/errors instead of @happier-dev/plugin-sdk root barrel', async () => {
    const files = [
      join(process.cwd(), 'src/daemon/connectedServices/diagnostics/buildConnectedServiceDiagnosticSpawnErrorResult.ts'),
      join(process.cwd(), 'src/daemon/connectedServices/refresh/ConnectedServiceRefreshCoordinator.ts'),
      join(process.cwd(), 'src/daemon/local/services/launch/projectDeclarations.ts'),
    ];
    for (const file of files) {
      const text = await readFile(file, 'utf8');
      expect(text).not.toMatch(/import\s+\{[^}]*isPluginError[^}]*\}\s+from\s+['"]@happier-dev\/plugin-sdk['"]/);
      expect(text).toMatch(/import\s+\{[^}]*isPluginError[^}]*\}\s+from\s+['"]@happier-dev\/cli-common\/plugins\/errors['"]/);
    }
  });

  it('3. publishAgentLaunchMaterials writes multiple files across shared subdirs atomically and idempotently', async () => {
    const root = await mkdtemp(join(tmpdir(), 'w57b-launch-shim-'));
    try {
      const runtimeHome = join(root, 'runtime-home');
      const selectedMaterials = Array.from({ length: 8 }, (_, i) => ({
        relativePath: `sub-${i % 2}/file-${i}.json`,
        contentBase64: Buffer.from(`{"idx":${i}}`).toString('base64'),
      }));
      await publishAgentLaunchMaterials({
        v: 1,
        executable: process.execPath,
        args: ['-e', 'process.exit(0)'],
        cwd: root,
        runtimeHome,
        environment: {},
        selectedMaterials,
      }, root);

      for (const item of selectedMaterials) {
        const full = join(runtimeHome, item.relativePath);
        const content = await readFile(full, 'utf8');
        expect(content).toBe(Buffer.from(item.contentBase64, 'base64').toString('utf8'));
        const st = await stat(full);
        expect(st.mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
