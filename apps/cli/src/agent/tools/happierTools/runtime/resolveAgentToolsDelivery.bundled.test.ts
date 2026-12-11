import { describe, expect, it } from 'vitest';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { resolveAgentToolsDelivery } from './resolveAgentToolsDelivery';

describe('resolveAgentToolsDelivery (bundled catalog)', () => {
  it('resolves Antigravity native MCP delivery from the current bundled catalog', () => {
    const catalog = readAgentCatalogSnapshot({ agentId: 'antigravity' });
    expect(resolveAgentToolsDelivery('antigravity', catalog)).toBe('native_mcp');
  });
});
