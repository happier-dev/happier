import type { TerminalHostAdapter, TerminalHostKind, TerminalHostPreference } from './_types';
import type { TerminalPromptSubmitVerificationPolicy } from '../../terminalHost/promptSubmitVerification';

import { createTmuxTerminalHostAdapter, isTmuxAvailable } from '../../tmux';
import {
  createZellijTerminalHostAdapter,
  prepareZellijSocketDir,
  resolveZellijRuntimeBinary,
  resolveZellijSocketDir,
} from '../../zellij';
import { createPtyTerminalHostAdapter } from '@/terminal/pty/hostAdapter';
import { createHerdrTerminalHostAdapter } from '@/integrations/herdr/adapter';
import { createHerdrCoreTerminalHostAdapter } from '@/integrations/herdrCore/adapter';
import { resolveHerdrCoreSocketPath } from '@/integrations/herdrCore/endpoint';
import { HERDR_ACTION_TIMEOUT_MS, HERDR_STARTUP_TIMEOUT_MS, resolveHerdrRuntimeBinary } from '@/integrations/herdr/runtimeBinary';
import { createAgentManagerTerminalHostAdapter } from '@/integrations/agentManager/adapter';
import { createAgentManagerClient, resolveAgentManagerRuntimeBinary } from '@/integrations/agentManager/client';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { createTerminalHostRegistry } from './registry';


type DefaultTerminalHostAdapterDependencies = Readonly<{
  isTmuxAvailable: typeof isTmuxAvailable;
  resolveZellijRuntimeBinary: typeof resolveZellijRuntimeBinary;
  prepareZellijSocketDir: typeof prepareZellijSocketDir;
  resolveZellijSocketDir: typeof resolveZellijSocketDir;
  createTmuxTerminalHostAdapter: typeof createTmuxTerminalHostAdapter;
  createZellijTerminalHostAdapter: typeof createZellijTerminalHostAdapter;
  createPtyTerminalHostAdapter: typeof createPtyTerminalHostAdapter;
  resolveHerdrRuntimeBinary: typeof resolveHerdrRuntimeBinary;
  createHerdrTerminalHostAdapter: typeof createHerdrTerminalHostAdapter;
}>;

export type DefaultTerminalHostAdapterInventory = Readonly<{
  adapters: Readonly<Partial<Record<TerminalHostAdapter['kind'], TerminalHostAdapter>>>;
  tmuxAvailable: boolean;
  zellijAvailable: boolean;
  zellijUnavailableMessage?: string;
}>;

export async function createDefaultTerminalHostAdapterInventory(params: Readonly<{
  happyHomeDir: string;
  preference: TerminalHostPreference | TerminalHostKind;
  forExistingAttachments?: boolean;
  herdrSessionName?: string;
  herdrSocketPath?: string;
  herdrBinary?: string;
  platform?: NodeJS.Platform;
  arch?: string;
  environment?: NodeJS.ProcessEnv;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
  dependencies?: DefaultTerminalHostAdapterDependencies;
}>): Promise<DefaultTerminalHostAdapterInventory> {
  const dependencies = params.dependencies ?? {
    isTmuxAvailable,
    resolveZellijRuntimeBinary,
    prepareZellijSocketDir,
    resolveZellijSocketDir,
    createTmuxTerminalHostAdapter,
    createZellijTerminalHostAdapter,
    createPtyTerminalHostAdapter,
    resolveHerdrRuntimeBinary,
    createHerdrTerminalHostAdapter,
  };
  const adapters: TerminalHostAdapter[] = [];
  const platform = params.platform ?? process.platform;
  const tmuxAvailable = platform === 'win32' ? false : await dependencies.isTmuxAvailable();
  if (tmuxAvailable) {
    adapters.push(dependencies.createTmuxTerminalHostAdapter({
      ...(params.promptSubmitVerification
        ? { promptSubmitVerification: params.promptSubmitVerification }
        : {}),
    }));
  }
  if (platform === 'win32') {
    adapters.push(dependencies.createPtyTerminalHostAdapter({
      ...(params.promptSubmitVerification
        ? { promptSubmitVerification: params.promptSubmitVerification }
        : {}),
    }));
  }

  if (tmuxAvailable && (params.preference === 'agent_manager' || params.forExistingAttachments)) {
    // The Machine's installation and row store must be consistent across launch and recovery.
    const environment = process.env;
    const binary = params.forExistingAttachments
      ? null
      : await resolveAgentManagerRuntimeBinary(environment);
    if (binary || params.forExistingAttachments) {
      adapters.push(createAgentManagerTerminalHostAdapter({
        client: createAgentManagerClient({
          binary: binary ?? (() => resolveAgentManagerRuntimeBinary(environment)),
          environment,
        }),
        ...(params.promptSubmitVerification ? { promptSubmitVerification: params.promptSubmitVerification } : {}),
      }));
    }
  }

  const shouldConfigureZellij = platform !== 'win32' || params.preference === 'zellij';
  const acquireZellij = params.preference === 'zellij' && !params.forExistingAttachments
    && !(platform === 'win32' && (params.arch ?? process.arch) === 'arm64');
  let zellijUnavailableMessage: string | undefined;
  if (shouldConfigureZellij) {
    try {
      const zellijBinary = await dependencies.resolveZellijRuntimeBinary(acquireZellij ? { acquire: true } : undefined);
      if (zellijBinary) {
        const socketDir = dependencies.resolveZellijSocketDir(params.happyHomeDir);
        await dependencies.prepareZellijSocketDir(socketDir);
        adapters.push(dependencies.createZellijTerminalHostAdapter({
          zellijBinary,
          socketDir,
          ...(params.promptSubmitVerification
            ? { promptSubmitVerification: params.promptSubmitVerification }
            : {}),
        }));
      }
    } catch (error) {
      zellijUnavailableMessage = error instanceof Error ? error.message : String(error);
    }
  }

  if (platform !== 'win32' && (params.preference === 'herdr_core' || params.forExistingAttachments)) {
    adapters.push(createHerdrCoreTerminalHostAdapter({
      socketPath: params.forExistingAttachments ? null : resolveHerdrCoreSocketPath({
        env: params.environment ?? sessionProcessEnvironment(),
        platform,
        cwd: sessionWorkingDirectory(),
      }),
      ...(params.promptSubmitVerification ? { promptSubmitVerification: params.promptSubmitVerification } : {}),
    }));
  }

  if (platform !== 'win32' && (params.preference === 'herdr' || params.forExistingAttachments)) {
    const herdrBinary = params.forExistingAttachments
      ? null
      : params.herdrBinary ?? await dependencies.resolveHerdrRuntimeBinary({ actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS });
    if (herdrBinary || params.forExistingAttachments) {
      adapters.push(dependencies.createHerdrTerminalHostAdapter({
        binary: herdrBinary
          ?? (() => dependencies.resolveHerdrRuntimeBinary({ actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS })),
        ...(params.herdrSessionName ? { sessionName: params.herdrSessionName } : {}),
        ...(params.herdrSocketPath ? { socketPath: params.herdrSocketPath } : {}),
        actionTimeoutMs: HERDR_ACTION_TIMEOUT_MS,
        startupTimeoutMs: HERDR_STARTUP_TIMEOUT_MS,
        ...(params.promptSubmitVerification
          ? { promptSubmitVerification: params.promptSubmitVerification }
          : {}),
      }));
    }
  }

  const registry = createTerminalHostRegistry(adapters);
  return {
    adapters: registry,
    tmuxAvailable,
    zellijAvailable: registry.zellij !== undefined,
    ...(zellijUnavailableMessage ? { zellijUnavailableMessage } : {}),
  };
}
