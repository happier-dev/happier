import {
  parseProjectLastOpenedMemoryKeyV1,
  ProjectLastOpenedMemoryValueV1Schema,
} from '@happier-dev/protocol/account/authoringMemory';
import { createAuthoringMemoryClient, type AuthoringMemoryClientInput } from '@/settings/authoringMemory/createAuthoringMemoryClient';

/** One Account list; canonical memory keys preserve qualified Home/Project rankings. */
export async function readProjectLastOpenedMemoryMap(input: AuthoringMemoryClientInput): Promise<ReadonlyMap<string, number>> {
  const client = await createAuthoringMemoryClient(input);
  const { rows } = await client.list();
  const projectRows = rows.flatMap(row => row.content !== null && parseProjectLastOpenedMemoryKeyV1(row.key)
    ? [{ key: row.key, content: row.content }] : []);
  const values = await client.openRows(projectRows);
  const rankings = new Map<string, number>();
  for (const [index, { key }] of projectRows.entries()) {
    if (rankings.has(key)) throw Object.assign(new Error('Duplicate Project recency row'), { code: 'project_last_opened_memory_duplicate' });
    rankings.set(key, ProjectLastOpenedMemoryValueV1Schema.parse(values[index]));
  }
  input.signal?.throwIfAborted();
  return rankings;
}
