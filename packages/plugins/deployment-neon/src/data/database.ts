import { PluginError, type DeploymentTargetDatabaseRuntimeV1 } from '@happier-dev/plugin-sdk';
import type { DatabaseDescriptorV1, DatabaseFailureV1 } from '@happier-dev/plugin-sdk/database';
import {
  executePostgresqlOperation, PostgresqlInputError, PostgresqlOperationError, postgresqlFailureCause,
  compilePostgresqlSetupV1, decodePostgresqlSetupV1, postgresqlStatsExecutionOptions,
  type PostgresqlNativeResult, type PostgresqlQuery, type PostgresqlSetupFactsV1,
} from '@happier-dev/databases/postgresql';
import { record, request } from './provider.js';
import { openNeonReadOnlyTransport } from './transport.js';

const unsupported = (): DatabaseFailureV1 => ({ ok: false, status: 'unavailable', code: 'database_operation_unavailable',
  reason: 'The selected Neon transport supports read-only operations' });

const HEX_BYTES: readonly string[] = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'));
type BufferStaticLike = Readonly<{ from(buffer: ArrayBufferLike, byteOffset: number, byteLength: number): Readonly<{ toString(encoding: 'hex'): string }> }>;

function encodeByteaHex(bytes: Uint8Array): string {
  if (bytes.byteLength === 0) return '\\x';
  const bufferCtor = (globalThis as Readonly<{ Buffer?: BufferStaticLike }>).Buffer;
  if (bufferCtor) {
    return `\\x${bufferCtor.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('hex')}`;
  }
  const parts = new Array<string>(bytes.byteLength + 1);
  parts[0] = '\\x';
  for (let i = 0; i < bytes.byteLength; i += 1) {
    parts[i + 1] = HEX_BYTES[bytes[i]!]!;
  }
  return parts.join('');
}

function descriptor(target: DatabaseDescriptorV1['target'], placement: DatabaseDescriptorV1['placement']): DatabaseDescriptorV1 {
  return { target, placement, label: 'database' in target ? target.database : 'Neon', engine: 'postgresql', origin: { label: 'Neon' },
    capabilities: [
      { operation: 'schemas.list', available: true }, { operation: 'relations.list', available: true },
      { operation: 'relation.structure', available: true }, { operation: 'rows.read', available: true },
      { operation: 'cell.read', available: true }, { operation: 'statement.run', available: true },
      { operation: 'statement.explain', available: true },
      { operation: 'edits.apply', available: true },
      { operation: 'stats.read', available: true }, { operation: 'stats.enable', available: true },
    ] };
}

/** Validate the external driver's native frame; PostgreSQL types are decoded only by the shared dialect. */
function nativeResult(value: Record<string, unknown>): PostgresqlNativeResult {
  const invalid = (): never => { throw new PluginError({ code: 'provider_response_invalid' }); };
  if (!Array.isArray(value.fields) || !Array.isArray(value.rows)) return invalid();
  const fieldCount = value.fields.length;
  const fields: Array<{ name: string; dataTypeID: number }> = new Array(fieldCount);
  for (let i = 0; i < fieldCount; i += 1) {
    const field = record(value.fields[i]);
    if (typeof field.name !== 'string' || typeof field.dataTypeID !== 'number'
      || !Number.isSafeInteger(field.dataTypeID) || field.dataTypeID < 0) return invalid();
    fields[i] = { name: field.name, dataTypeID: field.dataTypeID };
  }
  const rawRows = value.rows;
  for (let r = 0; r < rawRows.length; r += 1) {
    const row = rawRows[r];
    if (!Array.isArray(row) || row.length !== fieldCount) return invalid();
    for (let c = 0; c < fieldCount; c += 1) {
      const cell = row[c];
      if (typeof cell !== 'string' && cell !== null) return invalid();
    }
  }
  if (typeof value.command !== 'string' || value.rowCount !== null
    && (typeof value.rowCount !== 'number' || !Number.isSafeInteger(value.rowCount) || value.rowCount < 0)
    || value.command === 'SELECT' && value.rowCount !== rawRows.length) return invalid();
  return { fields, rows: rawRows as Array<Array<string | null>>, command: value.command, rowCount: value.rowCount };
}

export const neonDatabaseRuntime: DeploymentTargetDatabaseRuntimeV1 = {
  async listTargets({ preparation, target, placement }, context) {
    if (!context.services.http) throw new PluginError({ code: 'client_required' });
    const project = preparation.providerIdentity!.providerResourceId;
    const branch = typeof preparation.providerEnvironment.selection.branchId === 'string'
      ? preparation.providerEnvironment.selection.branchId : preparation.providerIdentity!.providerEnvironment;
    const response = await request({ signal: context.signal, services: { http: context.services.http } },
      `/projects/${encodeURIComponent(project)}/branches/${encodeURIComponent(branch)}/databases`);
    if (!Array.isArray(response.databases)) throw new PluginError({ code: 'provider_response_invalid' });
    const targets = response.databases.map(value => {
      const database = record(value);
      if (typeof database.name !== 'string' || !database.name || database.branch_id !== branch) {
        throw new PluginError({ code: 'provider_response_invalid' });
      }
      return descriptor({ ...target, database: database.name }, placement);
    });
    return { targets, completeness: { complete: true } };
  },
  async open({ preparation, target, placement, access }, context) {
    const description = descriptor(target, placement);
    if (access === 'write') {
      const readDataRole = context.services.secrets.readDataRole;
      if (!readDataRole) throw new PluginError({ code: 'write_connection_setup_required' });
      const connectionString = await readDataRole({ role: 'write', signal: context.signal });
      if (!context.services.databaseEngines) throw new PluginError({ code: 'plugin_service_unavailable' });
      const connection = await context.services.databaseEngines.open('postgresql', {
        connectionString, access, signal: context.signal });
      return { descriptor: description, connection };
    }
    // Capture the admitted read login while OPEN owns credential custody.
    const selected = await openNeonReadOnlyTransport({ ...preparation, database: target.database }, context);
    const query = async (statement: Parameters<PostgresqlQuery>[0], signal: AbortSignal) => {
      if (!selected.ok) throw new PostgresqlOperationError(selected);
      const response = await selected.execute({ sql: statement.text,
        parameters: statement.values.map(value => value instanceof Uint8Array
          ? encodeByteaHex(value) : value) }, signal);
      if (!response.ok) throw new PostgresqlOperationError(response);
      return nativeResult(response.native);
    };
    let setup: Promise<PostgresqlSetupFactsV1> | undefined;
    const loadSetup = async (signal: AbortSignal) => {
      // Overlapping stats reads share the setup owned by this held transport.
      const facts = setup ??= query(compilePostgresqlSetupV1(), context.signal).then(decodePostgresqlSetupV1).catch(error => {
        setup = undefined;
        throw error;
      });
      if (signal === context.signal) return facts;
      let onAbort!: () => void;
      const cancelled = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
      });
      try { return await Promise.race([facts, cancelled]); }
      finally { signal.removeEventListener('abort', onAbort); }
    };
    return { descriptor: description, connection: {
      engine: 'postgresql',
      async execute(input, signal) {
        const operationSignal = signal && signal !== context.signal ? AbortSignal.any([context.signal, signal]) : context.signal;
        if (operationSignal.aborted) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
        if (input.operation === 'describe') return { ok: true, operation: 'describe', descriptor: description };
        if (input.operation === 'edits.apply' || input.operation === 'stats.enable'
          || input.operation === 'statement.run' && input.mode === 'write'
          || input.operation === 'statement.explain' && input.accessMode === 'write') return unsupported();
        try {
          const options = input.operation === 'stats.read'
            ? postgresqlStatsExecutionOptions(await loadSetup(operationSignal), input)
            : undefined;
          operationSignal.throwIfAborted();
          return await executePostgresqlOperation(input, statement => query(statement, operationSignal), options);
        } catch (error) {
          if (operationSignal.aborted) return { ok: false, status: 'cancelled', code: 'database_cancelled' };
          if (error instanceof PostgresqlOperationError) return error.failure;
          if (error instanceof PostgresqlInputError) return { ok: false, status: 'failed', code: error.code, reason: error.reason };
          const cause = postgresqlFailureCause(error);
          return { ok: false, status: 'failed', code: cause.source === 'engine' ? 'database_engine_error' : 'database_transport_error', cause };
        }
      },
      async close() {},
    } };
  },
};
