import type { DatabaseRelationV1, DatabaseTaskEvidenceV1 } from '@happier-dev/plugin-sdk/database';
import type { SessionInputHandoffInputV1, SessionInputForgeEvidenceV1 } from '@happier-dev/plugin-sdk/sessions';
import { projectNativeJsonValueForTransport, ProtocolWorkspaceAddressV1Schema } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import type { WorkbenchControlBinding } from '../ui/models.js';
import { buildDatabaseFindingBriefV1 } from './brief.js';

export type DatabaseMigrationTask = Extract<DatabaseTaskEvidenceV1, { kind: 'setup' | 'connection' | 'migration' }>
    & Readonly<{ kind: 'migration' }>;

type HandoffDestination = Omit<SessionInputHandoffInputV1, 'input' | 'idempotencyKey'>;
type HandoffOptions = Readonly<{
    handoff: HandoffDestination | ((signal: AbortSignal) => Promise<HandoffDestination | null>);
    idempotencyKey(): string;
    onSettled?(execution: PluginUiActionControlExecution): void;
}>;

export type DatabaseDraftPlacement = Extract<
    NonNullable<SessionInputHandoffInputV1['newSession']>['seed']['placement'],
    { kind: 'exactTarget' }
>;

export function parseDatabaseWorktreeDraftPlacement(workspace: unknown): (DatabaseDraftPlacement & { directory: string }) | undefined {
    const parsed = ProtocolWorkspaceAddressV1Schema.safeParse(workspace);
    if (!parsed.success) return undefined;
    const { serverId, machineId, rootPath } = parsed.data;
    return { kind: 'exactTarget', serverId, machineId, directory: rootPath };
}

/** The Session Action owns destination, editable composition, admission and delivery. */
export function createDatabaseBriefHandoffControl(
    brief: (signal: AbortSignal) => BriefContent | null | Promise<BriefContent | null>,
    options: HandoffOptions,
): WorkbenchControlBinding {
    return {
        action: 'session.input.handoff',
        controller: {
            async prepare({ signal }) {
                if (signal.aborted) return null;
                const handoff = typeof options.handoff === 'function' ? await options.handoff(signal) : options.handoff;
                if (!handoff || signal.aborted) return null;
                const prepared = await brief(signal);
                if (!prepared || signal.aborted) return null;
                const input: SessionInputHandoffInputV1 = { ...handoff,
                    input: { text: prepared.text, forgeEvidence: prepared.evidence },
                    idempotencyKey: options.idempotencyKey() };
                return { input: projectNativeJsonValueForTransport(input) };
            },
            onSettled(execution) { options.onSettled?.(execution); },
        },
    };
}

type BriefContent = Readonly<{ text: string; evidence: SessionInputForgeEvidenceV1 }>;

export function createDatabaseMigrationHandoffControl(
    options: HandoffOptions & Readonly<{ task: DatabaseMigrationTask; view?: DatabaseRelationV1 }>,
): WorkbenchControlBinding {
    return createDatabaseBriefHandoffControl(() => {
        const brief = buildDatabaseFindingBriefV1(options.task);
        if (!options.view) return brief;
        const { database, schema, name } = options.view;
        const identifier = database ? [database, schema, name] : [schema, name];
        return { ...brief, text: `${brief.text}\n\nSelected view identifier: ${JSON.stringify(identifier)}` };
    }, options);
}
