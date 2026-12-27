import { describe, expect, it, vi } from 'vitest';
import * as actionCatalog from '@happier-dev/protocol/actions/actionCatalog';

const { transportHook } = vi.hoisted(() => ({
  transportHook: { onCall: null as null | (() => void), waitForSettings: null as null | Promise<void> },
}));

vi.mock('@/mcp/runtime/mcpExecutionSource', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/mcp/runtime/mcpExecutionSource')>();
  return {
    ...actual,
    readMcpExecutionSource: async () => ({ kind: 'local' as const }),
  };
});

vi.mock('./mcp/loadFreshMcpAccountSettingsContext', () => ({
  loadFreshMcpAccountSettingsContext: async () => {
    await transportHook.waitForSettings;
    return {
      source: 'network' as const,
      settings: {} as never,
      settingsVersion: 1,
      loadedAtMs: Date.now(),
      settingsSecretsReadKeys: [],
      whenRefreshed: null,
      scopeKey: 'test-scope',
      mcpServerCatalog: { status: 'ready' as const, authority: 'active' as const, revision: 1, catalog: { v: 1 as const, servers: [], bindings: [] }, diagnostics: [] },
      operationContext: { isCurrent: async () => true },
    };
  },
}));

vi.mock('@/session/services/resolveSessionTransportContext', () => ({
  resolveSessionTransportContext: async () => {
    transportHook.onCall?.();
    return { ok: false as const, code: 'session_not_found' as const };
  },
}));

import { bindSessionToolActions } from '@/mcp/runtime/sessionToolActions';
import { connectAccountToolScript, listAccountTools } from './toolsAccount';
import type { SessionMcpCustomToolsBridge } from '@/mcp/runtime/sessionMcpToolsBridge';

describe('toolsAccount & sessionToolActions cost contracts (CM-B7)', () => {
  it('runs listBuiltInHappierTools and listResolvedCustomHappierTools in parallel in listAccountTools', async () => {
    let releaseBuiltIn!: () => void;
    const builtInGate = new Promise<void>(resolve => { releaseBuiltIn = resolve; });
    let customStarted = false;

    const pending = listAccountTools(
      { sessionId: null, directory: '/tmp', surface: 'cli', json: true },
      {
        readCredentials: async () => ({
          token: 'tok',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        }),
        initializeBackendApiContext: async () => ({
          api: {
            getServerFeaturesSnapshot: async () => ({ status: 'ready', features: { features: {}, capabilities: {} } }),
          } as never,
          machineId: 'machine-1',
        }),
        bootstrapAccountSettingsContext: async () => ({
          source: 'network',
          settings: {} as never,
          settingsVersion: 1,
          loadedAtMs: Date.now(),
          settingsSecretsReadKeys: [],
          whenRefreshed: null,
        }),
        resolveCustomHappierToolsContext: async () => ({
          mcpServers: {},
          warnings: [],
          cleanup: () => undefined,
          sanitizeDiagnosticText: (value) => value,
          createDiagnosticStreamingSanitizer: () => ({
            push: (chunk) => String(chunk),
            flush: () => '',
            pushBytes: (chunk) => chunk,
            flushBytes: () => new Uint8Array(),
          }),
        }),
        listBuiltInHappierTools: async () => {
          await builtInGate;
          return [];
        },
        listResolvedCustomHappierTools: async () => {
          customStarted = true;
          return { tools: [], warnings: [] };
        },
      },
    );

    for (let i = 0; i < 20 && !customStarted; i += 1) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    expect(customStarted).toBe(true);
    releaseBuiltIn();
    const res = await pending;
    expect(res).toEqual({ builtInTools: [], customTools: [], warnings: [] });
  });

  it('looks up a script Session while settings load and skips tool setup if the Session is missing', async () => {
    let releaseSettings!: () => void;
    transportHook.waitForSettings = new Promise<void>(resolve => { releaseSettings = resolve; });
    const readFeatures = vi.fn(async () => ({
      status: 'ready' as const,
      features: { features: { sessions: { codeMode: { enabled: true } } }, capabilities: {} },
    }));
    const resolveCustomHappierToolsContext = vi.fn(async () => { throw new Error('unexpected tool setup'); });
    let transportStarted = false;
    transportHook.onCall = () => { transportStarted = true; };
    const pending = connectAccountToolScript(
      { sessionId: 'sess-123', directory: '/tmp', json: true },
      new AbortController().signal,
      {
        readCredentials: async () => ({
          token: 'tok',
          encryption: { type: 'legacy', secret: new Uint8Array(32) },
        }),
        initializeBackendApiContext: async () => ({
          api: { getServerFeaturesSnapshot: readFeatures } as never,
          machineId: 'machine-1',
        }),
        resolveCustomHappierToolsContext,
      },
    );
    void pending.catch(() => {});
    try {
      await vi.waitFor(() => expect(transportStarted).toBe(true));
      await expect(pending).rejects.toMatchObject({ code: 'session_not_found' });
      expect(readFeatures).toHaveBeenCalledTimes(1);
      expect(resolveCustomHappierToolsContext).not.toHaveBeenCalled();
    } finally {
      releaseSettings();
      transportHook.waitForSettings = null;
      transportHook.onCall = null;
    }
  });

  it('reuses cached actionSearchText for host ActionSpecs in sessionToolsSearch', async () => {
    const bridge: SessionMcpCustomToolsBridge = {
      list: async () => ({ tools: [], warnings: [] }),
      call: async () => ({ ok: true, result: { content: [] } }),
    };

    const actions = bindSessionToolActions({
      bridge,
      sessionId: 'sess-1',
      execute: async () => ({
        ok: true,
        result: {
          actionSpecs: [
            {
              id: 'session.title.set',
              title: 'Set session title',
              description: 'Change title',
              safety: 'safe',
              placements: [],
              slash: null,
              bindings: null,
              examples: null,
              surfaces: { ui_button: true, ui_slash_command: true, voice_tool: true, voice_action_block: true, session_control_cli: true, mcp: true },
              inputHints: null,
            },
          ],
        },
      }),
    });

    const spy = vi.spyOn(actionCatalog, 'actionSearchText');
    try {
      const first = await actions.sessionToolsSearch({ query: 'title' }, { signal: undefined });
      expect(first).toMatchObject({ tools: [{ id: 'session.title.set' }] });
      const second = await actions.sessionToolsSearch({ query: 'title' }, { signal: undefined });
      expect(second).toMatchObject({ tools: [{ id: 'session.title.set' }] });
      // Known host ActionSpec reuses cached searchText from actionCatalog instead of calling actionSearchText per call.
      expect(spy).toHaveBeenCalledTimes(0);
    } finally {
      spy.mockRestore();
    }
  });
});
