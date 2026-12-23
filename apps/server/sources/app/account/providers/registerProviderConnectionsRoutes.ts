import { z } from 'zod/mini';
import { PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, ProviderConnectionsRowReadResponseV1Schema,
  ProviderConnectionsRowMutationV1Schema, ProviderConnectionsRowMutationResponseV1Schema,
} from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import type { Fastify } from '@/app/api/types';
import { createAccountScopedHttpEntityTagOnSend } from '@/app/api/utils/httpEntityTagOnSend';
import { asServerProtocolZod } from '@/app/api/utils/protocolComposableZodAdapter';
import { resolveApiHotEndpointRateLimit } from '@/app/api/utils/apiRateLimitCatalog';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { inReadSnapshot } from '@/storage/inTx';
import { isTransactionStorageError } from '@/storage/transactionErrors';
import { readProviderConnectionsRowInTx, writeProviderConnectionsRow } from './connectionRows';
import { readReservedAccountScopedKvRowMutationConflict } from '@/app/kv/reservedAccountScopedKvRow';
import { AccountSettingsPublicationConflict } from '@/app/accountSettings/writeAccountSettingsInTx';

const internal = z.strictObject({ error: z.literal('internal') });
const providerConnectionsEntityTagOnSend = createAccountScopedHttpEntityTagOnSend('provider-connections:v1');

/** Account identity comes only from authentication; public KV cannot address this singleton. */
export function registerProviderConnectionsRoutes(app: Fastify): void {
  const config = { rateLimit: resolveApiHotEndpointRateLimit(process.env, 'account.settings') };
  app.get(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { preHandler: app.authenticate, onSend: providerConnectionsEntityTagOnSend, config,
    schema: { response: { 200: asServerProtocolZod(ProviderConnectionsRowReadResponseV1Schema), 304: z.undefined(), 500: internal } },
  }, async (request, reply) => {
    try { return reply.send(await inReadSnapshot(tx => readProviderConnectionsRowInTx(tx, { accountId: request.userId }),
      { transactionClass: 'provider-catalog-read', singleStatementRead: true })); }
    catch (error) {
      if (isTransactionStorageError(error)) throw error;
      return reply.code(500).send({ error: 'internal' });
    }
  });
  app.post(PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, { preHandler: app.authenticate, config,
    schema: { body: asServerProtocolZod(ProviderConnectionsRowMutationV1Schema),
      response: { 200: asServerProtocolZod(ProviderConnectionsRowMutationResponseV1Schema), 500: internal } },
  }, async (request, reply) => {
    try {
      return reply.send(await writeProviderConnectionsRow({
        accountId: request.userId, authentication: readTeamOperationAuthenticationFromRequest(request), ...request.body,
      }));
    }
    catch (error) {
      const conflict = await readReservedAccountScopedKvRowMutationConflict(error);
      if (conflict) return reply.send(conflict);
      if (error instanceof AccountSettingsPublicationConflict) return reply.send(error.result.status === 'version_mismatch'
        ? { status: 'settings-conflict', revision: error.result.currentVersion } : { status: 'invalid-stored-content' });
      if (isTransactionStorageError(error)) throw error;
      return reply.code(500).send({ error: 'internal' });
    }
  });
}
