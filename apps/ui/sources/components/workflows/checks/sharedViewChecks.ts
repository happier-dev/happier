import type { AutomationSharedChartCheckV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { listSharedChartChecks } from '@/sync/api/automations/apiAutomations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readDataViewCheckAdmission } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';

type CheckAdmission = Awaited<ReturnType<typeof readDataViewCheckAdmission>>;

export type SharedViewChecks = Readonly<{
    checks: readonly AutomationSharedChartCheckV1[];
    readAccess: (check: AutomationSharedChartCheckV1, signal: AbortSignal, machineId?: string) => Promise<CheckAdmission>;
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
            };
        } finally {
            account.dispose();
        }
    } finally {
        retirement.dispose();
    }
}
