import { isPluginError, PluginError, type DeploymentTargetDatabaseRuntimeV1 } from '@happier-dev/plugin-sdk';
import {
    DATABASE_OPERATION_NAMES_V1,
    type DatabaseDescriptorV1,
    type DatabaseManagedDeploymentTargetV1,
    type DatabaseOperationInputV1,
} from '@happier-dev/plugin-sdk/database';
import {
  admitPostgresqlWorkbenchStatement, decodePostgresqlObjectRowsV1, executePostgresqlOperation, fitDatabaseOperationResult, postgresqlParameter,
  PostgresqlInputError, PostgresqlOperationError, postgresqlFailureCause,
} from '@happier-dev/databases/postgresql';
import { readSupabaseSessionPooler } from './operations.js';
import { openSupabaseReadOnlyTransport } from './transport.js';

// Management API answers carry no field metadata, so opening a table needs a login of its own.
const unavailable = { ok: false, status: 'unavailable', code: 'read_role_setup_required',
  reason: 'Without a read-only login, Supabase only lists tables and runs read-only SQL. Set one up to open tables and statistics.' } as const;

function isCatalogRead(operation: DatabaseOperationInputV1['operation']) {
  return operation === 'schemas.list' || operation === 'relations.list';
}

function encodeParameter(parameter: ReturnType<typeof postgresqlParameter>) {
  // PostgreSQL bytea text encoding at the JSON-only HTTP boundary.
  return parameter instanceof Uint8Array
    ? `\\x${Array.from(parameter, byte => byte.toString(16).padStart(2, '0')).join('')}` : parameter;
}

function descriptor(target: DatabaseManagedDeploymentTargetV1, placement: DatabaseDescriptorV1['placement']): DatabaseDescriptorV1 {
  return { target, label: target.database, engine: 'postgresql', origin: { label: 'Supabase' }, placement,
    capabilities: DATABASE_OPERATION_NAMES_V1.map(operation => isCatalogRead(operation)
      || operation === 'describe' || operation === 'statement.run'
      ? { operation, available: true }
      : { operation, available: false, code: unavailable.code, reason: unavailable.reason }) };
}

// Supabase CLI's InternalSchemas list for `db dump`, excluding PostgreSQL system schemas.
// https://pkg.go.dev/github.com/supabase/cli/v2/internal/utils#pkg-variables
const providerSchemas = new Set([
  '_analytics', '_realtime', '_supavisor', 'auth', 'extensions', 'pgbouncer', 'realtime',
  'storage', 'supabase_functions', 'supabase_migrations', 'cron', 'dbdev', 'graphql',
  'graphql_public', 'net', 'pgsodium', 'pgsodium_masks', 'pgtle', 'repack', 'tiger',
  'tiger_data', 'topology', 'vault',
]);

// Supabase installs these in `extensions` during database bootstrap, including when postgres owns them.
// https://github.com/supabase/postgres/blob/develop/migrations/schema-15.sql
const providerBootstrapExtensions = new Set(['pg_stat_statements', 'pgcrypto', 'uuid-ossp']);

const backupOwnershipSql = `
  WITH namespaces AS (
    SELECT oid, nspname, nspowner FROM pg_catalog.pg_namespace
    WHERE left(nspname::text, 3) <> 'pg_' AND nspname <> 'information_schema'
  )
  SELECT 'schema' AS kind, n.nspname AS name, n.nspname AS schema,
         pg_catalog.pg_get_userbyid(n.nspowner) AS owner, NULL::text AS count
  FROM namespaces n
  UNION ALL
  SELECT 'extension', e.extname, n.nspname, pg_catalog.pg_get_userbyid(e.extowner), NULL::text
  FROM pg_catalog.pg_extension e JOIN namespaces n ON n.oid = e.extnamespace
  UNION ALL
  SELECT 'object', NULL::name, n.nspname, pg_catalog.pg_get_userbyid(o.refobjid), count(*)::text
  FROM pg_catalog.pg_shdepend o
  CROSS JOIN LATERAL pg_catalog.pg_identify_object(o.classid, o.objid, 0) obj
  JOIN namespaces n ON n.nspname = obj.schema
  WHERE o.dbid = (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database())
    AND o.refclassid = 'pg_catalog.pg_authid'::regclass AND o.deptype = 'o'
    AND NOT EXISTS (
      SELECT 1 FROM pg_catalog.pg_depend d
      WHERE d.classid = o.classid AND d.objid = o.objid AND d.objsubid = 0 AND d.deptype IN ('e', 'i')
    )
  GROUP BY n.nspname, o.refobjid`;

function isProviderOwner(owner: string): boolean {
  return owner === 'supabase_admin' || /^supabase_[a-z0-9_]+_admin$/u.test(owner);
}

export const supabaseDatabaseRuntime: DeploymentTargetDatabaseRuntimeV1 = {
  readFallbackWithoutDataRole: true,
  async readRoleEndpoint({ preparation, target }, context) {
    return readSupabaseSessionPooler(preparation, target.database, context);
  },
  async readBackupScope({ preparation, target }, context) {
    const transport = await openSupabaseReadOnlyTransport({ ...preparation, database: target.database }, context);
    if (!transport.ok) throw new PluginError({ code: transport.code, message: transport.reason });
    const records = await transport.execute({ sql: backupOwnershipSql, parameters: [] });
    const includedSchemas = new Set<string>();
    const excludedSchemas = new Set<string>();
    const projectExtensions: { name: string; schema: string }[] = [];
    const projectObjects = new Map<string, number>();
    const countObjects = (schema: string, count: number) => {
      projectObjects.set(schema, (projectObjects.get(schema) ?? 0) + count);
    };
    for (const { kind, name, schema, owner, count } of records) {
      if (typeof schema !== 'string' || typeof owner !== 'string') throw new PluginError({ code: 'provider_response_invalid' });
      const providerOwned = isProviderOwner(owner);
      if (kind === 'schema') {
        const managed = providerOwned || providerSchemas.has(schema) || /^_?timescaledb_/u.test(schema);
        (managed ? excludedSchemas : includedSchemas).add(schema);
      } else if (kind === 'extension' && typeof name === 'string') {
        const bootstrapExtension = schema === 'extensions' && providerBootstrapExtensions.has(name);
        if (!providerOwned && !bootstrapExtension) {
          projectExtensions.push({ name, schema });
          countObjects(schema, 1);
        }
      } else if (kind === 'object' && typeof count === 'string' && /^\d+$/u.test(count) && Number.isSafeInteger(Number(count))) {
        if (!providerOwned) countObjects(schema, Number(count));
      } else {
        throw new PluginError({ code: 'provider_response_invalid' });
      }
    }
    if (includedSchemas.size === 0) throw new PluginError({ code: 'provider_response_invalid' });
    return {
      includedSchemas: [...includedSchemas].sort(),
      includedExtensions: projectExtensions.filter(row => includedSchemas.has(row.schema)).map(row => row.name).sort(),
      excludedSchemas: [...excludedSchemas].sort().map(name => ({ name, projectObjectCount: projectObjects.get(name) ?? 0 })),
    };
  },
  async listTargets({ preparation, target, placement }, context) {
    const transport = await openSupabaseReadOnlyTransport(preparation, context);
    if (!transport.ok) return { targets: [], completeness: { complete: false, reason: 'transport_unproven' } };
    return { targets: [descriptor({ ...target, database: transport.database }, placement)], completeness: { complete: true } };
  },
  async open({ preparation, target, placement, access }, context) {
    if (access === 'write') throw new PluginError({ code: 'write_connection_setup_required' });
    const transport = await openSupabaseReadOnlyTransport({ ...preparation, database: target.database }, context);
    if (!transport.ok) throw new PluginError({ code: transport.reason });
    const selected = descriptor(target, placement);
    return { descriptor: selected, connection: {
      engine: 'postgresql',
      async execute(input, signal) {
        const operationSignal = signal ? AbortSignal.any([context.signal, signal]) : context.signal;
        if (operationSignal.aborted) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
        if (input.operation === 'describe') return { ok: true, operation: 'describe', descriptor: selected };
        const catalog = isCatalogRead(input.operation);
        try {
          if (catalog) return await executePostgresqlOperation(input, async statement => {
            const fields = statement.resultFields;
            if (!fields) throw new PluginError({ code: unavailable.code });
            const records = await transport.execute({ sql: statement.text, parameters: statement.values.map(encodeParameter) }, operationSignal);
            // Catalog SQL selects names and lossless text. Object key order is a provider detail.
            const rows = records.map(record => fields.map(({ name }) => {
              const cell = record[name];
              if (typeof cell === 'string' || cell === null) return cell;
              throw new PluginError({ code: 'provider_response_invalid' });
            }));
            return { fields, rows, command: 'SELECT', rowCount: rows.length };
          });
          if (input.operation !== 'statement.run' || input.mode !== 'read') return unavailable;
          const sql = admitPostgresqlWorkbenchStatement(input.statement.sql);
          const parameters = input.statement.parameters.map(value => encodeParameter(postgresqlParameter(value)));
          const startedAt = performance.now();
          const rows = await transport.execute({ sql, parameters }, operationSignal);
          const durationMs = performance.now() - startedAt;
          return fitDatabaseOperationResult(input, { ok: true, operation: 'statement.run',
            results: [{ ...decodePostgresqlObjectRowsV1(rows), durationMs }] });
        } catch (error) {
          // Aborting this HTTP request does not stop the provider's PostgreSQL backend.
          if (operationSignal.aborted) return { ok: false, status: 'outcome_unknown', code: 'database_outcome_unknown',
            cause: { source: 'transport', code: 'database_query_stopped_waiting', message: 'The query may still be running.' } };
          if (error instanceof PostgresqlOperationError) return error.failure;
          if (error instanceof PostgresqlInputError) return { ok: false, status: 'failed', code: error.code, reason: error.reason };
          const cause = postgresqlFailureCause(error);
          if (catalog && isPluginError(error)) return { ok: false, status: 'failed', code: error.code, cause };
          return { ok: false, status: 'failed', code: cause.source === 'engine' ? 'database_engine_error' : 'database_transport_error', cause };
        }
      },
      async close() {},
    } };
  },
};
