import { renderHelpPage } from '@happier-dev/cli-common/output';

export function showRelayHostHelp(subcommand?: string): void {
  const installUsage = {
    label: 'happier relay host install [--ssh <user@host>] [--mode user|system] [--channel stable|preview|dev] [--env KEY=VALUE]... [--server-binary <path>] [--lan | --expose | --host <ip>] [--preserve-active-server] [--yes] [--json]',
    description: 'Install or update a Home on this computer or over SSH',
  };
  const goBackUsage = {
    label: 'happier relay host install --go-back [--mode user|system] [--channel stable|preview|dev] [--yes] [--json]',
    description: 'After an update that did not finish, put the previous version and its data back',
  };
  const usage = subcommand === 'install'
    ? [installUsage, goBackUsage]
    : [
        installUsage,
        goBackUsage,
        { label: 'happier relay host status [--ssh <user@host>] [--mode user|system] [--channel stable|preview|dev] [--json]', description: 'Show whether the Home is installed and running' },
        { label: 'happier relay host start|stop|restart|uninstall [--ssh <user@host>] [--mode user|system] [--channel stable|preview|dev] [--yes] [--json]', description: 'Start, stop, restart or uninstall the Home' },
      ];
  console.log(renderHelpPage({
    title: subcommand === 'install' ? 'happier relay host install' : 'happier relay host',
    subtitle: 'Host a Home for several people (advanced)',
    usage,
    notes: [
      'This command does not create or convert a Personal Home. Use `happier home create [--ssh user@host]` for that.',
      '--lan binds to an auto-detected LAN or Tailscale address.',
      '--expose binds to all interfaces; --host binds to one explicit address.',
      '--preserve-active-server keeps the CLI on its current Home after installation.',
      'A local install asks which address other devices should reach the Home at, and saves it for this CLI.',
      'Without a terminal, or with --yes, it keeps an already-reachable bind address, otherwise takes the first reachable one, and prints what it chose.',
    ],
  }));
}

