import { deriveAutomationDefinitionDisplayV1 } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import type { AutomationSharedChartCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { listSharedChartChecks } from '@/sync/api/automations/apiAutomations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readDataViewCheckAdmission } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { addWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';

import { buildViewCheckWrite, type ViewCheckValue } from './viewCheck';

type CheckAdmission = Awaited<ReturnType<typeof readDataViewCheckAdmission>>;
type RunnableCheckAdmission = Extract<CheckAdmission, { kind: 'runnable' }>;

export type SharedViewChecks = Readonly<{
    checks: readonly AutomationSharedChartCheckV1[];
    readAccess: (check: AutomationSharedChartCheckV1, signal: AbortSignal, machineId?: string) => Promise<CheckAdmission>;
    makeMyOwn: (admission: RunnableCheckAdmission, name: string, value: ViewCheckValue, signal: AbortSignal) =>
        Promise<Awaited<ReturnType<typeof addWorkflowTrigger>> | Extract<ReturnType<typeof buildViewCheckWrite>, { ready: false }>>;
}>;

export async function readSharedViewChecks(artifactId: string, accountLifetime: ServerAccountScopeLifetime): Promise<SharedViewChecks> {
    const controller = new AbortController();
    const retirement = accountLifetime.onRetire(() => controller.abort());
    try {
        const account = await captureActionAccountTransport(accountLifetime.scope, controller.signal);
        try {
            const checks = await listSharedChartChecks(account.credentials, artifactId,
                { ...account, serverId: accountLifetime.scope.serverId }, controller.signal);
            controller.signal.throwIfAborted();
            return {
                checks,
                readAccess: (check, signal, machineId) => readDataViewCheckAdmission(check.chartRef, { accountLifetime, signal }, machineId),
                async makeMyOwn(admission, name, value, signal) {
                    const write = buildViewCheckWrite(admission.source, value, admission.machineId);
                    if (!write.ready) return write;
                    return await addWorkflowTrigger({
                        ...write.write, display: deriveAutomationDefinitionDisplayV1({ title: name }),
                    }, { accountLifetime, signal });
                },
            };
        } finally {
            account.dispose();
        }
    } finally {
        retirement.dispose();
    }
}
