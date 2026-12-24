import type { SessionIdentityAdditions } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

/**
 * A New Bot draft draws its face from the draft's own id until another face is chosen, and that seed is born with
 * the Session in the same metadata, so the face previewed is the face born. Ordinary (non-Bot) drafts are unchanged.
 */
export function withNewBotDraftFaceSeed(
  facts: SessionIdentityAdditions | undefined,
  draftId: string,
): SessionIdentityAdditions | undefined {
  if (!facts?.bot || facts.botFace?.seed) return facts;
  return { ...facts, botFace: { ...facts.botFace, seed: draftId } };
}
