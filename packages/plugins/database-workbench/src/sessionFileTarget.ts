import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { PluginError, type PluginInvocationContext, type DatabaseEnginesServiceV1 } from '@happier-dev/plugin-sdk';
import { decideDatabaseAccessV1, resolveDatabaseRequesterKindV1, summarizeDatabaseAccessV1 } from '@happier-dev/databases';
import type { DatabaseDescriptorV1, DatabaseOperationClassV1, DatabaseOperationInputV1, DatabaseOperationResultV1 } from '@happier-dev/plugin-sdk/database';
import { describeDatabaseConnection, executeDatabaseWorkbenchOperation } from './connection.js';

type SessionFileRead = Parameters<NonNullable<DatabaseEnginesServiceV1['readSessionFile']>>[0];

export async function readSessionFileTarget(input: DatabaseOperationInputV1, operation: DatabaseOperationClassV1,
    context: PluginInvocationContext) {
    const requester = resolveDatabaseRequesterKindV1(context);
    if (!requester) throw new PluginError({ code: 'database_target_unavailable' });
    const facts = { person: { mayWrite: false, editingOff: true }, agentAccess: 'none' as const, requester };
    const decision = decideDatabaseAccessV1({ ...facts, operation });
    if (!decision.ok) throw new PluginError({ code: decision.refusal });
    const engines = context.services.databaseEngines;
    if (!engines?.readSessionFile) throw new PluginError({ code: 'database_target_unavailable' });
    return engines.readSessionFile({ input, access: summarizeDatabaseAccessV1(facts) });
}

/** The Files executor calls this in the process that admitted the canonical file. */
export async function executeAdmittedSessionSqliteRead(request: SessionFileRead, file: Readonly<{
    path: string; placement: DatabaseDescriptorV1['placement']; signal?: AbortSignal;
    onCleanupFailure: (error: unknown) => void;
}>): Promise<DatabaseOperationResultV1> {
    const { input, access } = request;
    if (input.target.kind !== 'session_file') throw new PluginError({ code: 'database_target_unavailable' });
    file.signal?.throwIfAborted();
    const selected = describeDatabaseConnection(pathToFileURL(file.path).href);
    const { openSqliteConnection } = await import('./sqlite.js');
    const connection = await openSqliteConnection(file.path, { readOnly: true });
    const descriptor: DatabaseDescriptorV1 = { target: input.target, label: basename(file.path), ...selected,
        capabilities: [...selected.capabilities], access, origin: { label: input.target.path }, placement: file.placement };
    try {
        return input.operation === 'describe' ? { ok: true, operation: 'describe', descriptor }
            : await executeDatabaseWorkbenchOperation(descriptor, connection, input, file.signal);
    } finally {
        try { await connection.close(); } catch (error) { file.onCleanupFailure(error); }
    }
}
