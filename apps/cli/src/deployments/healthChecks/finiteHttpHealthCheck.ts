import {
    readCertificateHealthCheckV1 as readCertificate,
    readHttpHealthCheckV1 as readHttp,
    type AdmittedHttpHealthCheckV1,
    type HealthCheckFiniteLeafContextV1,
} from '@happier-dev/cli-common/deploymentHealth';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';
import { openPinnedHttpStream } from '@/network/pinnedHttp';

export type { AdmittedHttpHealthCheckV1, HealthCheckFiniteLeafContextV1 };

function reportIncomplete(kind: 'http' | 'certificate', error: unknown): void {
    logger.warnLocalFile('[Deployment health] HTTP observation incomplete',
        projectActionFailureCauseV1(error, `deployment.health.${kind}`, { allowUnknownErrorCode: false }));
}

export function readHttpHealthCheckV1(check: AdmittedHttpHealthCheckV1, context: HealthCheckFiniteLeafContextV1) {
    return readHttp(check, { ...context, reportIncomplete,
        readPrivateOrigin: context.readPrivateOrigin ?? (async ({ url, hostAddress, hostPort, headers, signal }) => {
            const response = await openPinnedHttpStream({ url, validatedAddresses: [hostAddress],
                connectPort: hostPort, headers, signal });
            response.cancel();
            return { status: response.status, headers: response.headers };
        }),
    });
}

export function readCertificateHealthCheckV1(check: AdmittedHttpHealthCheckV1, context: HealthCheckFiniteLeafContextV1) {
    return readCertificate(check, { ...context, reportIncomplete });
}
