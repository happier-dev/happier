import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import {
  isDevinAgentsStandardDisabledByUser,
  readDevinConfigObject,
  resolveDevinConfigPaths,
  resolveDevinProjectConfigDirectories,
} from '../mcp/prepareDevinMcpProcessLaunch';

type EnvLike = Readonly<Record<string, string | undefined>>;

const PROJECT_AGENTS_MD_FILE_NAMES = ['AGENTS.md', 'AGENTS.local.md'] as const;

async function readOptionalText(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf8');
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    throw error;
  }
}

/**
 * The AGENTS.md chain Devin's `agents_standard` importer would load at session start (global
 * Devin AGENTS.md, then each directory from the workspace root down to cwd), delivered by Happier
 * because its Devin launch turns that importer's blocking workspace walk off.
 */
export async function resolveDevinAgentsMdInstructions(params: Readonly<{
  cwd: string;
  processEnv: EnvLike;
  platform?: NodeJS.Platform;
}>): Promise<string | null> {
  const paths = resolveDevinConfigPaths(params.processEnv, params.platform ?? process.platform);
  if (isDevinAgentsStandardDisabledByUser(await readDevinConfigObject(paths.mainConfigPath, 'config'))) {
    return null;
  }
  const workspaceDirectories = [...await resolveDevinProjectConfigDirectories(params.cwd)].reverse();
  const candidates = [
    join(paths.devinConfigDir, 'AGENTS.md'),
    ...workspaceDirectories.flatMap((directory) => PROJECT_AGENTS_MD_FILE_NAMES.map((name) => join(directory, name))),
  ];
  const sections = (await Promise.all(candidates.map(async (path) => {
    const content = (await readOptionalText(path))?.trim();
    return content ? `## ${path}\n\n${content}` : null;
  }))).filter((section): section is string => section !== null);
  if (sections.length === 0) return null;
  return [
    '# AGENTS.md instructions',
    'Follow these AGENTS.md instructions for this workspace. Later, more specific files take precedence.',
    ...sections,
  ].join('\n\n');
}
