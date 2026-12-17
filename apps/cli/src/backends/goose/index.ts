import { createCatalogDefinedAcpBackend, type CatalogDefinedAcpBackendOptions } from '@/agent/acp/catalog/createCatalogDefinedAcpBackend';
import { createCatalogDefinedAcpEntry } from '@/agent/acp/catalog/createCatalogDefinedAcpEntry';
import type { AgentCatalogEntry } from '../types';
import { GooseTransport } from './acp/transport';

export const agent = {
  ...createCatalogDefinedAcpEntry('goose'),
  getAcpBackendFactory: async () => {
    return (opts) => ({
      backend: createCatalogDefinedAcpBackend('goose', {
        ...(opts as CatalogDefinedAcpBackendOptions),
        transportHandler: new GooseTransport(),
      }),
    });
  },
} satisfies AgentCatalogEntry;
