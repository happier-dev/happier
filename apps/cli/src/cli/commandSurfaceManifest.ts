export type CliCommandSurfaceEntry = Readonly<{
  command: string | null;
  rootHelpLabel: string;
  rootHelpDescription: string;
  rootHelpDetail?: string;
}>;

export const RESUME_COMMAND_USAGE = 'happier resume [<session-id-or-prefix> [--background]]';

const COMMAND_SURFACE_MANIFEST: readonly CliCommandSurfaceEntry[] = [
  {
    command: null,
    rootHelpLabel: 'happier [options]',
    rootHelpDescription: 'Start the default backend with mobile control',
  },
  {
    command: 'setup',
    rootHelpLabel: 'happier setup',
    rootHelpDescription: 'Connect this computer to your Happier account',
    rootHelpDetail: 'choose where your relay lives, then sign in',
  },
  {
    command: 'auth',
    rootHelpLabel: 'happier auth',
    rootHelpDescription: 'Manage authentication',
  },
  {
    command: 'automation',
    rootHelpLabel: 'happier automation',
    rootHelpDescription: 'Trigger and manage automations',
  },
  {
    command: 'mcp',
    rootHelpLabel: 'happier mcp',
    rootHelpDescription: 'Expose the MCP server and manage MCP clients',
  },
  {
    command: 'codex',
    rootHelpLabel: 'happier codex',
    rootHelpDescription: 'Start Codex mode',
  },
  {
    command: 'opencode',
    rootHelpLabel: 'happier opencode',
    rootHelpDescription: 'Start OpenCode mode (server-native by default)',
  },
  {
    command: 'gemini',
    rootHelpLabel: 'happier gemini',
    rootHelpDescription: 'Start Gemini mode (ACP)',
  },
  {
    command: 'connect',
    rootHelpLabel: 'happier connect',
    rootHelpDescription: 'Connect AI vendor API keys',
  },
  {
    command: 'notify',
    rootHelpLabel: 'happier notify',
    rootHelpDescription: 'Send push notification',
  },
  {
    command: 'install',
    rootHelpLabel: 'happier install',
    rootHelpDescription: 'Install provider CLIs and helpers',
  },
  {
    command: 'status',
    rootHelpLabel: 'happier status',
    rootHelpDescription: 'Show system status and recommended repairs',
  },
  {
    command: 'service',
    rootHelpLabel: 'happier service',
    rootHelpDescription: 'Manage automatic startup',
    rootHelpDetail: 'background services on this computer',
  },
  {
    command: 'daemon',
    rootHelpLabel: 'happier daemon',
    rootHelpDescription: 'Manage the local daemon process',
    rootHelpDetail: 'started manually or via automatic startup',
  },
  {
    command: 'doctor',
    rootHelpLabel: 'happier doctor',
    rootHelpDescription: 'System diagnostics & troubleshooting',
  },
  {
    command: 'herdr',
    rootHelpLabel: 'happier herdr',
    rootHelpDescription: 'Open Herdr for local terminal sessions',
  },
  {
    command: 'attach',
    rootHelpLabel: 'happier attach <session-id>',
    rootHelpDescription: 'Attach a terminal to a running session',
  },
  {
    command: 'session',
    rootHelpLabel: 'happier session',
    rootHelpDescription: 'Manage sessions and execution runs',
    rootHelpDetail: 'create scripted sessions with happier session create --help',
  },
  {
    command: 'resume',
    rootHelpLabel: RESUME_COMMAND_USAGE,
    rootHelpDescription: 'Resume an inactive session',
  },
];

export function listRootHelpCommands(): readonly CliCommandSurfaceEntry[] {
  return COMMAND_SURFACE_MANIFEST;
}
