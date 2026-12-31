import type { AgentBackend } from '@/agent/core';
import { createCatalogDefinedAcpBackend, type CatalogDefinedAcpBackendOptions } from '@/agent/acp/catalog/createCatalogDefinedAcpBackend';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';
import { createAgyBackgroundContinuationSource } from './agyBackgroundContinuationSource';
import { resolveAgyAcpLaunch, resolveAgyMachineProfileDir } from './agyAcpLaunch';
import { importLegacyAgyConversation } from './agyConversationStore';
import {
  createAgyRestrictedSettingsOverlay,
  type AgyExecutionRunToolRestriction,
} from './agyRestrictedSettingsOverlay';
import { createAgyCliUpdateRequiredError, isAgyCliAtLeast } from '../cliReleases';
import { agySessionModelAdapter, withOfferedAgyThoughtLevels } from './modelControls';
import { createAgySubagentWork } from './subagents/agySubagentWork';
import { AgyTransport } from './transport';

export type AgyAcpBackendOptions = CatalogDefinedAcpBackendOptions & Readonly<{
  /** Enable `--sandbox` terminal restrictions on `agy acp` (used by restrictive headless execution runs). */
  sandbox?: boolean;
  /** Enforce hard server-side `permissions.deny` rules via an ephemeral `--cli_dir_name` settings overlay. */
  executionRunRestriction?: AgyExecutionRunToolRestriction;
}>;

export async function createAgyAcpBackend(options: AgyAcpBackendOptions): Promise<AgentBackend> {
  // One owner of the session's child conversations, read by the transport and the turn source alike.
  const subagents = createAgySubagentWork();
  return withOfferedAgyThoughtLevels(createCatalogDefinedAcpBackend('agy', {
    ...options,
    sessionModelAdapter: agySessionModelAdapter,
    transportHandler: new AgyTransport(subagents),
    launch: async ({ loadSessionId, resolveDefaultLaunch }) => {
      const command = resolveDefaultLaunch();
      const env = buildEffectiveProcessEnv(process.env, options.env, options.unsetEnv);
      const launch = resolveAgyAcpLaunch(env);
      const profileDir = launch.profileDir ?? resolveAgyMachineProfileDir(env);
      if (loadSessionId) await importLegacyAgyConversation(profileDir, loadSessionId);
      const hasCliFlag = (args: readonly string[], flag: string): boolean =>
        args.some((arg) => arg === flag || arg.startsWith(`${flag}=`));
      const sandboxArgs = options.sandbox === true && !hasCliFlag(command.args, '--sandbox') && !hasCliFlag(launch.args, '--sandbox')
        ? ['--sandbox']
        : [];
      const hasCliDirArg = hasCliFlag(command.args, '--cli_dir_name') || hasCliFlag(launch.args, '--cli_dir_name');
      if (options.executionRunRestriction && hasCliDirArg) {
        throw new Error(
          `Antigravity restricted execution run (${options.executionRunRestriction}) cannot apply its settings overlay because --cli_dir_name is already specified`,
        );
      }
      const providerTurnSource = createAgyBackgroundContinuationSource({}, { profileDir, subagents });
      const restrictedOverlay = options.executionRunRestriction
        ? await createAgyRestrictedSettingsOverlay({
            profileDir,
            restriction: options.executionRunRestriction,
          })
        : null;
      const admitInitializedAgent = options.executionRunRestriction
        ? (agent: Readonly<{ version: string | null }>) => {
            launch.admitInitializedAgent?.(agent);
            if (!isAgyCliAtLeast(agent.version, 'restrictedExecutionRuns')) {
              throw createAgyCliUpdateRequiredError({
                reported: agent.version,
                release: 'restrictedExecutionRuns',
                requiredFor: 'Restricted Antigravity execution runs',
              });
            }
          }
        : launch.admitInitializedAgent;
      return {
        command: command.command,
        args: [
          ...command.args,
          ...launch.args,
          ...sandboxArgs,
          ...(restrictedOverlay ? ['--cli_dir_name', restrictedOverlay.cliDirName] : []),
        ],
        env: launch.env,
        unsetEnv: launch.unsetEnv,
        ...(admitInitializedAgent ? { admitInitializedAgent } : {}),
        ...(restrictedOverlay ? { cleanup: restrictedOverlay.cleanup } : {}),
        requireListedSessionOnLoad: true,
        // Live-verified on agy 1.5.25: session/load replays the whole conversation, session/resume does not.
        preferSessionResume: true,
        providerTurnSource,
      };
    },
  }));
}
