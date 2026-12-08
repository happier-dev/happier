import {
    EXTERNAL_SESSION_STATUS_DEMAND_MAX_ENTRIES_V1,
    type ExternalSessionStatusDemandEntryV1,
} from '@happier-dev/protocol/sessions/external/statusDemandV1';
import { EphemeralUpdateSchema } from '@happier-dev/protocol/updates';

import { createExternalSessionStatusDemandBatcher } from './createExternalSessionStatusDemandBatcher';

export type ExternalSessionStatusDemandViewportEntry = ExternalSessionStatusDemandEntryV1 & Readonly<{
    serverId: string;
}>;

type DemandEmitter = Parameters<typeof createExternalSessionStatusDemandBatcher>[0]['emit'];
type DemandBatcher = ReturnType<typeof createExternalSessionStatusDemandBatcher>;
type DemandTransportRegistration = Readonly<{
    emit: DemandEmitter;
    batcher: DemandBatcher;
    machineActiveById: Map<string, boolean>;
}>;

const viewports = new Map<string, readonly ExternalSessionStatusDemandViewportEntry[]>();
const transports = new Map<string, DemandTransportRegistration>();

const DEMAND_PRIORITY = {
    loaded: 0,
    visible: 1,
    open: 2,
} as const;

function entryKeyForServer(entry: ExternalSessionStatusDemandViewportEntry): string {
    return `${entry.machineId.length}:${entry.machineId}|${entry.sessionId.length}:${entry.sessionId}|${entry.linkGeneration.length}:${entry.linkGeneration}`;
}

function hasViewportEntryForMachine(serverId: string, machineId: string): boolean {
    for (const entries of viewports.values()) {
        for (const entry of entries) {
            if (entry.serverId === serverId && entry.machineId === machineId) {
                return true;
            }
        }
    }
    return false;
}

function entriesForServer(serverId: string): ExternalSessionStatusDemandEntryV1[] {
    const byLink = new Map<string, ExternalSessionStatusDemandViewportEntry>();
    for (const entries of viewports.values()) {
        for (const entry of entries) {
            if (entry.serverId !== serverId) continue;
            const key = entryKeyForServer(entry);
            const current = byLink.get(key);
            if (!current || DEMAND_PRIORITY[entry.demand] > DEMAND_PRIORITY[current.demand]) {
                byLink.set(key, entry);
            }
        }
    }

    const selected: ExternalSessionStatusDemandEntryV1[] = [];
    for (const demand of ['open', 'visible', 'loaded'] as const) {
        for (const entry of byLink.values()) {
            if (entry.demand !== demand) continue;
            const { serverId: _serverId, ...transportEntry } = entry;
            selected.push(transportEntry);
            if (selected.length >= EXTERNAL_SESSION_STATUS_DEMAND_MAX_ENTRIES_V1) {
                return selected;
            }
        }
    }
    return selected;
}

function reconcileServer(
    serverId: string,
    precomputedEntries?: readonly ExternalSessionStatusDemandEntryV1[],
): void {
    const transport = transports.get(serverId);
    if (!transport) return;
    const entries = precomputedEntries ?? entriesForServer(serverId);
    const loaded: ExternalSessionStatusDemandEntryV1[] = [];
    const visible: ExternalSessionStatusDemandEntryV1[] = [];
    const open: ExternalSessionStatusDemandEntryV1[] = [];
    for (const entry of entries) {
        if (entry.demand === 'open') {
            open.push(entry);
        } else if (entry.demand === 'visible') {
            visible.push(entry);
        } else {
            loaded.push(entry);
        }
    }
    transport.batcher.replace({ loaded, visible, open });
}

export function registerExternalSessionStatusDemandTransport(
    serverId: string,
    emit: DemandEmitter,
): Readonly<{
    resend(): void;
    observeEphemeral(update: unknown): void;
    dispose(): void;
}> {
    const normalizedServerId = serverId.trim();
    const batcher = createExternalSessionStatusDemandBatcher({ emit });
    const machineActiveById = new Map<string, boolean>();
    const registration: DemandTransportRegistration = {
        emit,
        batcher,
        machineActiveById,
    };
    transports.set(normalizedServerId, registration);
    const initialEntries = entriesForServer(normalizedServerId);
    if (initialEntries.length > 0) {
        reconcileServer(normalizedServerId, initialEntries);
    }
    return {
        resend: () => {
            if (transports.get(normalizedServerId) === registration) {
                batcher.resend();
            }
        },
        observeEphemeral: (update: unknown) => {
            if (transports.get(normalizedServerId) !== registration) return;
            if (
                !update
                || typeof update !== 'object'
                || (update as Readonly<{ type?: unknown }>).type !== 'machine-activity'
            ) {
                return;
            }
            const parsed = EphemeralUpdateSchema.safeParse(update);
            if (!parsed.success || parsed.data.type !== 'machine-activity') return;
            const machineId = parsed.data.id;
            const wasActive = machineActiveById.get(machineId) === true;
            machineActiveById.set(machineId, parsed.data.active);
            if (
                parsed.data.active === true
                && !wasActive
                && hasViewportEntryForMachine(normalizedServerId, machineId)
                && entriesForServer(normalizedServerId).some((entry) => entry.machineId === machineId)
            ) {
                batcher.resend();
            }
        },
        dispose: () => {
            machineActiveById.clear();
            if (transports.get(normalizedServerId) === registration) {
                transports.delete(normalizedServerId);
            }
        },
    };
}

export function replaceExternalSessionStatusDemandViewport(
    viewportId: string,
    entries: readonly ExternalSessionStatusDemandViewportEntry[],
): void {
    const normalizedViewportId = viewportId.trim();
    if (!normalizedViewportId) return;
    if (entries.length > EXTERNAL_SESSION_STATUS_DEMAND_MAX_ENTRIES_V1) {
        throw new Error(
            `External session status-demand viewport exceeds ${EXTERNAL_SESSION_STATUS_DEMAND_MAX_ENTRIES_V1} entries`,
        );
    }
    const previousEntries = viewports.get(normalizedViewportId);
    if (entries.length === 0) {
        viewports.delete(normalizedViewportId);
    } else {
        viewports.set(normalizedViewportId, entries);
    }
    const affectedServerIds = new Set<string>();
    if (previousEntries) {
        for (const entry of previousEntries) {
            affectedServerIds.add(entry.serverId);
        }
    }
    for (const entry of entries) {
        affectedServerIds.add(entry.serverId);
    }
    for (const serverId of affectedServerIds) {
        reconcileServer(serverId);
    }
}

export function resetExternalSessionStatusDemandCoordinatorForTests(): void {
    viewports.clear();
    for (const transport of transports.values()) {
        transport.machineActiveById.clear();
    }
    transports.clear();
}
