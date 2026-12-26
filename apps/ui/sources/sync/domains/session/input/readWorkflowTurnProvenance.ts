import type { Message } from '@happier-dev/session-core/messages';
import { readSessionMessageProvenance } from '@happier-dev/protocol/sessions/messages/sessionMessageProvenanceV1';

export function readWorkflowTurnProvenance(message: Message | null | undefined) {
    const provenance = message?.kind === 'user-text' ? readSessionMessageProvenance(message.meta, 'stored') : null;
    return provenance?.kind === 'workflow_invocation' ? provenance : null;
}
