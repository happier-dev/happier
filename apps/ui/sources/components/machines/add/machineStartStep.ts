import * as React from 'react';
import { useHappierCopyFeedback } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { buildMachineAddHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { useClipboardWrite } from '@/hooks/ui/useClipboardWrite';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveCliInvokerNameForCurrentApp } from '@/sync/runtime/resolvePublicReleaseRing';
import { t } from '@/text';
import { runGuardedNavigation } from '@/utils/navigation/runGuardedNavigation';
import { fireAndForget } from '@/utils/system/fireAndForget';

/**
 * What a Home whose computers are all off needs next. `first`: a computer signed in but its background service never
 * ran (it has published no state yet). `thisComputer`: Desktop repairs the computer it runs on. `stopped`: turn one on.
 */
export type MachineStartStep = 'first' | 'thisComputer' | 'stopped';

/** Null when no command can start one: a created computer wakes through its provider. */
export function resolveMachineStartStep(machines: readonly Machine[], thisComputerMachineId: string | null): MachineStartStep | null {
    const own = machines.filter(machine => !machine.revokedAt && !machine.managedInputRuntime);
    if (own.length === 0) return null;
    if (own.some(machine => machine.id === thisComputerMachineId)) return 'thisComputer';
    return own.some(machine => machine.daemonStateVersion === 0) ? 'first' : 'stopped';
}

/** The step's words and its one action, for the Machines widget and Get set up alike. */
export function useMachineStartStepPresentation(step: MachineStartStep): Readonly<{
    title: string;
    reason: string;
    action: Readonly<{ label: string; onPress: () => void }>;
}> {
    const router = useRouter();
    const { copy, isCopied } = useHappierCopyFeedback();
    const writeClipboard = useClipboardWrite();
    const command = `${resolveCliInvokerNameForCurrentApp()} service install`;
    const copyCommand = React.useCallback(() => { void copy(() => writeClipboard(command)); }, [command, copy, writeClipboard]);
    const openSetup = React.useCallback(() => {
        const result = runGuardedNavigation(() => router.push(buildMachineAddHref({ path: 'thisComputer' }) as never));
        if (result !== true) fireAndForget(result, { tag: 'MachineStartStep.openSetup' });
    }, [router]);
    if (step === 'thisComputer') {
        return {
            title: t('sessionGettingStarted.title.startDaemon'),
            reason: t('sessionGettingStarted.steps.daemonInstall.description'),
            action: { label: t('setupOnboarding.openSetupAction'), onPress: openSetup },
        };
    }
    return {
        title: t(step === 'first' ? 'sessionGettingStarted.title.oneMoreStep' : 'sessionGettingStarted.title.machinesStopped'),
        reason: t(step === 'first' ? 'sessionGettingStarted.subtitle.oneMoreStep' : 'sessionGettingStarted.subtitle.machinesStopped', { command }),
        action: { label: t(isCopied() ? 'common.copied' : 'common.copy'), onPress: copyCommand },
    };
}
