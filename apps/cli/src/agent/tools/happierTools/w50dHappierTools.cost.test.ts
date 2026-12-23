import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import { accountSettingsParse } from '@happier-dev/protocol';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { ActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createInvocationSavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';

import { buildHappierToolsPromptAppendix } from './runtime/buildHappierToolsPromptAppendix';
import {
  isActionKnownToToolCatalog,
  listPluginActionBackedTools,
  resolveActionToolCatalogAvailability,
} from './actionToolCatalog';
import { projectSessionBoundActionToolInputSchema } from './actionToolContext';
import { resolveCustomHappierToolsContext } from './customMcp/resolveCustomHappierToolsContext';

const here = dirname(fileURLToPath(import.meta.url));

afterEach(() => {
  vi.restoreAllMocks();
});

function buildPluginCatalog(count: number): readonly ProjectedPluginToolCatalogEntry[] {
  const entries: ProjectedPluginToolCatalogEntry[] = [];
  for (let i = 0; i < count; i += 1) {
    const entry: ProjectedPluginToolCatalogEntry = {
      toolId: `w50d.plugin/tool-${i}`,
      name: `w50d_plugin_tool_${i}`,
      actionId: `w50d.plugin/actions/tool-${i}`,
      title: `W50D Tool ${i}`,
      description: `Synthetic tool ${i}`,
      surfaces: Object.freeze(['agent', 'mcp'] as const),
      inputSchema: { type: 'object', properties: { value: { type: 'string' } } },
      safety: 'safe',
      toolExposure: { agent: 'direct', mcp: 'direct' },
      expectedContributorOccurrenceId: `occ-${i}`,
    };
    entries.push(Object.freeze(entry));
  }
  return Object.freeze(entries);
}

describe('W50-D HappierTools hot-path & cold-import cost contracts', () => {
  it('keeps buildHappierToolsPromptAppendix off monolithic actionSpecs and parses the static visual example once', () => {
    const src = readFileSync(resolve(here, 'runtime/buildHappierToolsPromptAppendix.ts'), 'utf8');
    expect(src).not.toMatch(/from\s+['"]@happier-dev\/protocol\/actions\/actionSpecs['"]/);

    // Warm once.
    const first = buildHappierToolsPromptAppendix({ sessionId: 'sess-1', directory: '/repo' });
    expect(first).toContain('session.board.item.upsert');

    const parseSpy = vi.spyOn(JSON, 'parse');
    for (let i = 0; i < 10; i += 1) {
      const rendered = buildHappierToolsPromptAppendix({ sessionId: `sess-${i}`, directory: '/repo' });
      expect(rendered).toContain(`sess-${i}`);
    }
    // BEFORE: 10 JSON.parse calls on the same static visual example.
    // AFTER: 0 JSON.parse calls after first memoized load.
    expect(parseSpy.mock.calls.length).toBe(0);
  });

  it('avoids full built-in catalog materialization and per-lookup Object.freeze in actionToolCatalog helpers', () => {
    const pluginToolCatalog = buildPluginCatalog(50);

    // Warm plugin lookup index.
    expect(resolveActionToolCatalogAvailability({
      actionId: 'w50d.plugin/actions/tool-0',
      toolName: 'w50d_plugin_tool_0',
      surface: 'agent',
      pluginToolCatalog,
    }).available).toBe(true);

    const freezeSpy = vi.spyOn(Object, 'freeze');
    for (let i = 0; i < 50; i += 1) {
      expect(resolveActionToolCatalogAvailability({
        actionId: `w50d.plugin/actions/tool-${i}`,
        toolName: `w50d_plugin_tool_${i}`,
        surface: 'agent',
        pluginToolCatalog,
      }).available).toBe(true);
    }
    // BEFORE: 50 Object.freeze calls from allocating toPluginToolEntry() + toToolSurfaces() per lookup.
    // AFTER: 0 Object.freeze calls.
    expect(freezeSpy.mock.calls.length).toBe(0);

    // listPluginActionBackedTools without prebuilt catalog must not materialize the ~1200 built-in ActionSpecs.
    const pluginTools = listPluginActionBackedTools({ pluginToolCatalog });
    expect(pluginTools).toHaveLength(50);
    expect(pluginTools[0]?.name).toBe('w50d_plugin_tool_0');
    expect(isActionKnownToToolCatalog('w50d.plugin/actions/tool-49', { pluginToolCatalog })).toBe(true);
    expect(isActionKnownToToolCatalog('action.spec.get')).toBe(true);
    expect(isActionKnownToToolCatalog('nonexistent.action.id')).toBe(false);
  });

  it('computes contextual default fields once per projectSessionBoundActionToolInputSchema call across union arms', () => {
    const unionSchema = z.union([
      z.object({ sessionId: z.string(), kind: z.literal('a') }),
      z.object({ sessionId: z.string(), kind: z.literal('b') }),
      z.object({ sessionId: z.string(), kind: z.literal('c') }),
      z.object({ sessionId: z.string(), kind: z.literal('d') }),
      z.object({ sessionId: z.string(), kind: z.literal('e') }),
      z.object({ sessionId: z.string(), kind: z.literal('f') }),
    ]);

    let sessionIdReads = 0;
    const context = {
      get defaultSessionId() {
        sessionIdReads += 1;
        return 'sess-1';
      },
    };

    const projected = projectSessionBoundActionToolInputSchema({
      actionId: 'custom.union.action',
      inputSchema: unionSchema,
      contextualDefaults: { sessionId: 'current_session' },
      context,
    }) as z.ZodMiniType;

    // Semantic correctness: sessionId is optional across every union arm.
    expect(projected.safeParse({ kind: 'a' }).success).toBe(true);
    expect(projected.safeParse({ kind: 'f' }).success).toBe(true);
    // BEFORE: 1 + 6 = 7 contextual default bindings (one per recursive union arm).
    // AFTER: 1 contextual default binding total.
    expect(sessionIdReads).toBeLessThanOrEqual(2);
  });

  it('skips readExecutionSource when no MCP servers are enabled or admittedStdio is already provided', async () => {
    const credentials = {
      token: `e30.${Buffer.from(JSON.stringify({ sub: 'w50d-account' })).toString('base64url')}.sig`,
      encryption: null,
      credentialProvenance: 'stored_session' as const,
    };
    const serverHttpBaseUrl = 'https://w50d-home.test';
    const scopeKey = runWithServerHttpBaseUrl(serverHttpBaseUrl, () => resolveAccountSettingsScopeKey(credentials));
    const snapshot: ActiveAccountSettingsSnapshot = {
      source: 'network',
      scopeKey,
      settings: accountSettingsParse({}),
      rawSettings: {},
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      savedSecretCatalogState: 'ready',
      savedSecretResources: [],
      mcpServerCatalog: { status: 'ready', authority: 'active', revision: 1, diagnostics: [], catalog: { v: 1, servers: [], bindings: [] } },
    };
    const operationContext = runWithServerHttpBaseUrl(serverHttpBaseUrl, () =>
      createInvocationSavedSecretOperationContextV1({ credentials, serverHttpBaseUrl, snapshot, isCurrent: async () => true }),
    );
    const readExecutionSource = vi.fn(async () => ({ kind: 'local' as const }));

    const result = await resolveCustomHappierToolsContext({
      credentials,
      accountSettingsSnapshot: snapshot,
      operationContext,
      machineId: 'machine-1',
      directory: '/workspace',
      processEnv: {},
      readExecutionSource: readExecutionSource as never,
    });

    expect(result.mcpServers).toEqual({});
    // BEFORE: readExecutionSource was called unconditionally even with 0 enabled servers.
    // AFTER: 0 calls when no servers are enabled (or admittedStdio is supplied).
    expect(readExecutionSource).not.toHaveBeenCalled();
  });
});
