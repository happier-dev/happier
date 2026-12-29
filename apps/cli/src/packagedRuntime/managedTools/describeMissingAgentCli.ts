import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** One wording for every place that finds no CLI for an Agent. */
export function describeMissingAgentCli(input: Readonly<{ agentId: string; overrideEnvKey: string; overrideSet: boolean }>): string {
  const name = agentName(input.agentId);
  return input.overrideSet
    ? `${name} CLI (${input.agentId}) is unavailable because ${input.overrideEnvKey} is set but does not point to a supported CLI entrypoint. `
      + `Fix ${input.overrideEnvKey} or unset it, then restart the daemon.`
    : `${name} is not installed on this computer. Install it with \`${readCliToolName()} agents install ${input.agentId}\`, `
      + `or set ${input.overrideEnvKey} to where it is installed.`;
}

/** The person named the program themselves, so no other one starts in its place. */
export function describeMissingChosenAgentProgram(agentId: string, path?: string): string {
  return `The program chosen for ${agentName(agentId)} is missing or cannot be run on this computer. `
    + 'Correct the path in the settings of this Agent, or clear it to use the installed program.'
    + (path ? ` Chosen path: ${path}` : '');
}

function agentName(agentId: string): string {
  return agentId ? `${agentId[0]!.toUpperCase()}${agentId.slice(1)}` : agentId;
}
