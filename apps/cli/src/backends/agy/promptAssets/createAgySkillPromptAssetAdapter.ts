import type { PromptAssetAdapter } from '@/promptAssets/types';
import { createSkillMdPromptAssetAdapter } from '@/promptAssets/adapters/skillMd/createSkillMdPromptAssetAdapter';

/**
 * agy also reads `.agents/skills`, `~/.agents/skills` (the portable `agents.skill` type) and project
 * `.gemini/skills` (the `gemini.skill` type); this type owns the folders only agy reads, so a skill is
 * listed once.
 */
export function createAgySkillPromptAssetAdapter(params?: Readonly<{
  homedir?: () => string;
  happierHomeDir?: () => string;
}>): PromptAssetAdapter {
  return createSkillMdPromptAssetAdapter({
    assetTypeId: 'agy.skill',
    providerId: 'agy',
    title: 'Antigravity skills (.agent/.gemini/config)',
    description: 'SKILL.md bundles discovered from Antigravity CLI skill folders.',
    projectRootPath: ['.agent', 'skills'],
    projectRootDisplayPath: '.agent/skills',
    userRootPath: ['.gemini', 'config', 'skills'],
    userRootDisplayPath: '~/.gemini/config/skills',
    capabilities: {
      supportsCatalogInstall: true,
      supportsSymlinkInstall: true,
    },
  }, params);
}
