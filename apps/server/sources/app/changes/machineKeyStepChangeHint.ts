import type { Prisma } from '@prisma/client';

/**
 * A computer's key handover runs over its own change row: each step names itself once, and the App or the computer
 * acts on it. The row holds only the latest change, so a later change of the computer carries the step on. A device
 * that missed it then sees it with the next change; the next step replaces it.
 */
const STEPS = ['contentRootUpgradePhase', 'installationBindingStep'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `hint` is the later change's own, ready to be stored; it stays as it is beside the step. */
export function keepMachineKeyStep(retained: unknown, hint: unknown): Prisma.InputJsonObject {
    const own = isRecord(hint) ? hint as Prisma.InputJsonObject : {};
    if (!isRecord(retained)) return own;
    const steps = Object.fromEntries(STEPS.flatMap(step => {
        const value = retained[step];
        return typeof value === 'string' ? [[step, value] as const] : [];
    }));
    return { ...steps, ...own };
}

/** The same rule where PostgreSQL writes the row in one statement. */
export function keepMachineKeyStepSql(retained: string, hint: string): string {
    const isString = (step: typeof STEPS[number]) => `jsonb_typeof(${retained}->'${step}') = 'string'`;
    const retainedSteps = STEPS.map(step => `'${step}', CASE WHEN ${isString(step)} THEN ${retained}->'${step}' END`).join(', ');
    return `CASE WHEN ${STEPS.map(isString).join(' OR ')}
        THEN jsonb_strip_nulls(jsonb_build_object(${retainedSteps})) || COALESCE(NULLIF(${hint}, 'null'::jsonb), '{}'::jsonb)
        ELSE ${hint} END`;
}
