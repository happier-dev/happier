import { buildPosixShellCommand } from '@happier-dev/agents/process/shellCommand';
import { readAgentManagerTerminalIdentity } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import type { TerminalHostAdapter, TerminalHostHandle } from '@/integrations/terminal/host/_types';
import {
  assertTerminalPreambleTransport, resolveTerminalHostCreationFailure, TerminalHostCreationError,
  TerminalPreambleTransportUnsupportedError,
} from '@/integrations/terminal/host/errors';
import type { TerminalPromptSubmitVerificationPolicy } from '@/integrations/terminalHost/promptSubmitVerification';
import { createTmuxTerminalHostAdapter, TmuxUtilities } from '@/integrations/tmux';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import {
  createTerminalLaunchSpec, discardFailedTerminalLaunch, TERMINAL_ENV_PASSTHROUGH_KEYS, type TerminalLaunchSpec,
} from '@/terminal/host/launchSpec';

import type { AgentManagerClient } from './client';

export function createAgentManagerTerminalHostAdapter(params: Readonly<{
  client: AgentManagerClient;
  promptSubmitVerification?: TerminalPromptSubmitVerificationPolicy;
}>): TerminalHostAdapter {
  const tmuxFor = (handle: TerminalHostHandle) => {
    const identity = readAgentManagerTerminalIdentity(handle);
    if (!identity) throw new Error('Agent Manager terminal identity is incomplete');
    return createTmuxTerminalHostAdapter({
      tmux: new TmuxUtilities(undefined, undefined, identity.socketPath),
      promptSubmitVerification: params.promptSubmitVerification,
    });
  };

  async function dispose(handle: TerminalHostHandle): Promise<void> {
    const identity = readAgentManagerTerminalIdentity(handle);
    if (!identity) throw new Error('Agent Manager terminal identity is incomplete');
    await params.client.closeTerminal(identity.terminalId, identity.socketPath);
    const liveness = await tmuxFor(handle).evaluateLiveness(handle);
    if (liveness.paneDead !== true || liveness.probeInconclusive) {
      throw new Error('Agent Manager could not confirm the terminal stopped');
    }
  }

  return {
    kind: 'agent_manager',
    interruptSendsEscape: true,
    async createOrAttachHost(opts) {
      let launch: TerminalLaunchSpec;
      try {
        const nativeLaunch = await opts.prepareLaunch?.();
        assertTerminalPreambleTransport(nativeLaunch?.stdinPreamble, false);
        launch = opts.preparedLaunch ?? await createTerminalLaunchSpec({
          ...(nativeLaunch ?? opts),
          envPassthroughKeys: TERMINAL_ENV_PASSTHROUGH_KEYS,
        });
      } catch (error) {
        if (error instanceof TerminalHostCreationError || error instanceof TerminalPreambleTransportUnsupportedError) throw error;
        throw new TerminalHostCreationError([error], 'Agent Manager launch preparation failed', {
          creationDisposition: 'not_created', cleanupIncomplete: false,
        });
      }

      let identity;
      try {
        identity = await params.client.createTerminal({ name: opts.label ?? opts.sessionName, directory: opts.workingDirectory });
      } catch (error) {
        return await discardFailedTerminalLaunch(launch, error, resolveTerminalHostCreationFailure(error).creationDisposition);
      }
      const handle: TerminalHostHandle = {
        ...identity,
        attachmentId: createTerminalAttachmentId(),
        kind: 'agent_manager',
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
        // Only the private launch handoff path is exposed to the terminal shell.
        await params.client.runCommand(identity.terminalId, ` exec ${buildPosixShellCommand(launch.argv)}`);
      } catch (error) {
        try {
          await dispose(handle);
        } catch (cleanupError) {
          throw new TerminalHostCreationError([error, cleanupError], 'Agent Manager could not confirm launch or close its terminal', {
            creationDisposition: 'created_or_uncertain', cleanupIncomplete: true,
          });
        }
        return await discardFailedTerminalLaunch(launch, new TerminalHostCreationError([error], 'Agent Manager rejected the launch', {
          creationDisposition: 'created_and_absent', cleanupIncomplete: false,
        }), 'created_and_absent');
      }
      return handle;
    },
    injectUserPrompt: (handle, input) => tmuxFor(handle).injectUserPrompt(handle, input),
    interruptTurn: (handle) => tmuxFor(handle).interruptTurn(handle),
    evaluateLiveness: (handle) => tmuxFor(handle).evaluateLiveness(handle),
    captureInputState: (handle) => tmuxFor(handle).captureInputState!(handle),
    createControlPort: (handle) => tmuxFor(handle).createControlPort!(handle),
    dispose,
  };
}
