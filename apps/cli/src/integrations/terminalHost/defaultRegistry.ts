import { configuration } from '@/configuration';
import { createTmuxTerminalHostAdapter } from '@/integrations/tmux';
import {
  createZellijTerminalHostAdapter,
  DEFAULT_ZELLIJ_STARTUP_ACTION_TIMEOUT_MS,
  type ZellijLaunchStrategy,
} from '@/integrations/zellij/adapter';
import { resolveZellijRuntimeBinary } from '@/integrations/zellij/runtimeBinary';
import { createHerdrTerminalHostAdapter } from '@/integrations/herdr/adapter';
import { resolveHerdrRuntimeBinary } from '@/integrations/herdr/runtimeBinary';
import { createAgentManagerTerminalHostAdapter } from '@/integrations/agentManager/adapter';
import { AGENT_MANAGER_INSTALLATION_REQUIRED, createAgentManagerClient, resolveAgentManagerRuntimeBinary } from '@/integrations/agentManager/client';
import { createHerdrCoreTerminalHostAdapter } from '@/integrations/herdrCore/adapter';
import { resolveHerdrCoreSocketPath } from '@/integrations/herdrCore/endpoint';
import type { TerminalPromptSubmitVerificationPolicy } from './promptSubmitVerification';
import type { TerminalHostAdapter, TerminalHostPreference } from './_types';

import { createTerminalHostRegistry, type TerminalHostRegistry } from './registry';

export function resolveDefaultTerminalHostStartupTimeoutMs(): number {
  return Math.max(configuration.claudeUnifiedTerminalHostActionTimeoutMs, DEFAULT_ZELLIJ_STARTUP_ACTION_TIMEOUT_MS);
}

/** Explicit hosts that need no other host's runtime skip probing tmux, zellij and Herdr binaries. */
export function usesDefaultTerminalHostDiscovery(preference: TerminalHostPreference | undefined): boolean {
  return preference !== 'agent_manager' && preference !== 'herdr_core';
}

export async function createDefaultTerminalHostRegistry(options: Readonly<{
  preference?: TerminalHostPreference;
  /** Recorded terminals can be controlled without admitting a new runtime. */
  forExistingAttachments?: boolean;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
  zellijBinary?: string | null;
  zellijDefaultShell?: string;
  zellijLaunchStrategy?: ZellijLaunchStrategy;
  herdrSessionName?: string;
  herdrSocketPath?: string;
  windowsConsoleAdapter?: TerminalHostAdapter | null;
}> = {}): Promise<TerminalHostRegistry> {
  const discoverDefaultHosts = options.forExistingAttachments || usesDefaultTerminalHostDiscovery(options.preference);
  const configuredZellijBinary = discoverDefaultHosts ? options.zellijBinary : null;
  const zellijBinary = configuredZellijBinary === undefined
    ? await resolveZellijRuntimeBinary().catch(() => null)
    : configuredZellijBinary;
  const herdrBinary = discoverDefaultHosts && !options.forExistingAttachments
    ? await resolveHerdrRuntimeBinary({ actionTimeoutMs: configuration.claudeUnifiedTerminalHostActionTimeoutMs })
    : null;
  const actionTimeoutMs = configuration.claudeUnifiedTerminalHostActionTimeoutMs;
  const resolveAgentManagerBinary = () => resolveAgentManagerRuntimeBinary({ actionTimeoutMs });
  const agentManagerBinary = process.platform === 'win32' ? null
    : options.forExistingAttachments ? async () => {
      const binary = await resolveAgentManagerBinary();
      if (!binary) throw new Error(AGENT_MANAGER_INSTALLATION_REQUIRED);
      return binary;
    }
    : options.preference === 'agent_manager' ? await resolveAgentManagerBinary() : null;
  return createTerminalHostRegistry([
    ...(options.windowsConsoleAdapter ? [options.windowsConsoleAdapter] : []),
    ...(agentManagerBinary
      ? [createAgentManagerTerminalHostAdapter({
        client: createAgentManagerClient({
          binary: agentManagerBinary,
          actionTimeoutMs,
        }),
        promptSubmitVerification: options.promptSubmitVerification,
      })]
      : []),
    createTmuxTerminalHostAdapter({ promptSubmitVerification: options.promptSubmitVerification }),
    ...(zellijBinary
      ? [
        createZellijTerminalHostAdapter({
          zellijBinary,
          happyHomeDir: configuration.happyHomeDir,
          promptSubmitVerification: options.promptSubmitVerification,
          defaultShell: options.zellijDefaultShell,
          launchStrategy: options.zellijLaunchStrategy,
          actionTimeoutMs: configuration.claudeUnifiedTerminalHostActionTimeoutMs,
          startupActionTimeoutMs: resolveDefaultTerminalHostStartupTimeoutMs(),
        }),
      ]
      : []),
    ...(herdrBinary || options.forExistingAttachments
      ? [createHerdrTerminalHostAdapter({
        binary: herdrBinary,
        sessionName: options.herdrSessionName,
        socketPath: options.herdrSocketPath,
        promptSubmitVerification: options.promptSubmitVerification,
        actionTimeoutMs: configuration.claudeUnifiedTerminalHostActionTimeoutMs,
        startupTimeoutMs: resolveDefaultTerminalHostStartupTimeoutMs(),
      })]
      : []),
    // herdr-core is never started from here: with no running core the adapter fails closed at
    // launch, and a recorded attachment is reached through the socket it carries.
    ...(process.platform === 'win32'
      ? []
      : [createHerdrCoreTerminalHostAdapter({
        socketPath: resolveHerdrCoreSocketPath(),
        promptSubmitVerification: options.promptSubmitVerification,
        actionTimeoutMs: configuration.claudeUnifiedTerminalHostActionTimeoutMs,
      })]),
  ]);
}
