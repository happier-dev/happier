import { z } from 'zod/mini';
import {
    DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1, deploymentPageFileContentType, deploymentPageFileHeaders, validDeploymentPageEnvironmentId,
} from '@happier-dev/protocol/deployments/deploymentPageFileAddressesV1';
import type { Fastify } from '@/app/api/types';
import { PrivateStorageUnavailableError } from '@/storage/blob/files';
import { PrivateBinaryStorageUnavailableResponseV1Schema } from '@happier-dev/protocol/storage/binaryBlobV1';
import { readPublishedDeploymentPageFile } from '@/app/deployments/deploymentPagePublication';

export function registerDeploymentPageFileRoutes(app: Fastify) {
    app.get(DEPLOYMENT_PAGE_FILE_HTTP_PATH_V1, {
        config: { cors: false as const },
        schema: {
            params: z.object({ environmentId: z.string(), filename: z.string() }),
            response: {
                200: z.instanceof(Buffer),
                404: z.undefined(),
                503: PrivateBinaryStorageUnavailableResponseV1Schema,
            },
        },
    }, async (request, reply) => {
        const { environmentId, filename } = request.params;
        const contentType = deploymentPageFileContentType(filename);
        try {
            const file = contentType && validDeploymentPageEnvironmentId(environmentId)
                && await readPublishedDeploymentPageFile(environmentId, filename);
            if (!contentType || !file) return reply.header('Cache-Control', 'no-store').code(404).send();
            return reply.type(contentType).headers(deploymentPageFileHeaders).send(Buffer.from(file));
        } catch (error) {
            if (error instanceof PrivateStorageUnavailableError) {
                return reply.header('Cache-Control', 'no-store').code(503).send({ error: error.code, reason: error.reason });
            }
            throw error;
        }
    });
}
