import { AutomationOccurredAtV1Schema } from '@happier-dev/protocol/automations/automationOccurredAtV1';

/** A check of a number on its own page. Its parameters are those of every other check's page. */
export const NUMBER_CHECK_ROUTE = '/monitoring/check';

/** `crossing` opens the page at one time it told: the end of the period that was about, as its notice keeps it. */
export function buildNumberCheckHref(input: Readonly<{ automationId: string; triggerId: string; serverId?: string; crossing?: number }>): `${typeof NUMBER_CHECK_ROUTE}?${string}` {
    const home = input.serverId === undefined ? '' : `&serverId=${encodeURIComponent(input.serverId)}`;
    const crossing = input.crossing === undefined ? '' : `&crossing=${input.crossing}`;
    return `${NUMBER_CHECK_ROUTE}?automation=${encodeURIComponent(input.automationId)}&trigger=${encodeURIComponent(input.triggerId)}${home}${crossing}`;
}

export function readNumberCheckCrossing(params: Readonly<Record<string, string | string[] | undefined>>): number | null {
    const { crossing } = params;
    if (typeof crossing !== 'string' || !/^\d+$/u.test(crossing)) return null;
    const at = AutomationOccurredAtV1Schema.safeParse(Number(crossing));
    return at.success ? at.data : null;
}
