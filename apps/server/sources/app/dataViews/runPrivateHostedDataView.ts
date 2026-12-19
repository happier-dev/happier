import type { DataView } from '@prisma/client';

import {
    PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, PrivateBrokerDataViewRunV1Schema, type PrivateBrokerDataViewRunV1,
} from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import type { CloudDataViewClaim } from '@/app/automations/automationCloudClaimService';
import { submitPrivateBrokerRequest } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { decryptString } from '@/modules/encrypt';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { readScheduledHostedAnalyticsAdmission } from './hostedAnalyticsViewAdmission';
import { sealHostedDataViewRunProjection } from './hostedDataViewRunProjection';
import { PrivateBrokerDataViewResultSchema } from './privateBrokerDataViewResult';
import { HostedDatabaseViewDefinitionSchema } from './hostedDatabaseViewDefinition';
import type { HostedReportDisplay } from './hostedDataViewReport';

export type PrivateHostedDataViewInput = Pick<
    DataView,
    'id' | 'accountId' | 'revision' | 'sourceKind' | 'hostedSourceCiphertext' | 'rowLimit' | 'outputBytesLimit'
>;

export async function runPrivateHostedDataView(view: PrivateHostedDataViewInput, claim: CloudDataViewClaim, env: NodeJS.ProcessEnv, signal: AbortSignal,
    digest = false) {
    const refuse = (code: string, cleanupCode?: string) => ({ ok: false as const, code, cleanupCode });
    const homeId = await readCurrentServerIdentityId(env);
    let databaseDefinition: unknown;
    let display: HostedReportDisplay | undefined;
    let analyticsAddress: PrivateBrokerDataViewRunV1['analyticsAddress'];
    if (view.sourceKind === 'database_query') {
        try {
            databaseDefinition = JSON.parse(decryptString(
                ['storage', 'dataViews', view.accountId, view.id], new Uint8Array(view.hostedSourceCiphertext),
            ));
        } catch {
            return refuse('data_view_source_unavailable');
        }
        if (digest) {
            const definition = HostedDatabaseViewDefinitionSchema.safeParse(databaseDefinition);
            if (!definition.success) return refuse('data_view_rearm_required');
            const { series, reportTable } = definition.data;
            if (reportTable === true && !series) display = { kind: 'table' };
            else if (series && reportTable === undefined) display = { kind: 'chart', series };
            else return refuse('data_view_rearm_required');
        }
    } else if (view.sourceKind === 'analytics_view') {
        const admitted = await readScheduledHostedAnalyticsAdmission(view, claim.requesterAccountId, env, digest);
        if (!admitted.ok) return refuse(admitted.code);
        analyticsAddress = admitted.address;
        if (admitted.display) display = { kind: 'analytics', definition: admitted.display };
    }
    const input = PrivateBrokerDataViewRunV1Schema.safeParse({
        homeId, accountId: claim.requesterAccountId, automationId: claim.automationId, triggerId: claim.triggerId,
        triggerRevision: claim.causeTriggerRevision, dataViewId: claim.dataViewId, dataViewRevision: claim.dataViewRevision,
        scheduledFor: claim.causeScheduledFor, leaseExpiresAt: claim.leaseExpiresAt.getTime(),
        databaseDefinition, analyticsAddress,
    });
    if (!input.success) return refuse('data_view_rearm_required');
    const answer = await submitPrivateBrokerRequest(PRIVATE_BROKER_DATA_VIEW_PRIVATE_RUN_HTTP_PATH_V1, input.data,
        PrivateBrokerDataViewResultSchema, signal);
    if (!answer.ok) return refuse(answer.errorCode ?? 'broker_operation_unavailable');
    const result = answer.result;
    if (result.kind === 'refusal') return refuse(result.code, result.cleanupCode);
    if (result.kind !== view.sourceKind) return refuse('data_view_rearm_required', result.cleanupCode);
    if (result.rowCount > view.rowLimit) {
        return refuse('data_view_output_limit_exceeded', result.cleanupCode);
    }
    const rawProjection = { sourceKind: result.kind, projection: result.projection } as const;
    if (digest) {
        const { freezeHostedDataViewReport } = await import('./hostedDataViewReport');
        const report = freezeHostedDataViewReport(view, claim.causeScheduledFor, rawProjection, display);
        if (report) {
            return {
                ok: true as const,
                projectionCiphertext: report.ciphertext,
                reportSnapshot: report.snapshot,
                rowCount: result.rowCount,
                metricSeries: result.metricSeries,
                display,
                cleanupCode: result.cleanupCode,
            };
        }
    }
    const projectionCiphertext = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, rawProjection);
    if (projectionCiphertext.byteLength > view.outputBytesLimit) {
        return refuse('data_view_output_limit_exceeded', result.cleanupCode);
    }
    return {
        ok: true as const,
        projectionCiphertext,
        reportSnapshot: undefined,
        rowCount: result.rowCount,
        metricSeries: result.metricSeries,
        display,
        cleanupCode: result.cleanupCode,
    };
}
