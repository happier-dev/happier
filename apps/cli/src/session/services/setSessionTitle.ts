import { createFirstMessageTitleMetadataUpdater, createSessionTitleMetadataUpdater, resolveCodingPromptSessionTitleInstructionModeV1 } from '@happier-dev/protocol';
import { resolveSessionCodingPromptSettings } from '@/agent/prompting/coding/resolveSessionCodingPromptSettings';
import type { Credentials } from '@/persistence';
import { updateSessionMetadataWithRetry } from '@/session/metadata/updateSessionMetadataWithRetry';
import type { RawSessionRecord } from '@/session/transport/http/sessionsHttp';

import { updateSessionMetadataForTarget } from './updateSessionMetadataForTarget';

/** Complete an interrupted title seed on a row whose creation identity has been verified. */
export async function recoverInitialSessionTitle(params: Readonly<{
  credentials: Credentials;
  session: RawSessionRecord;
  title: string;
}>) {
  return await updateSessionMetadataWithRetry({
    token: params.credentials.token,
    credentials: params.credentials,
    sessionId: params.session.id,
    rawSession: params.session,
    updater: createFirstMessageTitleMetadataUpdater(params.title),
  });
}

export async function setSessionTitle(params: Readonly<{
  credentials: Credentials;
  idOrPrefix: string;
  title: string;
  sessionAgentSettings?: Readonly<Record<string, unknown>>;
}>): ReturnType<typeof updateSessionMetadataForTarget> {
  const { sessionAgentSettings } = params;
  return await updateSessionMetadataForTarget({
    credentials: params.credentials,
    idOrPrefix: params.idOrPrefix,
    updater: sessionAgentSettings
      ? createSessionAgentTitleMetadataUpdater({ title: params.title, readSettings: () => sessionAgentSettings })
      : createSessionTitleMetadataUpdater({ title: params.title }),
  });
}

export class SessionAgentTitleUpdateDenied extends Error {
  readonly code = 'session_title_updates_disabled';
  readonly retryable = false;

  constructor() {
    super('session_title_updates_disabled');
  }
}

export function createSessionAgentTitleMetadataUpdater(params: Readonly<{
  title: string;
  readSettings: () => Readonly<Record<string, unknown>>;
}>): <TMetadata extends Record<string, unknown>>(metadata: TMetadata) => TMetadata {
  const updateTitle = createSessionTitleMetadataUpdater(params);
  return (current) => {
    const settings = resolveSessionCodingPromptSettings({ settings: params.readSettings(), profileId: typeof current.profileId === 'string' ? current.profileId : null });
    if (resolveCodingPromptSessionTitleInstructionModeV1(settings, current) === 'disabled') {
      throw new SessionAgentTitleUpdateDenied();
    }
    return updateTitle(current);
  };
}
