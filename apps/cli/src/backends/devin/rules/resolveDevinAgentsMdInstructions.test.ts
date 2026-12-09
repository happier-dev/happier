import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { withTempDir } from '@/testkit/fs/tempDir';

import { resolveDevinAgentsMdInstructions } from './resolveDevinAgentsMdInstructions';

describe('resolveDevinAgentsMdInstructions', () => {
  it('delivers the global and workspace-root-to-cwd AGENTS.md chain that Happier stops Devin from walking', async () => {
    await withTempDir('happier-devin-agents-md-', async (root) => {
      const configRoot = join(root, 'config');
      const workspace = join(root, 'workspace');
      const cwd = join(workspace, 'sub');
      await mkdir(join(configRoot, 'devin'), { recursive: true });
      await mkdir(join(workspace, '.git'), { recursive: true });
      await mkdir(join(cwd, 'deep'), { recursive: true });
      await writeFile(join(root, 'AGENTS.md'), 'OUTSIDE WORKSPACE', 'utf8');
      await writeFile(join(configRoot, 'devin', 'AGENTS.md'), 'GLOBAL RULE', 'utf8');
      await writeFile(join(workspace, 'AGENTS.md'), 'ROOT RULE', 'utf8');
      await writeFile(join(workspace, 'AGENTS.local.md'), 'ROOT LOCAL RULE', 'utf8');
      await writeFile(join(cwd, 'AGENTS.md'), 'CWD RULE', 'utf8');
      await writeFile(join(cwd, 'deep', 'AGENTS.md'), 'DESCENDANT RULE', 'utf8');

      const instructions = await resolveDevinAgentsMdInstructions({
        cwd,
        processEnv: { XDG_CONFIG_HOME: configRoot },
      });

      expect(instructions).not.toBeNull();
      const order = ['GLOBAL RULE', 'ROOT RULE', 'ROOT LOCAL RULE', 'CWD RULE'].map((rule) => instructions!.indexOf(rule));
      expect(order.every((index) => index >= 0)).toBe(true);
      expect([...order].sort((a, b) => a - b)).toEqual(order);
      expect(instructions).toContain(join(workspace, 'AGENTS.local.md'));
      expect(instructions).not.toContain('OUTSIDE WORKSPACE');
      expect(instructions).not.toContain('DESCENDANT RULE');
    });
  });

  it('returns null when the user disabled Devin AGENTS.md importing or no AGENTS.md exists', async () => {
    await withTempDir('happier-devin-agents-md-off-', async (root) => {
      const configRoot = join(root, 'config');
      await mkdir(join(configRoot, 'devin'), { recursive: true });
      await mkdir(join(root, 'workspace', '.git'), { recursive: true });
      const cwd = join(root, 'workspace');

      expect(await resolveDevinAgentsMdInstructions({ cwd, processEnv: { XDG_CONFIG_HOME: configRoot } })).toBeNull();

      await writeFile(join(cwd, 'AGENTS.md'), 'ROOT RULE', 'utf8');
      await writeFile(join(configRoot, 'devin', 'config.json'), '{"read_config_from":{"agents_standard":false}}', 'utf8');
      expect(await resolveDevinAgentsMdInstructions({ cwd, processEnv: { XDG_CONFIG_HOME: configRoot } })).toBeNull();
    });
  });
});
