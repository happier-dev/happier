import type { TerminalHostAdapter, TerminalHostHandle } from '@/integrations/terminalHost/_types';
import { resolveTerminalHostLaunchFailure, TerminalHostCreationError } from '@/integrations/terminalHost/errors';
import type { TerminalPromptSubmitVerificationPolicy } from '@/integrations/terminalHost/promptSubmitVerification';
import { createTmuxTerminalHostAdapter, TmuxUtilities } from '@/integrations/tmux';
import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';
import { requireJavaScriptRuntimeExecutable } from '@/runtime/js/requireJavaScriptRuntimeExecutable';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { createUnreadTerminalArtifactsCleanup, TERMINAL_ENV_PASSTHROUGH_KEYS, writeTerminalLaunchSpec } from '@/terminal/runtime/terminalLaunchSpec';
import { isBun } from '@/utils/runtime';

import { buildShellExecLine, type AgentManagerClient } from './client';

async function settle(operation: () => Promise<void>): Promise<unknown> {
  try {
    await operation();
    return null;
  } catch (error) {
    return error ?? new Error('cleanup failed');
  }
}

export function createAgentManagerTerminalHostAdapter(params: Readonly<{
  client: AgentManagerClient;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
}>): TerminalHostAdapter {
  // An agent-manager terminal is a tmux session on its private server: past creation, the tmux adapter does the work.
  const tmuxFor = (handle: TerminalHostHandle) => createTmuxTerminalHostAdapter({
    tmux: new TmuxUtilities(undefined, undefined, handle.socketPath),
    promptSubmitVerification: params.promptSubmitVerification,
  });

  async function closeAndConfirm(handle: TerminalHostHandle): Promise<void> {
    if (!handle.terminalId) throw new Error('agent-manager terminal host requires its terminal id');
    await params.client.closeTerminal(handle.terminalId);
    // Agent Manager can acknowledge close even when it could not inspect its tmux server.
    const liveness = await tmuxFor(handle).evaluateLiveness(handle);
    if (liveness.paneDead !== true || liveness.probeInconclusive) {
      throw new Error('agent-manager could not confirm the terminal stopped');
    }
  }

  return {
    kind: 'agent_manager',
    async createOrAttachHost(opts) {
      let runnerArgv: readonly string[];
      let discard: () => Promise<void>;
      if (opts.preparedLaunch) {
        ({ spawnArgv: runnerArgv, cleanupUnreadArtifacts: discard } = opts.preparedLaunch);
      } else {
        // agent-manager types a shell command. The private handoff supplies its environment.
        try {
          const [command, ...args] = opts.spawnArgv;
          if (!command) throw new Error('agent-manager terminal launch requires a command');
          const runtime = await requireJavaScriptRuntimeExecutable({
            isBunRuntime: isBun(),
            targetLabel: 'agent-manager terminal launch',
          });
          const launchSpecPath = await writeTerminalLaunchSpec({
            command,
            args,
            cwd: opts.workingDirectory,
            env: opts.spawnEnv,
            envPassthroughKeys: TERMINAL_ENV_PASSTHROUGH_KEYS,
          });
          discard = createUnreadTerminalArtifactsCleanup({ launchSpecPath });
          runnerArgv = [runtime, resolveCliRuntimeAssetPath('scripts', 'terminal_launch_spec_runner.cjs'), launchSpecPath];
        } catch (error) {
          throw new TerminalHostCreationError([error], {
            launchDisposition: 'not_started', cleanupIncomplete: error instanceof AggregateError,
          }, 'agent-manager launch preparation failed');
        }
      }

      let pane;
      try {
        pane = await params.client.createTerminal({ name: opts.label ?? opts.sessionName, directory: opts.workingDirectory });
      } catch (error) {
        const discardError = await settle(discard);
        const rowFailure = resolveTerminalHostLaunchFailure(error);
        throw new TerminalHostCreationError(discardError ? [error, discardError] : [error], {
          launchDisposition: 'not_started', cleanupIncomplete: rowFailure?.cleanupIncomplete === true || discardError !== null,
        }, 'agent-manager could not open a terminal');
      }

      const handle: TerminalHostHandle = {
        attachmentId: createTerminalAttachmentId(),
        kind: 'agent_manager',
        sessionName: pane.sessionName,
        paneId: pane.windowId,
        socketPath: pane.socketPath,
        terminalId: pane.terminalId,
        expectedCommandFragments: opts.spawnArgv[0] ? [opts.spawnArgv[0]] : [],
        attachMetadata: {
          attachStrategy: 'terminal_host',
          topology: 'exclusive',
          locality: 'same_machine',
          maxClients: null,
          requiresLocalAttachmentInfo: true,
          liveProbe: 'required',
        },
      };

      try {
        await params.client.runCommand(pane.terminalId, buildShellExecLine(runnerArgv));
      } catch (error) {
        const closeError = await settle(() => closeAndConfirm(handle));
        if (closeError !== null) {
          throw new TerminalHostCreationError([error, closeError], {
            launchDisposition: 'unconfirmed', cleanupIncomplete: true,
          }, 'agent-manager could not confirm the launch or stop its terminal');
        }
        const discardError = await settle(discard);
        throw new TerminalHostCreationError(discardError ? [error, discardError] : [error], {
          launchDisposition: 'stopped', cleanupIncomplete: discardError !== null,
        }, 'agent-manager did not accept the launch command');
      }
      return handle;
    },
    adoptExistingHost: (handle) => tmuxFor(handle).adoptExistingHost(handle),
    injectUserPrompt: (handle, input, writeBoundary) => tmuxFor(handle).injectUserPrompt(handle, input, writeBoundary),
    interruptTurn: (handle) => tmuxFor(handle).interruptTurn(handle),
    evaluateLiveness: (handle) => tmuxFor(handle).evaluateLiveness(handle),
    captureInputState: (handle) => tmuxFor(handle).captureInputState(handle),
    createControlPort: (handle) => tmuxFor(handle).createControlPort(handle),
    dispose: closeAndConfirm,
  };
}
