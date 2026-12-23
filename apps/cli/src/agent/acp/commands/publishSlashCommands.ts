import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { Metadata } from '@/api/types';
import { applySessionOwnerRuntimeFacts, writeSessionOwnerRuntimeFacts, type PublishSessionOwnerRuntimeFacts } from '@/agent/runtime/identity/metadata/ownerRuntimeFacts';
import type { SlashCommandDetail } from '@happier-dev/agent-session-host/slashCommands';

export { normalizeAvailableCommands, type SlashCommandDetail } from '@happier-dev/agent-session-host/slashCommands';

export function publishSlashCommandsToMetadata(params: {
  session: Pick<ApiSessionClient, 'canWriteOwnerMetadata' | 'hasOwnerMetadataAuthority'>
    & Readonly<{ updateMetadata(updater: (metadata: Metadata) => Metadata): Promise<void> | void }>;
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
