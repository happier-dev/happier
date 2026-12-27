import { definitionList } from '@happier-dev/cli-common/output';

import type { ActionCliPresentation } from '@/cli/actions/commandPresentation';
import { actionCliEnvelopeKind } from '@/cli/actions/commandPresentationMetadata';
import { configuration } from '@/configuration';
import { printJsonEnvelope } from '@/cli/output/jsonEnvelope';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { readStoredCredentials } from '@/persistence';
import { AccessibleMachineAccessV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';

type MachineRow = Readonly<{
  id: string;
  active: boolean;
  revokedAt: number | null;
  replacedByMachineId: string | null;
}>;

function readMachineRows(payload: unknown, ownAccountId: string | null = null): ReadonlyArray<MachineRow & { ownerName: string }> {
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : null;
  const items = Array.isArray(record?.items) ? record.items : [];
  return items.flatMap((item) => {
    const row = item && typeof item === 'object' && !Array.isArray(item)
      ? item as Record<string, unknown>
      : null;
    if (!row || typeof row.id !== 'string') return [];
    const access = AccessibleMachineAccessV1Schema.safeParse(row.access);
    return [{
      id: row.id,
      active: row.active === true,
      revokedAt: typeof row.revokedAt === 'number' ? row.revokedAt : null,
      replacedByMachineId: typeof row.replacedByMachineId === 'string' ? row.replacedByMachineId : null,
      ownerName: access.success && access.data.custodian.accountId !== ownAccountId ? access.data.custodian.displayName.trim() : '',
    }];
  });
}

/**
 * Both CLI spellings present the same `machines.list` Action result. The
 * released singular spelling keeps its target-list projection and JSON envelope.
 */
export const MACHINES_LIST_PRESENTATION: ActionCliPresentation = {
  presentSuccess: async (payload, context) => {
    const legacy = context.command.path[0] === 'machine';
    const credentials = context.json ? null : await readStoredCredentials();
    const rows = readMachineRows(payload, credentials && readAccountIdFromToken(credentials.token));
    const machines = legacy ? rows.filter((row) => row.revokedAt === null && row.replacedByMachineId === null) : rows;
    if (context.json) {
      const kind = actionCliEnvelopeKind(context.command.path);
      const data = legacy
        ? machines.map(({ id, active }) => ({
          id,
          active,
          serverId: configuration.activeServerId,
          serverUrl: configuration.serverUrl,
        }))
        : machines.map(({ ownerName: _, ...row }): MachineRow => row);
      await printJsonEnvelope({ ok: true, kind, data: { machines: data } });
      return true;
    }
    console.log(machines.length
      ? definitionList(machines.map((machine) => ({
        label: machine.id,
        value: `${machine.revokedAt !== null ? 'revoked' : machine.active ? 'active' : 'inactive'}${
          machine.replacedByMachineId ? ` -> ${machine.replacedByMachineId}` : ''
        }${machine.ownerName ? `, belongs to ${machine.ownerName}` : ''}`,
      })))
      : '(no machines registered)');
    return true;
  },
};
