import {
    buildInitialTriggerDefinition,
    buildTriggerTarget,
    SESSION_LIFECYCLE_AUTHORING_KINDS,
    type SessionTriggerWhenKind,
    type TriggerWhenValue,
} from '@/components/workflows/triggers/sessionTriggerForm';
import type { SessionInitialTriggerV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

const WORKFLOW_WHEN_KINDS = ['schedule'] as const;
const THIS_SESSION_WHEN_KINDS = [...WORKFLOW_WHEN_KINDS, ...SESSION_LIFECYCLE_AUTHORING_KINDS] as const;

/** Choices saved directly by the Composer. Event-started workflows use the Workflow editor's Event picker. */
export function newSessionAutomationWhenKinds(target: 'newSession' | 'thisSession'): readonly SessionTriggerWhenKind[] {
    return target === 'newSession' ? WORKFLOW_WHEN_KINDS : THIS_SESSION_WHEN_KINDS;
}

/** This Session's follow-up message is its own draft and does not read the initial composer prompt. */
export function buildNewSessionInitialAutomation(when: TriggerWhenValue, followUpMessage: string): SessionInitialTriggerV1 | null {
    const trigger = buildInitialTriggerDefinition({ when, enabled: true });
    const target = buildTriggerTarget({ kind: 'sendPrompt', prompt: followUpMessage }, 'session');
    return trigger === null || target === null ? null : { trigger, target };
}
