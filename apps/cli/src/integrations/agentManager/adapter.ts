import type { TerminalHostAdapter, TerminalHostHandle } from '@/integrations/terminalHost/_types';
import { resolveTerminalHostLaunchFailure, TerminalHostCreationError } from '@/integrations/terminalHost/errors';
import type { TerminalPromptSubmitVerificationPolicy } from '@/integrations/terminalHost/promptSubmitVerification';
import { createTmuxTerminalHostAdapter, TmuxUtilities } from '@/integrations/tmux';
import { resolveCliRuntimeAssetPath } from '@/runtime/assets/resolveCliRuntimeAssetPath';
import { requireJavaScriptRuntimeExecutable } from '@/runtime/js/requireJavaScriptRuntimeExecutable';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { createUnreadTerminalArtifactsCleanup, writeTerminalLaunchSpec } from '@/terminal/runtime/terminalLaunchSpec';
import { isBun } from '@/utils/runtime';

import { buildShellExecLine, type AgentManagerClient } from './client';

/** The runner keeps only the terminal identity of the agent-manager shell; the rest comes from Happier. */
const ENV_PASSTHROUGH_KEYS = ['TERM', 'COLORTERM', 'TERM_PROGRAM', 'TERM_PROGRAM_VERSION'];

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

  return {
    kind: 'agent_manager',
    async createOrAttachHost(opts) {
      // agent-manager cannot pass an environment to the shell it opens, so a runner carries it,
      // around a prepared launch's own runner too.
      const [command, ...args] = opts.preparedLaunch?.spawnArgv ?? opts.spawnArgv;
      if (!command) throw new Error('agent-manager terminal launch requires a command');
      let runnerArgv: readonly string[];
      let discard: () => Promise<void>;
      try {
        const runtime = await requireJavaScriptRuntimeExecutable({
          isBunRuntime: isBun(),
          targetLabel: 'agent-manager terminal launch',
        });
        const launchSpecPath = await writeTerminalLaunchSpec({
          command,
          args,
          cwd: opts.workingDirectory,
          env: opts.spawnEnv,
          envPassthroughKeys: ENV_PASSTHROUGH_KEYS,
        });
        discard = createUnreadTerminalArtifactsCleanup({
          launchSpecPath,
          ...(opts.preparedLaunch ? { cleanup: opts.preparedLaunch.cleanupUnreadArtifacts } : {}),
        });
        runnerArgv = [runtime, resolveCliRuntimeAssetPath('scripts', 'terminal_launch_spec_runner.cjs'), launchSpecPath];
      } catch (error) {
        throw new TerminalHostCreationError([error], {
          launchDisposition: 'not_started', cleanupIncomplete: false,
        }, 'agent-manager launch preparation failed');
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

      try {
        await params.client.runCommand(pane.terminalId, buildShellExecLine(runnerArgv));
      } catch (error) {
        // The line may have reached the shell already; closing the row is what stops it.
        const closeError = await settle(() => params.client.closeTerminal(pane.terminalId));
        const discardError = await settle(discard);
        const cleanupErrors = [closeError, discardError].filter((item) => item !== null);
        throw new TerminalHostCreationError([error, ...cleanupErrors], {
          launchDisposition: closeError === null ? 'stopped' : 'unconfirmed',
          cleanupIncomplete: cleanupErrors.length > 0,
        }, 'agent-manager did not accept the launch command');
      }

      return {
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
    },
    adoptExistingHost: (handle) => tmuxFor(handle).adoptExistingHost(handle),
    injectUserPrompt: (handle, input, writeBoundary) => tmuxFor(handle).injectUserPrompt(handle, input, writeBoundary),
    interruptTurn: (handle) => tmuxFor(handle).interruptTurn(handle),
    evaluateLiveness: (handle) => tmuxFor(handle).evaluateLiveness(handle),
    captureInputState: (handle) => tmuxFor(handle).captureInputState(handle),
    createControlPort: (handle) => tmuxFor(handle).createControlPort(handle),
    async dispose(handle) {
      if (!handle.terminalId) throw new Error('agent-manager terminal host requires its terminal id');
      await params.client.closeTerminal(handle.terminalId);
    },
  };
}
