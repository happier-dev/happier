import chalk from 'chalk';

export function showProfilesHelp(): void {
  console.log(`
${chalk.bold('happier profiles')} - Session presets

${chalk.bold('Usage:')}
  happier profiles list [--refresh-settings] [--json]

${chalk.bold('Aliases:')}
  happier profile list

${chalk.bold('Notes:')}
  - Use --preset <id-or-name> when starting a Session to apply a preset.
  - Run "happier auth login" to see your saved Session presets.
`);
}
