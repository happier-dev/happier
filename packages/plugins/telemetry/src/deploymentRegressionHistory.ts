import { PluginError } from '@happier-dev/plugin-sdk';
import type { ActionsService } from '@happier-dev/plugin-sdk/actions';
import { withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';

type DeploymentAddress = { serverId: string; environmentId: string };
type ActionReadContext = { services: { actions: Pick<ActionsService, 'execute'> }; signal: AbortSignal };

export function deploymentRegressionHistory(context: ActionReadContext, address: DeploymentAddress) {
    const options = { signal: context.signal };
    return {
        async readPage(cursor: string | undefined) {
            const result = await context.services.actions.execute('deployments.receipts.list', {
                ...address, state: 'succeeded', orderBy: 'settledAt', ...(cursor ? { cursor } : {}),
            }, options);
            if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
                code: 'ok' in result ? result.error : 'approval_required',
            }), { phase: 'telemetry.regressions.history', causeKind: 'native_failure', error: result });
            return result;
        },
        async readSource(deploymentId: string) {
            const result = await context.services.actions.execute('deployments.receipts.get', {
                ...address, deploymentId, projection: 'investigation',
            }, options);
            if (!('ok' in result) || !result.ok) throw withActionFailureDiagnostic(new PluginError({
                code: 'ok' in result ? result.error : 'approval_required',
            }), { phase: 'telemetry.regressions.receipt', causeKind: 'native_failure', error: result });
            const investigation = result.investigation;
            if (!investigation?.sourceLabel) return undefined;
            return { label: investigation.sourceLabel, ...(investigation.source?.kind === 'repository'
                ? { projectSourceId: investigation.source.projectSourceId } : {}) };
        },
    };
}
