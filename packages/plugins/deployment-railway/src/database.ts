import type { DeploymentTargetDatabaseRuntimeV1 } from '@happier-dev/plugin-sdk';
import type { DatabaseDescriptorV1, DatabaseManagedDeploymentTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { builtinDatabaseCapabilities } from '@happier-dev/databases/capabilities';
import { parseDatabaseConnectionUrl } from '@happier-dev/databases/connection';
import { engines, railway, railwayServiceUrl, readFailure, selectedService, type Engine } from './provider.js';

function descriptor(engine: Engine, target: DatabaseManagedDeploymentTargetV1,
  placement: DatabaseDescriptorV1['placement']): DatabaseDescriptorV1 {
  return { target, placement, engine, label: target.database, origin: { label: 'Railway' },
    capabilities: [...builtinDatabaseCapabilities(engine)] };
}

/** The selected service's private address; it names the engine and database. */
async function privateAddress(engine: Engine, service: ReturnType<typeof selectedService>, context: PluginAccountActionContext) {
  const value = await railway(context).project.readServiceVariable(service, engines[engine].privateVariable).catch(readFailure);
  if (!value) return null;
  try {
    const parsed = parseDatabaseConnectionUrl(value);
    return parsed.engine === engine && parsed.hostname ? { value, database: parsed.database } : null;
  } catch {
    return null;
  }
}

export function railwayDatabaseRuntime(engine: Engine): DeploymentTargetDatabaseRuntimeV1 {
  return {
    async readRoleEndpoint({ preparation }, context) {
      const service = selectedService(preparation);
      const [privateResult, proxiesResult] = await Promise.allSettled([
        privateAddress(engine, service, context),
        railway(context).project.listTcpProxies(service).catch(readFailure),
      ]);
      if (privateResult.status === 'rejected') throw privateResult.reason;
      const address = privateResult.value;
      if (!address) throw new PluginError({ code: 'database_connection_unavailable' });
      if (proxiesResult.status === 'rejected') throw proxiesResult.reason;
      const proxy = proxiesResult.value.find(candidate => candidate.applicationPort === engines[engine].port);
      if (!proxy) throw new PluginError({ code: 'database_public_networking_required',
        message: 'Turn on Public Networking for this database service in Railway, then try again. This gives the database a public address.',
        remediation: { kind: 'openUrl', url: railwayServiceUrl(service) } });
      const url = new URL(address.value);
      url.username = ''; url.password = ''; url.search = ''; url.hash = '';
      url.hostname = proxy.domain;
      url.port = String(proxy.proxyPort);
      // Railway's database templates sign their certificate with a CA generated inside the
      // container, for private names only. The public proxy keeps TLS but cannot prove the
      // server's identity (owner decision 2026-11-23).
      return { connectionString: url.toString(), trust: 'encrypted_unverified' };
    },
    async listTargets({ preparation, target, placement }, context) {
      const database = (await privateAddress(engine, selectedService(preparation), context))?.database;
      if (!database) return { targets: [], completeness: { complete: false, reason: 'transport_unproven' } };
      return { targets: [descriptor(engine, { ...target, database }, placement)], completeness: { complete: true } };
    },
    async open() {
      // The host opens reads and writes at `readRoleEndpoint`, over TLS with its declared trust.
      throw new PluginError({ code: 'database_transport_unavailable',
        message: 'Railway databases open through their declared public endpoint.' });
    },
  };
}
