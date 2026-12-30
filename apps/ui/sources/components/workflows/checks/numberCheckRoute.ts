/** A check of a number on its own page. Its parameters are those of every other check's page. */
export const NUMBER_CHECK_ROUTE = '/monitoring/check';

export function buildNumberCheckHref(input: Readonly<{ automationId: string; triggerId: string; serverId?: string }>): `${typeof NUMBER_CHECK_ROUTE}?${string}` {
    const home = input.serverId === undefined ? '' : `&serverId=${encodeURIComponent(input.serverId)}`;
    return `${NUMBER_CHECK_ROUTE}?automation=${encodeURIComponent(input.automationId)}&trigger=${encodeURIComponent(input.triggerId)}${home}`;
}
