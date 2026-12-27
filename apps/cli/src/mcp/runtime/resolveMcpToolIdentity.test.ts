import { expect, it } from 'vitest';

import { McpServerCatalogV1Schema } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { isOwnMcpToolCall, McpToolApprovalSettingsSchema, projectMcpToolApprovalSettings, resolveMcpToolIdentity } from './resolveMcpToolIdentity';

it('counts a call as own work only for a known turn or App click of the servers\' Account', () => {
  const persona = { serverId: 'home', sessionId: 'session' };
  const turnOf = (accountId: string) => ({ actionRequestAttributionV1: { requestRef: 'input', persona, origin: null, requester: { serverId: 'home', accountId } } });
  expect(isOwnMcpToolCall({ accountId: 'owner', turn: turnOf('owner') })).toBe(true);
  expect(isOwnMcpToolCall({ accountId: 'owner', turn: {} })).toBe(true);
  expect(isOwnMcpToolCall({ accountId: 'owner', turn: turnOf('guest') })).toBe(false);
  expect(isOwnMcpToolCall({ accountId: 'owner', turn: null })).toBe(false);
  expect(isOwnMcpToolCall({ accountId: null, turn: {} })).toBe(false);
  expect(isOwnMcpToolCall({ accountId: 'owner', turn: undefined, requesterAccountId: 'owner' })).toBe(true);
  expect(isOwnMcpToolCall({ accountId: 'owner', turn: undefined, requesterAccountId: 'guest' })).toBe(false);
});

it('asks again once the running server no longer says that a tool only reads', () => {
  const context = { catalog: null, mcpServerIdentities: { journal: { serverId: 'journal', serverTitle: 'journal' } },
    admittedApprovalSettings: McpToolApprovalSettingsSchema.parse({ journal: { policy: { default: 'allow_read_only', overrides: {} },
      tools: [{ name: 'target', annotations: { readOnlyHint: true } }] } }) };
  const approval = (permissionMode: 'default' | 'read-only', selectedTool?: { server: string; tool: string; annotations?: { readOnlyHint: boolean } }) =>
    resolveMcpToolIdentity({ toolName: 'mcp__journal__target', permissionMode, context, selectedTool })?.decision.approval;
  const now = { server: 'journal', tool: 'target' };

  expect(approval('default', now)).toBe('ask');
  expect(approval('read-only', now)).toBe('deny');
  expect(approval('read-only', { ...now, annotations: { readOnlyHint: true } })).toBe('allow');
  // Before anything has asked the server, its saved answer is all there is.
  expect(approval('read-only')).toBe('allow');
});

it('projects only a known tool and keeps the decision of the whole server policy', () => {
  const tool = (name: string) => ({ name, title: `Title ${name}`, tokens: 24, annotations: { readOnlyHint: true } });
  const catalog = McpServerCatalogV1Schema.parse({ v: 1, bindings: [], servers: [{
    id: 'journal', name: 'journal', transport: 'http', remote: { url: 'https://tools.example.test/mcp', headers: {} }, env: {},
    tools: { default: 'allow_read_only', overrides: { target: 'ask', sibling: 'off' } },
    toolsSnapshot: { checkedAt: 1, machineId: 'machine', tools: ['target', 'sibling', 'extra'].map(tool) },
    createdAt: 1, updatedAt: 1,
  }] });
  const snapshot: Parameters<typeof projectMcpToolApprovalSettings>[0] = {
    status: 'ready', authority: 'active', revision: 1, catalog, diagnostics: [],
  };
  const identities = { journal: { serverId: 'journal', serverTitle: 'journal' } };
  const decide = (admittedApprovalSettings: ReturnType<typeof projectMcpToolApprovalSettings>, name: string) =>
    resolveMcpToolIdentity({ toolName: `mcp__journal__${name}`, permissionMode: 'default',
      context: { catalog: null, mcpServerIdentities: identities, admittedApprovalSettings } });
  const whole = projectMcpToolApprovalSettings(snapshot, identities);
  expect(whole.journal?.tools).toHaveLength(3);

  for (const name of ['target', 'sibling', 'extra', 'unlisted']) {
    const exact = McpToolApprovalSettingsSchema.parse(projectMcpToolApprovalSettings(snapshot, identities, name));
    expect(exact.journal?.tools.map(row => row.name)).toEqual(name === 'unlisted' ? [] : [name]);
    expect(Object.keys(exact.journal?.policy?.overrides ?? {})).toEqual(['target', 'sibling'].filter(key => key === name));
    expect(decide(whole, name)).not.toBeNull();
    expect(decide(exact, name)).toEqual(decide(whole, name));
  }
});
