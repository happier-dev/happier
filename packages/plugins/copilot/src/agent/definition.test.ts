import { describe, expect, it } from 'vitest';

import { AGENT_DEFINITION } from './definition.js';

import { PLUGIN_MANIFEST } from '../manifest.js';

describe('Copilot Agent definition', () => {
  it('advertises that confirmed Session Stop ends native helpers and background commands', () => {
    expect(PLUGIN_MANIFEST.contributes.agents[0]?.capabilities.sessions.stopScope).toEqual({
      smallHelpers: 'ends',
      backgroundCommands: 'ends',
    });
  });
  it('allows an explicit native custom model outside the default Copilot catalog', () => {
    expect(AGENT_DEFINITION.modelConfig.supportsFreeform).toBe(true);
  });
  it('advertises the MCP delivery path used by its ACP runtime', () => {
    expect(AGENT_DEFINITION.core.tools).toEqual({
      delivery: 'native_mcp',
      support: 'experimental',
    });
  });

  it('does not project a catalog-runtime hook after its retired metadata is removed', () => {
    expect(AGENT_DEFINITION.runtimeContributions?.agentCatalogEntry).toBeUndefined();
  });
});
