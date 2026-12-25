import type { AgentSessionConversationRollbackControl } from '@happier-dev/plugin-sdk/agents/runtime';
import { readSessionRollbackModeRefusal, type SessionRollbackMode } from '@happier-dev/protocol/sessions/rollback';

type RollbackControl = AgentSessionConversationRollbackControl;

class AdmittedRollbackControl implements RollbackControl {
    constructor(
        private readonly control: RollbackControl,
        readonly supportedModes: readonly SessionRollbackMode[],
    ) {}

    rollback: RollbackControl['rollback'] = async (request, options) => {
        const refusal = readSessionRollbackModeRefusal(this.supportedModes, request.mode);
        if (refusal) {
            return {
                status: 'rejected', retryable: false,
                diagnostic: { ...refusal, severity: 'error' },
            };
        }
        return await this.control.rollback(request, options);
    };

    reconcile: RollbackControl['reconcile'] = (request, options) => this.control.reconcile(request, options);
}

export function resolveAgentSessionRollbackControl(
    control?: RollbackControl,
    legacyConversationDeclared = false,
): AdmittedRollbackControl | undefined {
    if (!control || control instanceof AdmittedRollbackControl) return control;
    const modes = control.supportedModes ?? (legacyConversationDeclared ? ['conversation_only'] as const : []);
    return modes.length ? new AdmittedRollbackControl(control, modes) : undefined;
}
