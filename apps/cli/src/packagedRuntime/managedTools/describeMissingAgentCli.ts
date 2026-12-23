/** One wording for every place that finds no CLI for an Agent. */
export function describeMissingAgentCli(input: Readonly<{ agentId: string; overrideEnvKey: string; overrideSet: boolean }>): string {
  const name = input.agentId ? `${input.agentId[0]!.toUpperCase()}${input.agentId.slice(1)}` : input.agentId;
  return input.overrideSet
    ? `${name} CLI (${input.agentId}) is unavailable because ${input.overrideEnvKey} is set but does not point to a supported CLI entrypoint. `
      + `Fix ${input.overrideEnvKey} or unset it, then restart the daemon.`
    : `${name} is not installed on this computer. Install it with \`happier agents install ${input.agentId}\`, `
      + `or set ${input.overrideEnvKey} to where it is installed.`;
}
