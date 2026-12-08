import axios from 'axios';
import { z } from 'zod';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { lazySchema } from '@happier-dev/protocol';

// Identity-only readers also consume these rows. Older relays omit replacement
// and revocation fields; absence retains their released meaning.
export const accountMachineSchema = lazySchema(() => z.object({
  id: z.string().min(1),
  active: z.boolean().optional(),
  revokedAt: z.number().nullable().optional(),
  replacedByMachineId: z.string().nullable().optional(),
  // Preserve malformed present values so encryption readers cannot mistake them
  // for the historical absence of a published key.
  dataEncryptionKey: z.unknown().optional(),
  metadata: z.string().optional(),
  metadataVersion: z.number().optional(),
  daemonState: z.string().nullable().optional(),
  daemonStateVersion: z.number().optional(),
}));
const accountMachineInventorySchema = lazySchema(() => z.array(accountMachineSchema));
export type AccountMachineInventoryRow = z.infer<typeof accountMachineSchema>;

/** One authenticated Account inventory read; labels never establish identity. */
export async function fetchAccountMachines(params: Readonly<{
  credentials: Readonly<{ token: string }>;
  timeoutMs?: number;
}>): Promise<readonly AccountMachineInventoryRow[] | null> {
  try {
    const response = await axios.get<unknown>(`${resolveServerHttpBaseUrl()}/v1/machines`, {
      headers: { Authorization: `Bearer ${params.credentials.token}` },
      timeout: params.timeoutMs && params.timeoutMs > 0 ? params.timeoutMs : 15_000,
    });
    const parsed = accountMachineInventorySchema.safeParse(response.data);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export class AccountMachineInventoryUnavailableError extends Error {
  readonly code = 'machine_inventory_unavailable';

  constructor() {
    super('The current machine inventory is unavailable.');
  }
}

/** Select machines that remain eligible as account targets, including offline machines. */
export async function listAccountMachineTargets(params: Readonly<{
  credentials: Readonly<{ token: string }>;
  limit?: number;
}>): Promise<readonly Readonly<{ id: string; active: boolean }>[]> {
  const machines = await fetchAccountMachines({ credentials: params.credentials });
  if (!machines) throw new AccountMachineInventoryUnavailableError();

  const seen = new Set<string>();
  const targets: { id: string; active: boolean }[] = [];
  for (const machine of machines) {
    if (machine.revokedAt != null || machine.replacedByMachineId != null) continue;
    const id = machine.id.trim();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    targets.push({ id, active: machine.active === true });
    if (params.limit !== undefined && targets.length >= params.limit) break;
  }
  return targets;
}
