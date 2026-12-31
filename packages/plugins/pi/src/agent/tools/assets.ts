import { join } from 'node:path';

import type { AgentSessionMcpLaunchConfig, AgentSessionNativeToolBridgeConfig, AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { createSecureTempDirectorySync, writeAtomicTextFile } from '@happier-dev/plugin-sdk/fs';

import { buildPiToolsForPermissionMode } from '../runtime/rpc/permissions.js';
import type { PiNativeTurnFork } from '../runtime/rpc/turnFork.js';
import { buildPiHappierToolsExtensionSource } from './extensionSource.js';

export type PreparedPiHappierToolsExtension = Readonly<{
  extensionPath: string;
  configPath: string;
  toolNames: readonly string[];
  nativeToolSelection: readonly string[] | null;
  nativeToolSelectionAwaitsStart: boolean;
  setNativeToolSelection?(tools: readonly string[] | null): Promise<void>;
  confirmNativeToolSelection?(): void;
  dispose(): Promise<void>;
}>;

export async function preparePiHappierToolsExtension(params: Readonly<{
  permissionMode?: string;
  perTurnNativeTools?: boolean;
  mcpServers?: Readonly<Record<string, AgentSessionMcpLaunchConfig>>;
  mcpServersStrictMode?: AgentSessionOpenRequest['mcpServersStrictMode'];
  mcpToolPolicy?: AgentSessionOpenRequest['mcpToolPolicy'];
  nativeTurnFork?: PiNativeTurnFork;
}> & (Readonly<{ config: AgentSessionNativeToolBridgeConfig; directory?: never }>
  | Readonly<{ config?: never; directory: string }>)): Promise<PreparedPiHappierToolsExtension> {
  const config = params.config ?? { v: 1, directory: params.directory, systemPrompt: '', tools: [] };
  let nativeToolSelection = { tools: buildPiToolsForPermissionMode(params.permissionMode), awaitsStart: false };
  const directory = createSecureTempDirectorySync({ prefix: 'happier-pi-tools' });
  const extensionPath = join(directory.path, 'happier-pi-tools-bridge.mjs');
  const configPath = join(directory.path, 'config.json');
  try {
    await writeAtomicTextFile({
      path: extensionPath,
      contents: buildPiHappierToolsExtensionSource(),
      mode: 0o600,
    });
    const writeConfig = async (nativeTools: readonly string[] | null) => {
      await writeAtomicTextFile({
        path: configPath,
        mode: 0o600,
        contents: `${JSON.stringify({ ...config, nativeTools, mcpServers: params.mcpServers ?? {},
          ...(params.perTurnNativeTools ? { perTurnNativeTools: true } : {}),
          ...(params.nativeTurnFork ? { nativeTurnFork: params.nativeTurnFork } : {}),
          ...(params.mcpServersStrictMode !== undefined ? { mcpServersStrictMode: params.mcpServersStrictMode } : {}),
          ...(params.mcpToolPolicy ? { mcpToolPolicy: params.mcpToolPolicy } : {}) })}\n`,
      });
    };
    await writeConfig(nativeToolSelection.tools);
    return Object.freeze({
      extensionPath,
      configPath,
      toolNames: Object.freeze(config.tools.map((tool) => tool.name)),
      get nativeToolSelection() { return nativeToolSelection.tools; },
      get nativeToolSelectionAwaitsStart() { return nativeToolSelection.awaitsStart; },
      ...(params.perTurnNativeTools ? {
        async setNativeToolSelection(tools: readonly string[] | null) {
          await writeConfig(tools);
          // The extension applies the file in before_agent_start, which may never run for this input.
          nativeToolSelection = { tools, awaitsStart: tools !== null };
        },
        confirmNativeToolSelection() {
          nativeToolSelection = { ...nativeToolSelection, awaitsStart: false };
        },
      } : {}),
      async dispose() {
        directory.cleanup();
      },
    });
  } catch (error) {
    directory.cleanup();
    throw error;
  }
}
