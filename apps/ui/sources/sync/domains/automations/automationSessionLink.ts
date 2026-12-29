import { readAutomationDefinitionExistingSessionId } from './automationDefinitionProjection';
import type { AutomationDefinition } from './automationTypes';

function normalizeLinkedExistingSessionId(value: unknown): string | null {
    if (typeof value !== 'string') return null;
    const sessionId = value.trim();
    return sessionId ? sessionId : null;
}

/**
 * Applies the one direct-detail-only existing-session association to the
 * current store record. Current recipes disclose their target structurally.
 */
export function projectAutomationDefinitionSessionLink(params: Readonly<{
    automation: AutomationDefinition;
}>): AutomationDefinition {
    const { automation } = params;
    if (automation.targetType !== 'existingSession' || automation.detail.kind !== 'available') {
        return {
            ...automation,
            linkedExistingSessionId: null,
        };
    }

    return {
        ...automation,
        linkedExistingSessionId: normalizeLinkedExistingSessionId(
            readAutomationDefinitionExistingSessionId(automation.detail.value),
        ),
    };
}
