import { mergeMachineSetupsV1, type MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { MachineSetupApplyInputV1, MachineSetupRemoveInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import { MachineSetupSourceEntryV1Schema } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import { MachineFirewallClosureReviewV1Schema, type MachineFirewallClosureReviewV1 } from '@happier-dev/protocol/machines/setup/machineFirewallV1';
import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/publicTypes';
import type { MachineSetupTargetSourcePresentations } from './machineSetupReview';

/** The kinds a setup review groups its changes under (lab `setup/review` Changes), in the lab's order. */
export const MACHINE_SETUP_CHANGE_KINDS = ['packages', 'files', 'users', 'ports', 'services', 'commands'] as const;
export type MachineSetupChangeKind = (typeof MACHINE_SETUP_CHANGE_KINDS)[number];

export type MachineSetupChangeLine = Readonly<{
    /** Every target that makes this exact change; a change several Machines share is one line. */
    machineIds: readonly string[];
    /** The exact native operand ("apt · docker-ce 27.3", "happier → docker", "$ corepack enable"). */
    operand?: string;
    /** Literal config bytes carried by a file effect in the reviewed Plan. */
    fileContent?: string;
    /** Public host ports the firewall leaves reachable from outside. */
    publicPorts?: readonly number[];
    /** What the firewall does to the ports that are open now, each with the program that uses it. */
    openPorts?: Readonly<{ effect: 'closes' | 'staysOpen'; ports: MachineFirewallClosureReviewV1['closes'] }>;
    /** A firewall change that exposes nothing publicly or whose open ports can't be read, or a Machine restart: said in words, not as an operand. */
    note?: 'firewall' | 'firewallUnread' | 'reboot';
    removes: boolean;
}>;

export type MachineSetupChangeGroup = Readonly<{
    kind: MachineSetupChangeKind;
    lines: readonly MachineSetupChangeLine[];
    /** Distinct changes: packages count their packages (a package source counts none); every other kind counts its lines. */
    added: number;
    removed: number;
}>;

// Remove carries source copies for review context, never as executable setup operands.
export type MachineSetupReviewChangeTarget = MachineSetupApplyInputV1['targets'][number] | MachineSetupRemoveInputV1;

/** A setup's scripts as the review's Custom commands lines: the exact commands, as the person approves them. */
export function machineSetupScriptCommandLines(scripts: readonly Readonly<{ body: string }>[] | undefined, machineIds: readonly string[] = []): MachineSetupChangeLine[] {
    return (scripts ?? []).filter(script => script.body.trim()).map(script => ({ machineIds, operand: `$ ${script.body.trim()}`, removes: false }));
}

export function machineSetupToolchainFileLines(toolchain: MachineSetupV1['toolchain']): MachineSetupChangeLine[] {
    return toolchain ? [{ machineIds: [], operand: `${toolchain.adapterId} · ${toolchain.config}`, removes: false }] : [];
}

/** Count the same Plan operands that the grouped review describes. */
export function countMachineSetupTargetChanges(
    target: MachineSetupReviewChangeTarget,
    sourcePresentations?: MachineSetupTargetSourcePresentations,
): number {
    let count = 0;
    visitMachineSetupTargetChanges(target, (_kind, _line, weight) => { count += weight ?? 1; }, sourcePresentations);
    return count;
}

/**
 * Local source copies used only for review presentation. Opaque preset entries
 * need the exact caller projection supplied by the Plan; direct and bundled
 * entries are already safe action-wire source bodies.
 */
export function readMachineSetupTargetOpenedSources(
    target: MachineSetupReviewChangeTarget,
    sourcePresentations?: MachineSetupTargetSourcePresentations['sources'],
) {
    if (sourcePresentations) {
        return sourcePresentations.flatMap((presentation) =>
            presentation.kind === 'opened' ? [presentation.source] : [],
        );
    }
    return target.sources.flatMap((source) => {
        const local = MachineSetupSourceEntryV1Schema.safeParse(source);
        return local.success ? [local.data] : [];
    });
}

/** The indexed form preserves the Plan's source identity for app review facts. */
export function readMachineSetupTargetOpenedSource(
    target: MachineSetupReviewChangeTarget,
    sourceIndex: number,
    sourcePresentations?: MachineSetupTargetSourcePresentations['sources'],
) {
    if (sourcePresentations) {
        const presentation = sourcePresentations[sourceIndex];
        return presentation?.kind === 'opened' ? presentation.source : null;
    }
    const local = MachineSetupSourceEntryV1Schema.safeParse(target.sources[sourceIndex]);
    return local.success ? local.data : null;
}

type LineFacts = Omit<MachineSetupChangeLine, 'machineIds'> & Readonly<{ machineId: string }>;

/**
 * What a reviewed setup changes, grouped by kind across its targets, from the exact effects Plans (and removal Plans)
 * that Apply carries. The same change on several Machines is one line naming them all. Presentation only: the Plan
 * stays the authority for what runs.
 */
export function groupMachineSetupChanges(
    targets: readonly MachineSetupReviewChangeTarget[],
    sourcePresentations?: readonly MachineSetupTargetSourcePresentations[],
): MachineSetupChangeGroup[] {
    const groups = new Map<MachineSetupChangeKind, { lines: Map<string, { machineIds: string[]; seenMachineIds: Set<string> } & MachineSetupChangeLine>; weights: Map<string, number>; added: number; removed: number }>();
    const add = (kind: MachineSetupChangeKind, { machineId, ...change }: LineFacts, weight = 1) => {
        const group = groups.get(kind) ?? { lines: new Map(), weights: new Map(), added: 0, removed: 0 };
        groups.set(kind, group);
        const key = JSON.stringify([change.removes, change.operand, change.fileContent, change.publicPorts, change.openPorts, change.note]);
        const previousWeight = group.weights.get(key) ?? 0;
        const nextWeight = Math.max(previousWeight, weight);
        group.weights.set(key, nextWeight);
        if (change.removes) group.removed += nextWeight - previousWeight; else group.added += nextWeight - previousWeight;
        const known = group.lines.get(key);
        if (known) {
            if (!known.seenMachineIds.has(machineId)) {
                known.seenMachineIds.add(machineId);
                known.machineIds.push(machineId);
            }
            return;
        }
        group.lines.set(key, { ...change, machineIds: [machineId], seenMachineIds: new Set([machineId]) });
    };
    const presentationsByTarget = sourcePresentations
        ? (() => {
            const index = new Map<string, MachineSetupTargetSourcePresentations>();
            for (const presentation of sourcePresentations) {
                const key = `${presentation.homeId}\u0000${presentation.machineId}`;
                if (!index.has(key)) index.set(key, presentation);
            }
            return index;
        })()
        : undefined;
    for (const target of targets) visitMachineSetupTargetChanges(
        target,
        add,
        presentationsByTarget?.get(`${target.homeId}\u0000${target.machineId}`),
    );
    return MACHINE_SETUP_CHANGE_KINDS.flatMap(kind => {
        const group = groups.get(kind);
        return group
            ? [{ kind, lines: [...group.lines.values()].map(({ seenMachineIds: _seen, ...line }) => line), added: group.added, removed: group.removed }]
            : [];
    });
}

/** The Machine's administrator access doesn't let Happier look at its open ports before this firewall change. */
export function hasUnreadFirewallPorts(target: MachineSetupReviewChangeTarget): boolean {
    return 'recipePlans' in target && target.recipePlans.some(({ plan }) => plan.steps.some((step, index) =>
        step.kind === 'firewall' && plan.nativeFacts[index]?.reason === 'needs_admin_to_check'));
}

/** One projection of executable Plan facts; presentation never parses or resolves toolchain config. */
function visitMachineSetupTargetChanges(target: MachineSetupReviewChangeTarget,
    add: (kind: MachineSetupChangeKind, change: LineFacts, weight?: number) => void,
    presentations?: MachineSetupTargetSourcePresentations,
): void {
    if ('recipePlans' in target) {
        const openedSources = readMachineSetupTargetOpenedSources(target, presentations?.sources);
        const merged = mergeMachineSetupsV1(openedSources.map(source => source.setup));
        if (merged.ok) {
            const { toolchain, scripts } = merged.setup;
            for (const { machineIds: _machineIds, ...line } of machineSetupToolchainFileLines(toolchain)) {
                add('files', { ...line, machineId: target.machineId });
            }
            // A prepared review lists exactly the Plan's scripts; a bare Apply input lists its own source bodies.
            const lines = presentations?.scripts
                ? presentations.scripts.map(script => 'body' in script ? `$ ${script.body.trim()}` : resolvePluginLocalizedStringV2Text(script.label))
                : machineSetupScriptCommandLines(scripts).flatMap(line => line.operand ? [line.operand] : []);
            for (const operand of lines) add('commands', { machineId: target.machineId, operand, removes: false });
        }
    }
    const plans = [
        ...('recipePlans' in target ? target.recipePlans.map(recipe => ({ plan: recipe.plan, removal: false })) : []),
        ...(target.removalPlans ?? []).map(removal => ({ plan: removal.plan, removal: true })),
    ];
    for (const { plan, removal } of plans) {
        for (const [index, step] of plan.steps.entries()) {
            const satisfied = plan.nativeFacts[index]?.status === 'satisfied';
            // A preceding effect can invalidate a satisfied script check. All
            // admitted bytes stay reviewable, including on a later Apply.
            if (satisfied && step.kind !== 'script') continue;
            const removes = removal || ('state' in step && step.state === 'absent');
            const consequence = resolvePluginLocalizedStringV2Text(step.review?.description);
            const line = (operand: string) => ({ machineId: target.machineId,
                operand: [operand, consequence].filter(Boolean).join(' · '), removes });
            switch (step.kind) {
                case 'package':
                    add('packages', line(`${step.manager} · ${step.packages.map(item => [item.version ? `${item.name} ${item.version}` : item.name, item.kind, item.source, item.scope].filter(Boolean).join(' · ')).join(', ')}`),
                        step.packages.length);
                    break;
                case 'chromeForTestingArchive':
                    add('packages', line(`Chrome for Testing ${step.updateTo}`));
                    break;
                case 'coderPackage':
                    add('packages', line('Coder · .deb'));
                    break;
                case 'railpackArchive':
                    add('packages', line(`Railpack ${step.version}`));
                    break;
                case 'cloudflaredArchive':
                    add('packages', line(`cloudflared ${step.version}`));
                    break;
                case 'packageSource':
                    // Where packages come from, listed with them but not one to install.
                    add('packages', line(`${step.manager} · ${step.url}${step.manager === 'apt' ? ` ${step.suite}` : ''}`), 0);
                    break;
                case 'file': {
                    if (step.state === 'absent') {
                        add('files', line(step.path));
                        break;
                    }
                    const mode = step.mode.toString(8).padStart(4, '0');
                    add('files', { ...line(`${step.path} · ${mode}`),
                        ...(step.content?.kind === 'literal' ? { fileContent: step.content.value } : {}) });
                    break;
                }
                case 'directory':
                    add('files', line(step.path.endsWith('/') ? step.path : `${step.path}/`));
                    break;
                case 'user':
                    add('users', line(step.supplementaryGroups?.length ? `${step.username} → ${step.supplementaryGroups.join(', ')}` : step.username));
                    break;
                case 'group':
                    add('users', line(step.members.length ? `${step.members.join(', ')} → ${step.name}` : step.name));
                    break;
                case 'workspaceAccess':
                case 'pathTraversal':
                    add('users', line(`${step.agentUsername} → ${step.path}`));
                    break;
                case 'firewall': {
                    const opened = (step.exposures ?? []).filter(exposure => exposure.exposure === 'public');
                    const fact = plan.nativeFacts[index];
                    const review = removes ? undefined : MachineFirewallClosureReviewV1Schema.safeParse(fact?.facts.firewallClosure).data;
                    if (review) {
                        // A port opened here that no program uses yet is open afterwards too.
                        const unused = opened.filter(exposure => !review.staysOpen.some(open =>
                            open.port === exposure.hostPort && open.protocol === exposure.protocol));
                        const staysOpen = [...review.staysOpen, ...unused.map(({ protocol, hostPort }) => ({ protocol, port: hostPort }))]
                            .sort((a, b) => a.port - b.port);
                        if (review.closes.length) add('ports', { machineId: target.machineId, removes,
                            openPorts: { effect: 'closes', ports: review.closes } }, 0);
                        add('ports', { machineId: target.machineId, removes, ...(staysOpen.length
                            ? { openPorts: { effect: 'staysOpen', ports: staysOpen } } : { note: 'firewall' }) });
                        break;
                    }
                    if (!removes && fact?.reason === 'needs_admin_to_check')
                        add('ports', { machineId: target.machineId, note: 'firewallUnread', removes }, 0);
                    const ports = [...new Set(opened.map(exposure => exposure.hostPort))].sort((a, b) => a - b);
                    add('ports', ports.length ? { machineId: target.machineId, publicPorts: ports, removes }
                        : { machineId: target.machineId, note: 'firewall', removes });
                    break;
                }
                case 'serviceUnit':
                    add('services', line(step.unit));
                    break;
                case 'reboot':
                    add('services', { machineId: target.machineId, note: 'reboot', removes: false });
                    break;
                case 'command':
                    add('commands', line(`$ ${[step.executable, ...step.args].join(' ')}`));
                    break;
                case 'script':
                    add('commands', line(step.body), satisfied ? 0 : 1);
                    if (step.check) add('commands', line(step.check.body), 0);
                    break;
            }
        }
    }

}
