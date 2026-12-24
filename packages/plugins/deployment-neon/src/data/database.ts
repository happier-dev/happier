import { PluginError, type DeploymentTargetDatabaseRuntimeV1, type DeploymentTargetPreparationBaseV1 } from '@happier-dev/plugin-sdk';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { builtinDatabaseCapabilities } from '@happier-dev/databases/capabilities';
import { record, request } from './provider.js';

/** One list of the linked branch: its computes or its databases. */
async function readBranch(preparation: DeploymentTargetPreparationBaseV1, kind: 'endpoints' | 'databases', context: PluginAccountActionContext) {
  if (!context.services.http) throw new PluginError({ code: 'client_required' });
  const { providerResourceId: project, providerEnvironment } = preparation.providerIdentity!;
  const { branchId } = preparation.providerEnvironment.selection;
  const branch = typeof branchId === 'string' ? branchId : providerEnvironment;
  const response = await request({ signal: context.signal, services: { http: context.services.http } },
    `/projects/${encodeURIComponent(project)}/branches/${encodeURIComponent(branch)}/${kind}`);
  const rows = response[kind];
  if (!Array.isArray(rows)) throw new PluginError({ code: 'provider_response_invalid' });
  return { branch, rows: rows.map(record) };
}

function descriptor(target: DatabaseDescriptorV1['target'], placement: DatabaseDescriptorV1['placement']): DatabaseDescriptorV1 {
  return { target, placement, label: 'database' in target ? target.database : 'Neon', engine: 'postgresql', origin: { label: 'Neon' },
    capabilities: [...builtinDatabaseCapabilities('postgresql')] };
}

export const neonDatabaseRuntime: DeploymentTargetDatabaseRuntimeV1 = {
  async readRoleEndpoint({ preparation, target }, context) {
    const { branch, rows } = await readBranch(preparation, 'endpoints', context);
    // A branch has one read-write compute; its host is the direct address, not the pooled one.
    const compute = rows.find(row => row.type === 'read_write' && row.branch_id === branch && row.disabled !== true);
    if (typeof compute?.host !== 'string') throw new PluginError({ code: 'database_connection_unavailable',
      message: 'This Neon branch has no compute to connect to. Check the branch in Neon, then try again.' });
    const at = (host: string) => `postgresql://${host}/${encodeURIComponent(target.database)}`;
    const pooled = at(compute.host.replace('.', '-pooler.'));
    return { connectionString: at(compute.host), trust: 'verified',
      // DATABASE_URL is saved with the pooled address; the host then asks for the direct login instead of refusing it.
      readSupersededConnectionString: async () => pooled };
  },
  async listTargets({ preparation, target, placement }, context) {
    const { branch, rows } = await readBranch(preparation, 'databases', context);
    return { completeness: { complete: true }, targets: rows.map(database => {
      if (typeof database.name !== 'string' || !database.name || database.branch_id !== branch) {
        throw new PluginError({ code: 'provider_response_invalid' });
      }
      return descriptor({ ...target, database: database.name }, placement);
    }) };
  },
  async open() {
    // The host opens reads and writes at `readRoleEndpoint`.
    throw new PluginError({ code: 'database_transport_unavailable', message: 'Neon databases open through their direct address.' });
  },
};
