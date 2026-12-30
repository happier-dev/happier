import type { SessionBotFaceV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import { openSessionAuthoringAction, type MountedAuthoringActionExecute, type SessionAuthoringOpenOutcome } from '@/sync/ops/actions/sessionAuthoringActions';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/** A new Bot is an ordinary editable draft that is born a Bot; only the composer's Send creates it. */
export const NEW_BOT_SEED = {
  initialSessionFacts: { bot: { kind: 'bot' }, createdAsBot: true },
} as const;

/** The one "New bot" entry for every surface (Bots roster, Bots menu, empty states). */
export async function openNewBotDraft(
  lifetime: ServerAccountScopeLifetime,
  executeAction?: MountedAuthoringActionExecute,
  /** A face the new Bot starts with (a pet from "Use as a Bot's face…", R12 §10; its seed is still the draft's unless it names one). */
  face?: SessionBotFaceV1,
  /** What the person already said it should do: the draft opens with it as the Bot's first message. */
  firstMessage?: string,
  /** The name it starts with; the person can change it on the draft. */
  name?: string,
): Promise<SessionAuthoringOpenOutcome> {
  // Bot authoring needs its mounted approval custodian; the authoring owner shows a refusal or a waiting approval.
  if (!executeAction) return { kind: 'unavailable', reason: 'client_unavailable' };
  const seed = {
    ...(face ? { initialSessionFacts: { ...NEW_BOT_SEED.initialSessionFacts, botFace: face } } : NEW_BOT_SEED),
    ...(name ? { sessionName: name } : {}),
    ...(firstMessage ? { prompt: firstMessage } : {}),
  };
  return openSessionAuthoringAction({ seed }, lifetime, { executeAction });
}
