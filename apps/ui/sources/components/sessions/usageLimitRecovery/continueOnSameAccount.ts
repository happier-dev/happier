import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { changeUsageLimitAccounts, readUsageLimitAccountWindow } from './usageLimitAccountWindow';

/**
 * Give a Session the account it already uses once more, after that account's new sign-in. The computer replaces the
 * old credential and lets the interrupted work go on, as after a change of account; the Session keeps its own choice,
 * the account itself or the pool it draws from.
 */
export async function continueOnSameAccount(input: Readonly<{
    scope: ServerAccountScope;
    sessionId: string;
    serviceId: string;
    profileId: string;
    groupId: string | null;
    executeConfirmed: Parameters<typeof changeUsageLimitAccounts>[0]['executeConfirmed'];
}>) {
    const { scope, sessionId, serviceId, profileId, groupId } = input;
    const worker = { key: sessionId, title: '', agentId: null, address: { serverId: scope.serverId, sessionId } };
    const { helpers: [helper] } = await readUsageLimitAccountWindow({ scope, workers: [worker] });
    const option = helper?.optionsResult.ok ? helper.optionsResult.options.find(({ routing }) => {
        const binding = routing.selectedServiceId === serviceId ? routing.bindings.bindingsByServiceId[serviceId] : undefined;
        return binding?.source === 'connected' && (binding.selection === 'group'
            ? binding.groupId === groupId : groupId === null && binding.profileId === profileId);
    }) : undefined;
    if (!helper || !('machineId' in helper) || !helper.machineId || !option) {
        return { target: worker, status: 'refused' as const,
            code: helper && !helper.optionsResult.ok ? helper.optionsResult.errorCode : 'profile_action_required' };
    }
    const [change] = await changeUsageLimitAccounts({
        account: { key: serviceId, label: option.label, scope, accountRef: null,
            targets: [{ ...worker, machineId: helper.machineId, routing: { ...option.routing, rematerializeServiceId: serviceId } }] },
        executeConfirmed: input.executeConfirmed,
        context: { surface: 'ui', serverId: scope.serverId },
    });
    return change!.outcome;
}
