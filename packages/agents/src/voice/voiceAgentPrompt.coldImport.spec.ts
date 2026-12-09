import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { VOICE_ACTION_FUNCTION_NAME } from '@happier-dev/protocol/voice/actions';

import {
  buildLocalVoiceAgentSystemPrompt,
  buildVoiceClientToolAgentPrompt,
} from './voiceAgentPrompt.js';

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const PROMPT_ENTRY_URL = new URL('./voiceAgentPrompt.ts', import.meta.url).href;

describe('voiceAgentPrompt cold-import cost contract', () => {
  it('imports voiceAgentPrompt and builds non-catalog/MCP prompts without loading actionSpecs or voice/actions, then lazily loads them on demand', () => {
    const code = [
      'import { registerHooks } from "node:module";',
      'const loaded = [];',
      'registerHooks({ resolve(specifier, context, nextResolve) { const res = nextResolve(specifier, context); if (res.url?.startsWith("file://")) loaded.push(res.url); return res; } });',
      `const mod = await import(${JSON.stringify(PROMPT_ENTRY_URL)});`,
      'const snap = () => ({',
      '  loadedActionSpecs: loaded.some(u => u.endsWith("/actionSpecs.ts") || u.endsWith("/actionSpecs.js")),',
      '  loadedSyncFamilies: loaded.some(u => u.includes("actionSpecFamilies.generated.")),',
      '  loadedVoiceActions: loaded.some(u => u.endsWith("/voice/actions.ts") || u.endsWith("/voice/actions.js")),',
      '});',
      'const afterImport = snap();',
      'const startupPlan = mod.buildGlobalVoiceAgentStartupInstructionsPlanV1();',
      'const basePrompt = mod.buildVoiceAgentBasePrompt();',
      'const mcpPrompt = mod.buildLocalVoiceAgentSystemPrompt({ actionTransport: "mcp" });',
      'const afterLightCalls = snap();',
      'const nativePrompt = mod.buildLocalVoiceAgentSystemPrompt();',
      'const clientPrompt = mod.buildVoiceClientToolAgentPrompt();',
      'const afterCatalogCalls = snap();',
      'console.log(JSON.stringify({',
      '  afterImport,',
      '  afterLightCalls,',
      '  afterCatalogCalls,',
      '  startupBlocks: startupPlan.blocks.length,',
      '  baseHasCore: basePrompt.includes("Core behavior:"),',
      '  mcpHasActionExecute: mcpPrompt.includes("action_execute"),',
      '  nativeHasFunction: nativePrompt.includes("happier_voice_action"),',
      '  nativeHasAvailableActions: nativePrompt.includes("Available actions:"),',
      '  clientHasTools: clientPrompt.includes("Tools:"),',
      '}));',
    ].join('\n');

    const output = execFileSync(
      process.execPath,
      ['--conditions=happier-source', '--import', 'tsx', '--input-type=module', '-e', code],
      { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 16 << 20 },
    );
    const report = JSON.parse(output.trim().split('\n').at(-1)!) as Record<string, unknown>;
    expect(report).toEqual({
      afterImport: {
        loadedActionSpecs: false,
        loadedSyncFamilies: false,
        loadedVoiceActions: false,
      },
      afterLightCalls: {
        loadedActionSpecs: false,
        loadedSyncFamilies: false,
        loadedVoiceActions: false,
      },
      afterCatalogCalls: {
        loadedActionSpecs: true,
        loadedSyncFamilies: true,
        loadedVoiceActions: true,
      },
      startupBlocks: 4,
      baseHasCore: true,
      mcpHasActionExecute: true,
      nativeHasFunction: true,
      nativeHasAvailableActions: true,
      clientHasTools: true,
    });
  }, 60_000);

  it('preserves parity with canonical VOICE_ACTION_FUNCTION_NAME and voice action catalog', () => {
    const nativePrompt = buildLocalVoiceAgentSystemPrompt();
    expect(nativePrompt).toContain(`native ${VOICE_ACTION_FUNCTION_NAME} function`);
    expect(nativePrompt).toContain('Available actions:');

    const clientPrompt = buildVoiceClientToolAgentPrompt();
    expect(clientPrompt).toContain('Tools:');
  });
});
