import { compareHomeGuestCliV1, readHomeGuestCliOfferV1 } from '@happier-dev/protocol/machines/managed/homeGuestCliV1';

import type { MachineCapabilitiesSnapshot } from '@/hooks/server/useMachineCapabilitiesCache';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { isMachineSelectableForFleet } from '@/sync/domains/machines/administration/fleetUnion';
import { resolveMachineFleetPresence, type MachineFleetPresence } from '@/sync/domains/machines/reachability/machineReachability';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import type { MachineCliUpdateFact } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import { buildRemoteCliUpdateItem } from './items/buildMachineUpdateItems';
import { buildUpdateItemId, type UpdateItem } from './items/updateItem';
import { readRemoteCliUpdateAdvertised } from './machineCapabilitySnapshots';
import { observeMachineUpdateRecord, signatureOfLastUpdate, type RunRecord } from './machineUpdateRuns';
import type { useMachineUpdateRuns } from './machineUpdateRuns';

export type RemoteMachineUpdateFacts = Readonly<{
    machine: Machine;
    name: string;
    online: boolean | null;
    fleetPresence: MachineFleetPresence;
    executionOnline: boolean | null;
    cliItem: UpdateItem;
    lastUpdateSignature: string;
}>;

export function hasRemoteMachineUpdateItems(metadataPresent: boolean, fleetPresence: MachineFleetPresence): boolean {
    return metadataPresent || fleetPresence.member;
}

/** What a Home says about the Happier it puts on the computers it makes. */
export type HomeGuestCliFacts = Parameters<typeof readHomeGuestCliOfferV1>[0];

/** What a computer that Happier made says about the Happier it runs; `null` for every other computer. */
export function readGuestCliFacts(machine: Pick<Machine, 'managedMachineRef' | 'metadata'>): MachineCliUpdateFact['guestCli'] {
    return machine.managedMachineRef
        ? { arch: machine.metadata?.arch ?? null, happyLibDir: machine.metadata?.happyLibDir ?? null } : null;
}

export function resolveHomeOffer(machine: Pick<MachineCliUpdateFact, 'platform' | 'happyCliVersion' | 'guestCli'>, home: HomeGuestCliFacts | null | undefined) {
    const offer = home && machine.guestCli ? readHomeGuestCliOfferV1(home, { os: machine.platform, arch: machine.guestCli.arch }) : undefined;
    const running = offer && compareHomeGuestCliV1({ happyLibDir: machine.guestCli?.happyLibDir, happyCliVersion: machine.happyCliVersion }, offer);
    return running ? { state: running === 'older' ? 'available' as const : 'upToDate' as const, version: offer.version } : null;
}

export const remoteCliUpdateItemId = (machineId: string) => buildUpdateItemId(machineId, { kind: 'happier-cli' });

/** Shared CLI classification; names and full Machine rows belong to presented detail only. */
export function buildRemoteMachineUpdateItem(
    machine: Pick<MachineCliUpdateFact, 'id' | 'online' | 'executionEligible' | 'platform' | 'happyCliVersion' | 'cliUpdate' | 'guestCli'>,
    run: RunRecord | undefined,
    snapshot: MachineCapabilitiesSnapshot | null,
    home: HomeGuestCliFacts | null | undefined,
): Readonly<{ cliItem: UpdateItem; lastUpdateSignature: string; executionOnline: boolean | null }> {
    const facts = machine.cliUpdate;
    const lastUpdateSignature = signatureOfLastUpdate(facts?.lastUpdate ?? null);
    const executionOnline = machine.online === false ? false : machine.executionEligible === false ? null : machine.online;
    const cliItem = buildRemoteCliUpdateItem({
        machineId: machine.id,
        title: t('updates.happierCliTitle'),
        online: executionOnline,
        platform: machine.platform,
        happyCliVersion: machine.happyCliVersion,
        facts,
        homeOffer: resolveHomeOffer(machine, home),
        remoteUpdateAdvertised: facts?.canUpdateRemotely === true ? readRemoteCliUpdateAdvertised(snapshot) : false,
        task: observeMachineUpdateRecord(run, { lastUpdateSignature }),
    });
    return { cliItem, lastUpdateSignature, executionOnline };
}

/**
 * Every other machine's Happier CLI row, from machine metadata alone (K5 `cliUpdate`, else the
 * `happyCliVersion` every released daemon writes) — no RPC, so the always-mounted summary and the
 * open surface both use it. Remote Update is offered only when the machine says it can update itself
 * (`canUpdateRemotely`) AND its daemon lists `cli.update.v1` among its `tool.systemTasks` kinds.
 */
export function buildRemoteMachineUpdateFacts(
    machines: readonly Machine[],
    thisMachineId: string | null,
    runs: ReturnType<typeof useMachineUpdateRuns>,
    /** Cached capability detects (never fetched here) — the `tool.systemTasks` kinds live there. */
    snapshots: ReadonlyMap<string, MachineCapabilitiesSnapshot | null>,
    accountScope: ServerAccountScope | null,
    home?: HomeGuestCliFacts | null,
    enrolledOnly = false,
): RemoteMachineUpdateFacts[] {
    const result: RemoteMachineUpdateFacts[] = [];
    // The one owner of names shown together: two machines that share a name get "· f98b".
    const names = resolveMachineDisplayNames(machines);
    for (const machine of machines) {
        if (machine.id === thisMachineId) continue;
        const fleetPresence = resolveMachineFleetPresence(accountScope, machine);
        if (!enrolledOnly && !hasRemoteMachineUpdateItems(Boolean(machine.metadata), fleetPresence)) continue;
        const online = fleetPresence.online;
        const executionEligible = isMachineSelectableForFleet(accountScope, machine);
        const { cliItem, lastUpdateSignature, executionOnline } = buildRemoteMachineUpdateItem({ id: machine.id, online, executionEligible,
            platform: machine.metadata?.platform ?? null,
            happyCliVersion: machine.metadata?.happyCliVersion || null, cliUpdate: machine.metadata?.cliUpdate ?? null,
            guestCli: readGuestCliFacts(machine),
        }, runs.get(remoteCliUpdateItemId(machine.id)), snapshots.get(machine.id) ?? null, home);
        result.push({ machine, name: names.get(machine.id) ?? machine.id, online, fleetPresence, executionOnline, cliItem, lastUpdateSignature });
    }
    return result.sort((a, b) => a.name.localeCompare(b.name));
}
