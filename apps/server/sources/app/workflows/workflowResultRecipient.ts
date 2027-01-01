import type { Prisma } from "@prisma/client";
import { AUTOMATION_RUN_TERMINAL_STATES } from "@/app/automations/automationTypes";

export const workflowResultRecipientSelect = {
    originSessionId: true,
    resultRecipientSessionId: true,
} satisfies Prisma.AutomationRunSelect;

type RecipientRow = Prisma.AutomationRunGetPayload<{ select: typeof workflowResultRecipientSelect }>;

export function workflowResultRecipient(row: RecipientRow): string | null {
    return row.resultRecipientSessionId ?? row.originSessionId;
}

export function workflowResultRecipientArms(sessionId: string | Prisma.StringNullableFilter): Prisma.AutomationRunWhereInput[] {
    return [
        { resultRecipientSessionId: sessionId },
        { resultRecipientSessionId: null, originSessionId: sessionId },
    ];
}

export function workflowResultRecipientWhere(sessionId: string | Prisma.StringNullableFilter): Prisma.AutomationRunWhereInput {
    return { OR: workflowResultRecipientArms(sessionId) };
}

export function hasOutstandingWorkflowResult(row: RecipientRow & {
    state: string; revision: number; originDeliveryAckRevision: number | null;
}): boolean {
    return row.originSessionId !== null && row.originDeliveryAckRevision !== null &&
        (!AUTOMATION_RUN_TERMINAL_STATES.some(state => state === row.state) || row.originDeliveryAckRevision < row.revision);
}

export function workflowDeliveryRecipient(row: RecipientRow & { state: string }): string | null {
    return AUTOMATION_RUN_TERMINAL_STATES.some(state => state === row.state)
        ? workflowResultRecipient(row)
        : row.originSessionId;
}

export const workflowDeliveryResultConditions = {
    origin: { OR: [
        { resultRecipientSessionId: null },
        { state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
    ] },
    successor: { state: { in: [...AUTOMATION_RUN_TERMINAL_STATES] } },
} satisfies Record<string, Prisma.AutomationRunWhereInput>;
