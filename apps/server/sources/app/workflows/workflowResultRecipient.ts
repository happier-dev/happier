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

export function workflowResultRecipientWhere(sessionId: string | Prisma.StringNullableFilter): Prisma.AutomationRunWhereInput {
    return { OR: [
        { resultRecipientSessionId: sessionId },
        { resultRecipientSessionId: null, originSessionId: sessionId },
    ] };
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
