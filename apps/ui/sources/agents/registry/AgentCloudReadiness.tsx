import * as React from 'react';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { readControllerConnectedAccountReadiness } from '@/sync/ops/connectedAccounts/readControllerConnectedAccountReadiness';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { storage } from '@/sync/domains/state/storage';
import type { AgentCloudControllerProps, AgentCloudCredentialReadiness, AgentCloudUi } from './agentCloudUi';

/** The Where body resolves Account readiness only while its selected Cloud option is mounted. */
export function AgentCloudReadiness({ contribution, controllerProps }: Readonly<{
    contribution: AgentCloudUi;
    controllerProps: AgentCloudControllerProps;
}>) {
    const { scope, machineId, targetKey, controller, awaitingWake, awaitingPreparation } = controllerProps;
    const purpose = contribution.credentialPurpose;
    const [settled, setSettled] = React.useState<{ key: string; readiness: AgentCloudCredentialReadiness }>();
    const serverId = scope?.serverId;
    const accountId = scope?.accountId;
    const target = serverId && accountId && machineId && purpose
        && !awaitingWake && !awaitingPreparation && (controller === 'ready' || controller === 'unknown')
        ? JSON.stringify([serverId, accountId, machineId, targetKey, purpose.consumer, purpose.purpose])
        : null;

    React.useEffect(() => {
        if (!serverId || !accountId || !machineId || !purpose || !target) return;
        const lifetime = new AbortController();
        const signal = lifetime.signal;
        const settle = (readiness: AgentCloudCredentialReadiness) => {
            if (!signal.aborted) setSettled({ key: target, readiness });
        };
        void (async () => {
            const account = await captureLazyActionAccountContext(serverId, signal, undefined, { serverId, accountId });
            try {
                const machine = resolveServerScopedMachine(storage.getState(), serverId, machineId);
                const fact = await readControllerConnectedAccountReadiness({
                    account, machineId, machineAccess: machine?.access ?? null, purpose, signal,
                });
                account.assertCurrent();
                settle(fact ? { status: 'observed', fact } : { status: 'unavailable' });
            } finally {
                account.dispose();
            }
        })().catch(() => settle({ status: 'unavailable' }));
        return () => lifetime.abort();
    }, [accountId, machineId, purpose, serverId, target]);

    const credentialReadiness = !purpose ? undefined
        : target === null ? { status: 'unavailable' as const }
            : settled?.key === target ? settled.readiness : { status: 'checking' as const };
    return <contribution.Readiness {...controllerProps} credentialReadiness={credentialReadiness} />;
}
