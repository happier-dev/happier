import type { RegistryKindV1 } from './registrySourcesV1.js';

/** One listing's kind in English, shared by the App's English catalog and pages the server draws. Copy only. */
export const REGISTRY_KIND_WORDS_EN: Readonly<Record<RegistryKindV1, string>> = {
  skill: 'Skill',
  mcpServer: 'MCP server',
  agent: 'Agent',
  plugin: 'Plugin',
  app: 'App',
  browserExtension: 'Browser extension',
  theme: 'Theme',
  pet: 'Pet',
  starter: 'Starter',
  designSystem: 'Design system',
  designTemplate: 'Design template',
  workflow: 'Workflow',
  asset: 'Asset pack',
  botTemplate: 'Bot template',
  prompt: 'Prompt',
  promptBundle: 'Prompt bundle',
  role: 'Role',
  launchProfile: 'Launch profile',
  board: 'Board',
  widget: 'Widget',
  approvalProfile: 'Approval profile',
  projectSetup: 'Project setup',
  crew: 'Crew',
};

/** A stored listing's English kind word; a kind this build does not know keeps its own name. */
export function registryKindWordEn(kind: string): string {
  return Object.hasOwn(REGISTRY_KIND_WORDS_EN, kind) ? REGISTRY_KIND_WORDS_EN[kind as RegistryKindV1] : kind;
}
