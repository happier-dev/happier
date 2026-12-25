import type { AutomationV3HostedEscrowSetting } from '@happier-dev/protocol/automations/automationApiV3';

import type { AutomationRequestContext } from '@/sync/api/automations/apiAutomationHttp';
import { getAutomationHostedEscrowSetting, setAutomationHostedEscrowSetting } from '@/sync/api/automations/apiAutomations';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';

import { readBrokerDigestToRemember } from './provisionBroker';

/** `unfinished`: only one of the two records holds, so nothing new may be sent and the person decides again. */
export type HostedWorkflowCustodyChoice = 'off' | 'on' | 'unfinished';

/**
 * The choice to let this Home read and keep encrypted Workflows has two records. The person's Allow is in
 * their encrypted Account settings, which the Home can't write. The Home's own setting decides what it
 * stores. A Home saying "on" is not the person's word, so it counts only together with the Allow.
 * Both are read from the Home each time: another device may have turned it off.
 */
export async function readHostedWorkflowCustody(
    account: AutomationRequestContext & Pick<LazyActionAccountContext, 'credentials' | 'readRawSettings'>,
    signal?: AbortSignal,
): Promise<HostedWorkflowCustodyChoice> {
    const [home, settings] = await Promise.all([
        getAutomationHostedEscrowSetting(account.credentials, account, signal),
        account.readRawSettings(),
    ]);
    const allowed = settings.hostedWorkflowCustodyAllowed === true;
    return home.enabled === allowed ? (allowed ? 'on' : 'off') : 'unfinished';
}

/**
 * Changes both records. The Allow is written last and cleared first, so it is never there without
 * the Home's setting. A failure between the two throws and leaves the choice `unfinished`.
 * Turning it off also turns off, through this Home, every Workflow a Broker may start. One whose Broker
 * can't be reached, or whose content can't be opened, stays marked in its own place; one that couldn't be saved as off leaves the choice `unfinished`.
 */
export async function setHostedWorkflowCustody(
    account: AutomationRequestContext & Pick<LazyActionAccountContext, 'credentials' | 'mutateRawSettings' | 'assertCurrent'>,
    { enabled }: AutomationV3HostedEscrowSetting,
    turnOffWorkflows: (signal?: AbortSignal) => Promise<void>,
    signal?: AbortSignal,
): Promise<AutomationV3HostedEscrowSetting> {
    const hostedWorkflowCustodyBrokerDigest = enabled ? await readBrokerDigestToRemember(account, signal) : null;
    const storeAllow = () => account.mutateRawSettings(
        raw => ({ ...raw, hostedWorkflowCustodyAllowed: enabled, hostedWorkflowCustodyBrokerDigest }), signal ? { signal } : undefined);
    if (!enabled) {
        await storeAllow();
        await turnOffWorkflows(signal);
    }
    const home = await setAutomationHostedEscrowSetting(account.credentials, { enabled }, account, signal);
    if (home.enabled) await storeAllow();
    return home;
}
