import type { Prisma } from '@prisma/client';

/**
 * A computer's key handover runs over its own change row: each step names itself once, and the App or the computer
 * acts on it. The row holds only the latest change, so a later change of the computer carries the step on. A device
 * that missed it then sees it with the next change; the next step replaces it.
 */
const STEP = 'contentRootUpgradePhase';

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `hint` is the later change's own, ready to be stored; it stays as it is beside the step. */
export function keepMachineKeyStep(retained: unknown, hint: unknown): Prisma.InputJsonObject {
    const own = isRecord(hint) ? hint as Prisma.InputJsonObject : {};
    return isRecord(retained) && typeof retained[STEP] === 'string' ? { [STEP]: retained[STEP], ...own } : own;
}

/** The same rule where PostgreSQL writes the row in one statement. */
export function keepMachineKeyStepSql(retained: string, hint: string): string {
    return `CASE WHEN jsonb_typeof(${retained}->'${STEP}') = 'string'
        THEN jsonb_build_object('${STEP}', ${retained}->'${STEP}') || COALESCE(NULLIF(${hint}, 'null'::jsonb), '{}'::jsonb)
        ELSE ${hint} END`;
}
