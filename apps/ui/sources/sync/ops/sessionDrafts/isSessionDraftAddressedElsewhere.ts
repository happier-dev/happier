import { SessionDraftRecipientValueV1Schema } from '@happier-dev/protocol/drafts/sessionDrafts';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { getSessionDraftDocumentField } from './sessionDraftDocumentFields';
import { getSessionDraftSnapshot, SESSION_MESSAGING_DRAFT_FIELD_PATH } from './sessionDraftRepository';

/** The person addressed this draft to a helper, a Run or other Sessions; only its open composer can send it there. */
export function isSessionDraftAddressedElsewhere(scope: ServerAccountScope, sessionId: string): boolean {
    const document = getSessionDraftSnapshot(scope, { kind: 'session', sessionId })?.document;
    if (document?.target.kind !== 'session') return false;
    const routing = SessionDraftRecipientValueV1Schema.safeParse(document.target.routing.recipient.value);
    return (routing.success && routing.data !== null && (routing.data.mode !== 'manual' || routing.data.recipient !== null))
        || (getSessionDraftDocumentField(document, SESSION_MESSAGING_DRAFT_FIELD_PATH)?.value ?? null) !== null;
}
