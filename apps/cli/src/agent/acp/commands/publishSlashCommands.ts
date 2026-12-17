import type { ApiSessionClient } from '@/api/session/sessionClient';
import { applySessionOwnerRuntimeFacts, writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import { normalizeSlashCommandName } from '@happier-dev/protocol/sessions/slashCommands';

export type SlashCommandDetail = {
  command: string;
  description?: string;
};

export function normalizeAvailableCommands(input: unknown): SlashCommandDetail[] {
  if (!Array.isArray(input)) return [];
  const details: SlashCommandDetail[] = [];
  const seen = new Set<string>();

  for (const item of input) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const command = normalizeSlashCommandName(obj.name);
    if (!command) continue;
    if (seen.has(command)) continue;
    seen.add(command);
    const description = typeof obj.description === 'string' ? obj.description.trim() : undefined;
    details.push({ command, ...(description ? { description } : {}) });
  }

  details.sort((a, b) => a.command.localeCompare(b.command));
  return details;
}

export function publishSlashCommandsToMetadata(params: {
  session: Pick<ApiSessionClient, 'updateMetadata' | 'canWriteOwnerMetadata' | 'hasOwnerMetadataAuthority'>;
  publishToDaemon?: PublishSessionOwnerRuntimeFacts;
  details: SlashCommandDetail[];
}): ReturnType<typeof writeSessionOwnerRuntimeFacts> {
  const facts = { catalog: { slashCommands: params.details.map(detail => detail.command), slashCommandDetails: params.details } };
  return writeSessionOwnerRuntimeFacts({
    session: params.session,
    facts,
    writeLocally: async () => { await params.session.updateMetadata(metadata => applySessionOwnerRuntimeFacts(metadata, facts)); },
    publishToDaemon: params.publishToDaemon,
  });
}
