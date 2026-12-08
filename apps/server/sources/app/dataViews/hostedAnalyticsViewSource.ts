import type { DataView } from '@prisma/client';
import { z } from 'zod/mini';
import { createHostedAnalyticsService } from '@/app/deployments/hostedAnalyticsService';
import { decryptString, encryptString } from '@/modules/encrypt';

export const HostedAnalyticsViewSourceSchema = z.strictObject({
    operation: z.enum(['trend', 'breakdown', 'retention', 'funnel']),
    input: z.unknown(),
});

interface HostedAnalyticsViewSourceInput {
    readonly view: DataView;
    readonly expectedRevision: number;
    readonly requesterAccountId: string;
    readonly env: NodeJS.ProcessEnv;
    readonly signal: AbortSignal;
    readonly leaseExpiresAt: Date;
}

interface HostedAnalyticsViewSourceSuccess {
    readonly status: 200;
    readonly body: Readonly<{
        ok: true;
        projectionCiphertext: Uint8Array;
        rowCount: number;
    }>;
}

interface HostedAnalyticsViewSourceRefusal {
    readonly status: number;
    readonly body: Readonly<{ ok: false; code: string }>;
}

function refuse(status: number, code: string): HostedAnalyticsViewSourceRefusal {
    return { status, body: { ok: false, code } };
}

function countArrayItems(value: unknown): number {
    if (Array.isArray(value)) return value.length + value.reduce<number>((count, item) => count + countArrayItems(item), 0);
    if (value !== null && typeof value === 'object') {
        return Object.values(value).reduce<number>((count, item) => count + countArrayItems(item), 0);
    }
    return 0;
}

/** Execute a consented, revision-pinned native analytics source under the admitted Run requester. */
export async function runHostedAnalyticsViewSource(input: HostedAnalyticsViewSourceInput): Promise<HostedAnalyticsViewSourceSuccess | HostedAnalyticsViewSourceRefusal> {
    const { view, expectedRevision, requesterAccountId, env, signal, leaseExpiresAt } = input;
    if (view.sourceKind !== 'analytics_view') return refuse(400, 'invalid_data_view_source');
    if (view.invalidatedAt || view.revision !== expectedRevision) return refuse(409, 'data_view_revision_invalidated');
    if (!Number.isSafeInteger(view.rowLimit) || view.rowLimit < 1 || view.rowLimit > 1000
        || !Number.isSafeInteger(view.outputBytesLimit) || view.outputBytesLimit < 1 || view.outputBytesLimit > 65536) {
        return refuse(409, 'data_view_invalid_limits');
    }

    let source: z.output<typeof HostedAnalyticsViewSourceSchema>;
    try {
        source = HostedAnalyticsViewSourceSchema.parse(JSON.parse(decryptString(
            ['storage', 'dataViews', view.accountId, view.id], new Uint8Array(view.hostedSourceCiphertext),
        )));
    } catch {
        return refuse(409, 'data_view_source_unavailable');
    }

    const deadline = AbortSignal.timeout(Math.max(0, Math.min(20_000, leaseExpiresAt.getTime() - Date.now())));
    const querySignal = AbortSignal.any([signal, deadline]);
    if (querySignal.aborted) return refuse(signal.aborted ? 409 : 504, signal.aborted ? 'data_view_cancelled' : 'data_view_query_timeout');
    let onAbort: (() => void) | undefined;
    const aborted = new Promise<HostedAnalyticsViewSourceRefusal>(resolve => {
        onAbort = () => resolve(refuse(signal.aborted ? 409 : 504, signal.aborted ? 'data_view_cancelled' : 'data_view_query_timeout'));
        querySignal.addEventListener('abort', onAbort, { once: true });
    });
    const response = await Promise.race([
        createHostedAnalyticsService(env).queryHostedAnalytics(
            requesterAccountId, { authenticationAuthority: 'account_automation' }, source.operation, source.input, querySignal,
        ), aborted,
    ]).finally(() => { if (onAbort) querySignal.removeEventListener('abort', onAbort); });
    if (response.body.ok === false) return refuse(response.status, response.body.code);
    const rowCount = countArrayItems(response.body.result);
    if (rowCount > view.rowLimit) return refuse(413, 'data_view_row_limit_exceeded');
    const projectionCiphertext = encryptString(
        ['storage', 'dataViews', view.accountId, view.id, 'result'], JSON.stringify(response.body.result),
    );
    if (projectionCiphertext.byteLength > view.outputBytesLimit) return refuse(413, 'data_view_output_limit_exceeded');
    return { status: 200, body: { ok: true, projectionCiphertext, rowCount } };
}
