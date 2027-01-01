import * as React from 'react';
import { isHappierCloudServerUrl } from '@happier-dev/cli-common/happierCloud';
import { ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { AutomationV3HostedEscrowSettingAnswerSchema } from '@happier-dev/protocol/automations/automationApiV3';

import { ensureHostedTermsOptIn } from '@/components/account/auth/ensureHostedTermsOptIn';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { publishWorkflowTriggerPostWriteFailure } from '@/components/workflows/presentation/workflowPostWriteNotice';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { ServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { listWorkflowTriggerSets, saveUnheldTriggerSet } from '@/sync/domains/workflows/workflowTriggerActions';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readHostedWorkflowCustody, type HostedWorkflowCustodyChoice } from '@/sync/ops/settings/hostedWorkflowCustody';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

/** `unreadable` is its own answer. It never shows as off or on. */
type StoredChoice = 'loading' | 'unreadable' | HostedWorkflowCustodyChoice;

export type HostedWorkflowCustody = Readonly<{
    choice: StoredChoice;
    saving: boolean;
    saveFailed: boolean;
    /** Asks the person first. Resolves true only once both records hold the choice. */
    change: (enabled: boolean) => Promise<boolean>;
    retry: () => void;
}>;

function confirmHostedWorkflowCustody(enabled: boolean, homeServerUrl: string, signal: AbortSignal): Promise<boolean> {
    const happier = isHappierCloudServerUrl(homeServerUrl);
    return enabled
        ? Modal.confirm(
            t(happier ? 'workflows.triggers.custody.optIn.allowTitle' : 'workflows.triggers.custody.optIn.allowTitleHome'),
            t(happier ? 'workflows.triggers.custody.optIn.allowBody' : 'workflows.triggers.custody.optIn.allowBodyHome'),
            { cancelText: t('common.cancel'), confirmText: t('workflows.triggers.custody.optIn.allow'), signal },
        )
        : Modal.confirm(
            t(happier ? 'workflows.triggers.custody.optIn.stopTitle' : 'workflows.triggers.custody.optIn.stopTitleHome'),
            t(happier ? 'workflows.triggers.custody.optIn.stopBody' : 'workflows.triggers.custody.optIn.stopBodyHome'),
            { cancelText: t('common.cancel'), confirmText: t('workflows.triggers.custody.optIn.turnOff'), destructive: true, signal },
        );
}

async function readStoredChoice(binding: ServerCredentialAccountScopeBinding, signal: AbortSignal): Promise<HostedWorkflowCustodyChoice> {
    const account = await captureLazyActionAccountContext(binding.scope.serverId, signal, undefined, binding.scope);
    try {
        return await readHostedWorkflowCustody(account, signal);
    } finally {
        account.dispose();
    }
}

/**
 * The person's Allow covers the triggers they saved before it, so those are saved again as they are. One that can't be
 * saved is named here, and says so on its own page, with a Save.
 */
async function holdTriggersSavedBefore(scope: ServerAccountScope): Promise<void> {
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    try {
        const { accountLifetime } = account;
        const sets = await listWorkflowTriggerSets({ scope: 'account_all' }, { accountLifetime });
        const failed = (await Promise.all(sets.map(set => saveUnheldTriggerSet(set, accountLifetime, 'hosted').then(written => {
            if (written) publishWorkflowTriggerPostWriteFailure(written);
            return [];
        }, () => [set.name ?? t('workflows.page.untitled')])))).flat();
        if (failed.length > 0) Modal.alert(t('workflows.triggers.custody.refusals.keyChangedTitle'),
            t('workflows.triggers.custody.refusals.allowedNotAll', { workflows: joinList(failed) }));
    } finally {
        account.dispose();
    }
}

/**
 * The Account's choice to let its Home read and keep the encrypted Workflows it runs. This shows what is
 * stored and changes it through its one person-only Action. A null scope reads nothing.
 */
export function useHostedWorkflowCustody(scope: ServerAccountScope | null, homeServerUrl: string): HostedWorkflowCustody {
    const { binding, resolution, executeForPresentation, getSignal } = useMountedActionExecution(scope?.serverId);
    const [stored, setStored] = React.useState<Readonly<{ binding: typeof binding; choice: StoredChoice }>>({ binding, choice: 'loading' });
    const [save, setSave] = React.useState<'idle' | 'saving' | 'failed'>('idle');
    const [readCount, retry] = React.useReducer((count: number) => count + 1, 0);

    React.useEffect(() => {
        setSave('idle');
        if (!binding) return undefined;
        const controller = new AbortController();
        const retirement = binding.onRetire(() => controller.abort());
        const settle = (choice: StoredChoice) => { if (!controller.signal.aborted) setStored({ binding, choice }); };
        settle('loading');
        void readStoredChoice(binding, controller.signal).then(settle, () => settle('unreadable'));
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [binding, readCount]);

    const change = React.useCallback(async (enabled: boolean) => {
        const signal = getSignal();
        if (!binding || signal.aborted || !await confirmHostedWorkflowCustody(enabled, homeServerUrl, signal) || signal.aborted) return false;
        setSave('saving');
        try {
            // Happier Cloud refuses the save that arms until these Terms are accepted, so the first Allow asks.
            if (enabled && !await ensureHostedTermsOptIn({ serverId: binding.scope.serverId, expectedScope: binding.scope, contexts: ['hosted_secret_delegation'], signal })) {
                if (!signal.aborted) setSave('idle');
                return false;
            }
        } catch {
            if (!signal.aborted) setSave('failed');
            return false;
        }
        // The person just answered this surface's own question, so the executor doesn't ask it again.
        const result = await executeForPresentation(ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1, { enabled }, { confirmed: true }).catch(() => undefined);
        if (signal.aborted) return false;
        const accepted = result?.ok ? AutomationV3HostedEscrowSettingAnswerSchema.safeParse(result.result) : null;
        // A failed change can be stored in part, so a failure shows what is stored now.
        const choice = accepted?.success ? (accepted.data.enabled ? 'on' : 'off')
            : await readStoredChoice(binding, signal).catch(() => 'unreadable' as const);
        if (signal.aborted) return false;
        const changed = choice === (enabled ? 'on' : 'off');
        if (changed && enabled) {
            await holdTriggersSavedBefore(binding.scope).catch(() => {
                Modal.alert(t('workflows.triggers.custody.refusals.keyChangedTitle'), t('workflows.triggers.custody.refusals.allowedUnread'));
            });
        }
        if (signal.aborted) return changed;
        setStored({ binding, choice });
        setSave(changed ? 'idle' : 'failed');
        return changed;
    }, [binding, executeForPresentation, getSignal, homeServerUrl]);

    const choice = stored.binding === binding ? stored.choice : 'loading';
    return {
        choice: !binding && resolution.kind !== 'resolving' ? 'unreadable' : choice,
        saving: save === 'saving',
        saveFailed: save === 'failed',
        change,
        retry,
    };
}
