import { normalizeSlashCommandName, readSlashCommandNames } from '@happier-dev/plugin-sdk/sessions';

export function readClaudeNativeSlashCommands(message: unknown): unknown {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return undefined;
  const record = message as Readonly<Record<string, unknown>>;
  return record.type === 'system' ? record.slash_commands : undefined;
}

export function readClaudeNativeCommands(message: unknown): Array<Readonly<{ name: string }>> | null {
  const commands = readClaudeNativeSlashCommands(message);
  return Array.isArray(commands) ? readSlashCommandNames(commands).map((name) => ({ name })) : null;
}

export type ClaudeNativeCommand = Readonly<{
  name: string;
  description?: string;
  argumentHint?: string;
  canonicalName?: string;
}>;

export function retainClaudeNativeCommandAliases(
  commands: readonly ClaudeNativeCommand[],
  prior: readonly ClaudeNativeCommand[],
): ClaudeNativeCommand[] {
  const byName = new Map(commands.map(command => [command.name, command]));
  for (const command of prior) {
    if (command.canonicalName && byName.has(command.canonicalName) && !byName.has(command.name)) {
      byName.set(command.name, command);
    }
  }
  return [...byName.values()];
}

export function projectClaudeNativeCommandDescriptors(
  commands: readonly unknown[],
): ClaudeNativeCommand[] {
  const entries = new Map<string, ClaudeNativeCommand>();
  const aliases = new Map<string, ClaudeNativeCommand>();
  for (const command of commands) {
    if (!command || typeof command !== 'object' || Array.isArray(command)) continue;
    const record = command as Record<string, unknown>;
    const name = normalizeSlashCommandName(record.name);
    if (!name) continue;
    const description = typeof record.description === 'string' ? record.description : undefined;
    const detail = description === undefined ? {} : { description };
    const argumentHint = typeof record.argumentHint === 'string' ? { argumentHint: record.argumentHint } : {};
    if (!entries.has(name)) entries.set(name, { name, ...detail, ...argumentHint });
    for (const alias of readSlashCommandNames(record.aliases)) {
      if (!aliases.has(alias)) aliases.set(alias, { name: alias, canonicalName: name, ...detail });
    }
  }
  for (const [name, alias] of aliases) {
    if (!entries.has(name)) entries.set(name, alias);
  }
  return [...entries.values()];
}
