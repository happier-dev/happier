import chalk from 'chalk';

import { resolveCliHappyHomeDir } from '@/configuration/resolveCliHappyHomeDir';
import { resolveCliHomeStoragePaths } from '@/configuration/homeStoragePaths';

export function showServerHelp(): void {
  const configuration = resolveCliHomeStoragePaths(resolveCliHappyHomeDir(process.env));
  console.log(`
${chalk.bold('happier server')} - Manage Happier server profiles

${chalk.bold('Usage:')}
  happier server list
  happier server current (or status)
  happier server add [--name <name>] [--server-url <url>] [--local-server-url <url>] [--webapp-url <url>] [--client-certificate <pem> --client-key <pem>] [--use] [--no-use] [--yes] [--start-daemon] [--install-service]
  happier server use <name-or-id>
  happier server remove <name-or-id> [--yes]
  happier server test [<name-or-id>]
  happier server set [--server-id <id>] --server-url <url> [--local-server-url <url>] [--webapp-url <url>] [--no-use]
  happier server set --server-id <id> (--client-certificate <pem> --client-key <pem> | --remove-client-certificate)

${chalk.bold('Notes:')}
  • Profiles are stored in ${configuration.settingsFile}
  • Credentials are stored per-server under ${configuration.serversDir}
  • Use --server-url for the canonical/share URL used in deep links and QR codes
  • Use --local-server-url for a local-only API URL (optional)
  • Use --client-certificate and --client-key together for the selected HTTPS API origin
  • add --yes saves a profile whose Home doesn't answer yet. A gateway that refuses the client certificate still stops it. Supply --name and --server-url to skip prompts.
  • remove also deletes this computer's sign-in for that Home. It asks first only when that may delete the only copy of your recovery key; --yes skips the question.
  • With those flags, add can still discover the canonical URL. Pass --use to select the profile.
  • Env vars override for one run: HAPPIER_SERVER_URL / HAPPIER_LOCAL_SERVER_URL / HAPPIER_WEBAPP_URL
`);
}
