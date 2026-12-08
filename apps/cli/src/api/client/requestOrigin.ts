import {
    createRequestOrigin,
    encodeRequestOrigin,
    REQUEST_ORIGIN_HEADER,
    type RequestOriginDeclaration,
    type RequestOriginProcess,
} from '@happier-dev/protocol/telemetryRequestOrigin';

import { readWebLatencyTracePoint } from '@/daemon/externalActions/webLatencyTrace';
import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';

function processRole(): RequestOriginProcess {
    // These are the entry points selected by the daemon and session-host spawn owners.
    if (process.argv[2] === 'session-host') return 'session-host';
    if (process.argv[2] === 'daemon' && process.argv[3] === 'start-sync') return 'daemon';
    return 'cli';
}

export function cliRequestOrigin(declaration?: RequestOriginDeclaration) {
    const env = sessionProcessEnvironment();
    return createRequestOrigin({
        process: processRole(),
        declaration,
        traceId: readWebLatencyTracePoint()?.requestId,
        captureStack: env.HAPPIER_WEB_LATENCY_TRACE === '1' || env.NODE_ENV === 'development'
            ? () => new Error().stack : undefined,
    });
}

export function requestOriginHeaders(declaration: RequestOriginDeclaration): Record<string, string> {
    return { [REQUEST_ORIGIN_HEADER]: encodeRequestOrigin(cliRequestOrigin(declaration)) };
}
