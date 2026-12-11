import { describe, expect, it } from 'vitest';

import { resolveAgentToolsDelivery } from './resolveAgentToolsDelivery';
import { readCatalogEntriesSnapshot } from '@/agent/catalog/registry';

describe('resolveAgentToolsDelivery', () => {
  it('reads the declared delivery for installed and bundled catalog entries', () => {
    const entries = readCatalogEntriesSnapshot();
    const external = { ...entries.codex!, id: 'com.acme.review/review', cliSubcommand: 'acme-review' };
    const bridge = {
      ...external,
      id: 'com.acme.bridge/bridge',
      toolDelivery: 'shell_bridge' as const,
    };
    const catalog = { catalogEntriesById: { ...entries, [external.id]: external, [bridge.id]: bridge } };
    expect(resolveAgentToolsDelivery(external.id, catalog)).toBe('native_mcp');
    expect(resolveAgentToolsDelivery('pi', catalog)).toBe('native_extension');
    expect(resolveAgentToolsDelivery(bridge.id, catalog)).toBe('shell_bridge');
  });

  it('fails closed when an entry has no declaration or no exact catalog entry', () => {
    // An Agent identity alone is not tool-delivery authority, even for a
    // familiar bundled id. The catalog fact is the only input to this resolver.
    const claude = readCatalogEntriesSnapshot().claude!;
    const catalog = { catalogEntriesById: { claude: { ...claude, toolDelivery: undefined } } };
    expect(resolveAgentToolsDelivery('claude', catalog)).toBe('unsupported');
    expect(resolveAgentToolsDelivery('customAcp', catalog)).toBe('unsupported');
    expect(resolveAgentToolsDelivery('custom-acp', catalog)).toBe('unsupported');
    expect(resolveAgentToolsDelivery('acp:review-bot', catalog)).toBe('unsupported');
  });

  it('uses the caller-owned catalog without falling back to the ambient generation', () => {
    const entries = readCatalogEntriesSnapshot();
    expect(resolveAgentToolsDelivery('pi', {
      catalogEntriesById: { pi: { ...entries.pi!, toolDelivery: 'native_mcp' } },
    })).toBe('native_mcp');
    expect(resolveAgentToolsDelivery('pi', { catalogEntriesById: {} })).toBe('unsupported');
  });
});
