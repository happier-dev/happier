import { z } from 'zod/mini';
import { ACP_CATALOG_ROWS_ROUTE_V1, AcpCatalogRowReadResponseV1Schema, AcpCatalogRowMutationV1Schema,
    AcpCatalogRowMutationResponseV1Schema } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import type { Fastify } from '@/app/api/types';
import { createAccountScopedHttpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { inReadSnapshot } from '@/storage/inTx';
import { readConfiguredAgentCatalogRowInTx, mutateConfiguredAgentCatalogRow } from './configuredAgentRows';

const acpCatalogEntityTagOnSend = createAccountScopedHttpEntityTagOnSend('acp-catalog:v1');

export function registerConfiguredAgentRowsRoutes(app: Fastify): void {
    const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') };
    app.get(ACP_CATALOG_ROWS_ROUTE_V1, { preHandler: app.authenticate, onSend: acpCatalogEntityTagOnSend, config,
        schema: { response: { 200: asServerProtocolZod(AcpCatalogRowReadResponseV1Schema), 304: z.undefined() } },
    }, async (request, reply) => {
        return reply.send(await inReadSnapshot(tx => readConfiguredAgentCatalogRowInTx(tx, { accountId: request.userId }), {
            transactionClass: 'acp-catalog-read',
            singleStatementRead: true,
        }));
    });
    app.post(ACP_CATALOG_ROWS_ROUTE_V1, { preHandler: app.authenticate, config,
        schema: { body: asServerProtocolZod(AcpCatalogRowMutationV1Schema),
            response: { 200: asServerProtocolZod(AcpCatalogRowMutationResponseV1Schema) } },
    }, async (request, reply) => {
        return reply.send(await mutateConfiguredAgentCatalogRow({ accountId: request.userId, ...request.body,
            authentication: readTeamOperationAuthenticationFromRequest(request) }));
    });
}
