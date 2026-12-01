import type { DaemonDatabaseTransaction, DaemonDatabaseValue } from '@happier-dev/plugin-sdk/storage';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 as limits } from '@happier-dev/plugin-sdk/storage';

export function captureUpsert(table: string, fields: readonly string[], update: string) {
 const prefix = `INSERT INTO ${table}(${fields.join(',')})`;
 return {
  single: `${prefix} VALUES(${fields.map(() => '?').join(',')}) ${update}`,
  batch: `${prefix} SELECT ${fields.map((_, index) => `json_extract(value,'$[${index}]')`).join(',')} FROM json_each(?) WHERE true ORDER BY key ${update}`,
 };
}
/** Keep the host's statement bounds, including the JSON envelope and escaping. */
export async function writeCaptureRows(
 tx: DaemonDatabaseTransaction, upsert: ReturnType<typeof captureUpsert>, rows: Iterable<readonly DaemonDatabaseValue[]>,
 changedIds?: Set<string>,
): Promise<number> {
 const statement = changedIds ? `${upsert.batch} RETURNING id` : upsert.batch;
 const budget = limits.maximumInputBytes - Buffer.byteLength(statement);
 const rowLimit = changedIds ? Math.min(limits.maximumAffectedRows, limits.maximumResultRows) : limits.maximumAffectedRows;
 let values: string[] = [];
 let bytes = 2;
 let resultBytes = 0;
 let changes = 0;
 async function flush() {
  if (!values.length) return;
  const params = [`[${values.join(',')}]`];
  if (changedIds) {
   const changed = await tx.query<{ id: string }>(statement, params);
   changes += changed.length;
   for (const { id } of changed) changedIds.add(id);
  } else changes += (await tx.execute(statement, params)).changes;
  values = [];
  bytes = 2;
  resultBytes = 0;
 }
 for (const row of rows) {
  const encoded = JSON.stringify(row);
  const rowBytes = Buffer.byteLength(encoded);
  const id = String(row[0]);
  const idBytes = changedIds ? Buffer.byteLength(JSON.stringify({ id })) : 0;
  const separator = Number(values.length > 0);
  if (bytes + rowBytes + separator > budget || values.length === rowLimit ||
   resultBytes + idBytes + separator > limits.maximumResultBytes) await flush();
  // A detail near the input bound can fit its original binds but exceed it once JSON-escaped.
  if (rowBytes + 2 > budget || idBytes > limits.maximumResultBytes) {
   const result = await tx.execute(upsert.single, row);
   changes += result.changes;
   if (result.changes) changedIds?.add(id);
  }
  else {
   bytes += rowBytes + Number(values.length > 0);
   resultBytes += idBytes + Number(values.length > 0);
   values.push(encoded);
  }
 }
 await flush();
 return changes;
}
