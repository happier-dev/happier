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
import { fitHostedTable } from './hostedDataViewEffect';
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
    let isTable = false;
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
        const definition = HostedDatabaseViewDefinitionSchema.safeParse(databaseDefinition);
        if (!definition.success) return refuse('data_view_rearm_required');
        const { series, reportTable } = definition.data;
        isTable = !series;
        if (digest) {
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
    const { freezeHostedDataViewReport } = digest ? await import('./hostedDataViewReport') : {};
    const provenance = result.kind === 'database_query' && result.sourceRevision !== undefined
        ? { sourceRevision: result.sourceRevision } : {};
    const report = <P extends typeof result.projection>(projection: P) => {
        const frozen = freezeHostedDataViewReport?.(view, claim.causeScheduledFor, { sourceKind: result.kind, projection, ...provenance }, display);
        return frozen ? { projection, ciphertext: frozen.ciphertext, snapshot: frozen.snapshot } : null;
    };
    const raw = <P extends typeof result.projection>(projection: P) => {
        const ciphertext = sealHostedDataViewRunProjection({ accountId: view.accountId, viewId: view.id }, { sourceKind: result.kind, projection, ...provenance });
        return ciphertext.byteLength <= view.outputBytesLimit ? { projection, ciphertext, snapshot: undefined } : null;
    };
    // A digest keeps only the report it can send. A bare source would be output nobody can open.
    const keep = <P extends typeof result.projection>(projection: P) => digest ? report(projection) : raw(projection);
    const table = result.kind === 'database_query' && isTable ? fitHostedTable(result.projection, keep) : undefined;
    const kept = table === undefined ? keep(result.projection) : table;
    if (!kept) {
        return refuse(digest && raw(result.projection) ? 'data_view_result_unavailable' : 'data_view_output_limit_exceeded',
            result.cleanupCode);
    }
    return {
        ok: true as const,
        projectionCiphertext: kept.ciphertext,
        reportSnapshot: kept.snapshot,
        rowCount: table?.projection.rows.length ?? result.rowCount,
        metricSeries: result.metricSeries,
        display,
        cleanupCode: result.cleanupCode,
    };
}
