import * as React from 'react';
import type { FeatureAvailabilityArm } from '@/hooks/server/resolveFeatureAvailabilityArm';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { PaneHeader } from '@/components/appShell/panes/PaneHeader';
import {
    PaneHeaderSlotProvider,
    PaneHeaderSlotScope,
    usePublishedPaneHeaderContent,
} from '@/components/appShell/panes/paneHeaderSlot';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { DetectedLocalServicesPane, type ServicesScope } from '@/components/sessions/localServices/DetectedLocalServicesPane';
import { WorktreePortsLine } from '@/components/sessions/localServices/WorktreePortsLine';
import type { LocalServicePublicPreviewSnapshotV1 } from '@happier-dev/protocol/local/services/public/v1';
import type { WorktreePortsResultV1 } from '@happier-dev/protocol/workspaces/projectSetup/worktreePortsV1';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { SurfaceStateSizeProvider } from '@/components/ui/surfaces/surfaceStateSize';
import {
    applyLocalServiceInventorySnapshot,
    createLocalServiceInventoryState,
    type LocalServiceInventoryRow,
} from '@/sync/domains/local/services/inventory/store';
import {
    applyLocalServiceLauncherSnapshot,
    createLocalServiceLauncherState,
    type LocalServiceLaunchTarget,
} from '@/sync/domains/local/services/launch';
import {
    applyLocalServicePublicPreviewSnapshot,
    createLocalServicePublicPreviewState,
} from '@/sync/domains/local/services/publicPreview/store';
import type { LocalServicePublicPreviewActions } from '@/components/sessions/localServices/publicPreviewActions';
import type { LocalServiceCapabilityDisabledReasons } from '@/components/sessions/localServices/useLocalServicePublicPreviewFeature';
import { createLocalServicePreviewState, type LocalServicePreviewRow, type LocalServicePreviewState } from '@/sync/domains/local/services/preview/store';
import { t } from '@/text';

/**
 * Dev-only specimen of the session's Local services pane (session-tabs lab S, services lab O) drawn
 * through the real `DetectedLocalServicesPane` with the lab's data: web (Vite) and storybook running,
 * docs ready to start. The pane's actions are local stand-ins (Open does nothing, Forget publishes the
 * same "Service hidden · Undo" notice the audited action does), so expand/collapse and the notice can
 * be captured frame by frame without a daemon.
 */
const MACHINE = 'machine-specimen';
const SESSION = 'session-specimen';
const STORYBOOK_SESSION = 'session-specimen-storybook';
const NOOP = async () => ({ status: 'succeeded' as const });

function inventoryRow(id: string, port: number, command: string): LocalServiceInventoryRow {
    return {
        id,
        machineId: MACHINE,
        address: { kind: 'loopback', host: '127.0.0.1', family: 'ipv4' },
        endpoint: { scheme: 'http', host: '127.0.0.1', port, probeState: 'ready', probedAt: 1_000 },
        port,
        protocol: 'tcp',
        detectedAt: 1_000,
        lastSeenAt: 1_000,
        state: 'listening',
        source: 'detected',
        labels: [],
        confidence: 'high',
        processOwnershipConfidence: 'high',
        workspaceAssociationConfidence: 'high',
        diagnostics: [],
        provenance: { process: { command } },
        presentation: { displayName: command === 'vite' ? 'Vite' : 'Storybook', addressLabel: `localhost:${port}` },
    };
}

function runningTarget(id: string, title: string, port: number, sessionId: string | undefined): LocalServiceLaunchTarget {
    return {
        id: `inventory:${id}`,
        source: 'inventory_entry',
        sourceClass: { kind: 'inventory_entry', inventoryEntryId: id },
        machineId: MACHINE,
        ...(sessionId ? { sessionId } : {}),
        title,
        confidence: 'high',
        state: 'available',
        actions: ['open', 'terminate_detected'],
        browserTarget: {
            kind: 'localServicePreview',
            targetId: `preview-${id}`,
            machineId: MACHINE,
            ...(sessionId ? { sessionId } : {}),
            display: { title, addressLabel: `localhost:${port}` },
        },
    } as LocalServiceLaunchTarget;
}

const INVENTORY = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(), {
    v: 1,
    machineId: MACHINE,
    generatedAt: 1_000,
    refreshState: 'idle',
    entries: [inventoryRow('web', 5173, 'vite'), inventoryRow('storybook', 6006, 'storybook dev')],
    diagnostics: [],
});

/** `?ports=own|unavailable`: this checkout runs on its own ports, so its rows are on the ports the line names. */
const INVENTORY_PORTS = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(), {
    v: 1,
    machineId: MACHINE,
    generatedAt: 1_000,
    refreshState: 'idle',
    entries: [inventoryRow('web', 41873, 'vite'), inventoryRow('storybook', 44219, 'storybook dev')],
    diagnostics: [],
});

/** `?scan=denied`: the daemon could not watch the Project's root (permission), so the rows stay under one warning line. */
const INVENTORY_SCAN_DENIED = applyLocalServiceInventorySnapshot(createLocalServiceInventoryState(), {
    v: 1,
    machineId: MACHINE,
    generatedAt: 1_000,
    refreshState: 'error',
    entries: [inventoryRow('web', 5173, 'vite'), inventoryRow('storybook', 6006, 'storybook dev')],
    diagnostics: [{
        code: 'local_services_declaration_observation_unavailable', severity: 'warning',
        message: JSON.stringify({ root: '/Users/leeroy/projects/storefront', role: 'project_root', syscall: 'watch', code: 'EACCES' }),
    }],
});

const LAUNCHER = applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), {
    v: 1,
    machineId: MACHINE,
    sessionId: SESSION,
    updatedAt: 3_000,
    targets: [
        runningTarget('web', 'web', 5173, SESSION),
        runningTarget('storybook', 'storybook', 6006, STORYBOOK_SESSION),
        { id: 'package:docs:dev', source: 'package_script', sourceClass: { kind: 'package_script', runTargetId: 'docs:dev', packageName: 'docs', scriptName: 'dev' }, machineId: MACHINE, workspace: { serverId: 'home-specimen', machineId: MACHINE, workspaceId: 'checkout', rootPath: '/work/happier' }, declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'docs' } }, title: 'docs', confidence: 'medium', state: 'available', actions: [], commandPreview: 'yarn docs:dev' } as LocalServiceLaunchTarget,
    ],
});

/** `?ports=own|unavailable`: the checkout's own ports (lab L8 proposed), web's retained output shows as a terminal tab. */
const WEB_TERMINAL = { kind: 'terminal_view' as const, machineId: MACHINE, terminalId: 'specimen-web-terminal',
    terminalKey: 'service:web', cwd: '/work/happier', interactive: true as const };
const LAUNCHER_PORTS = applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), {
    v: 1, machineId: MACHINE, sessionId: SESSION, updatedAt: 3_000,
    targets: [{ ...runningTarget('web', 'web', 41873, SESSION), terminalView: WEB_TERMINAL },
        runningTarget('storybook', 'storybook', 44219, STORYBOOK_SESSION)],
});
const PORTS_OWN: WorktreePortsResultV1 = { kind: 'ready', assignment: { ports: [41873, 44219], listenerPorts: {} } };
const PORTS_UNAVAILABLE: WorktreePortsResultV1 = { kind: 'unavailable', code: 'project_worktree_ports_unavailable', reason: 'state_read_failed' };

/** The server allows both link types and up to a day; `web` already has a live link, `storybook` has none. */
const PREVIEW_NOW_MS = Date.now();
const PUBLIC_PREVIEW_SNAPSHOT = {
    v: 1,
    machineId: MACHINE,
    generatedAt: PREVIEW_NOW_MS,
    refreshState: 'idle',
    policy: {
        enabled: true,
        allowedModes: ['secret_link', 'people'],
        maxTtlMs: 24 * 60 * 60 * 1000,
        maxConcurrentExposures: 3,
        dnsTlsRequired: true,
        auditRequired: true,
        rateLimitProfileIds: ['default'],
    },
    exposures: [{
        exposureId: 'exposure-web',
        previewId: 'preview-web',
        machineId: MACHINE,
        mode: 'secret_link',
        state: 'active',
        publicUrl: 'https://p-7f3a9c.preview.happier.dev',
        issuedAt: PREVIEW_NOW_MS,
        expiresAt: PREVIEW_NOW_MS + 42 * 60 * 1000,
        auditEventIds: [],
        rateLimitProfileId: 'default',
    }],
    diagnostics: [],
} satisfies LocalServicePublicPreviewSnapshotV1;
const PUBLIC_PREVIEW = applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), PUBLIC_PREVIEW_SNAPSHOT);

export type ServicesSpecimenTemporaryState = 'choose' | 'occupied' | 'stopped' | 'publicAddress';

/**
 * A Home with no public address (servers-ia lab `siaAddr` e): it shares through a quick tunnel it opens
 * itself, so its share line says so, and the Machine's tailnet is the other way to share. `publicAddress` is a
 * Home that already has a public address and a Machine with no tailnet offer.
 */
function temporaryPreviewState(variant: ServicesSpecimenTemporaryState) {
    return applyLocalServicePublicPreviewSnapshot(createLocalServicePublicPreviewState(), {
        ...PUBLIC_PREVIEW_SNAPSHOT,
        policy: { ...PUBLIC_PREVIEW_SNAPSHOT.policy, allowedModes: ['secret_link', 'people'] },
        temporaryOffers: variant === 'publicAddress' ? [] : [
            { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false,
                ...(variant === 'occupied'
                    ? { availability: 'unavailable', reasonCode: 'tailscale_root_slot_conflict' }
                    : { availability: 'available' }) },
        ],
        exposures: variant === 'stopped' ? [{
            exposureId: 'exposure-web',
            previewId: 'preview-web',
            machineId: MACHINE,
            mode: 'tailnet',
            sessionId: SESSION,
            state: 'stopped',
            stopReason: 'connector_exited',
            temporaryRoute: { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false },
            publicUrl: 'https://web.tailnet.example.test',
            issuedAt: PREVIEW_NOW_MS,
            expiresAt: PREVIEW_NOW_MS + 42 * 60 * 1000,
            auditEventIds: [],
        }, {
            exposureId: 'exposure-storybook',
            previewId: 'preview-storybook',
            machineId: MACHINE,
            mode: 'tailnet',
            sessionId: STORYBOOK_SESSION,
            state: 'active',
            temporaryRoute: { provider: 'tailscaleServe', audience: 'tailnet', testOnly: false },
            publicUrl: 'https://storybook.tailnet.example.test',
            issuedAt: PREVIEW_NOW_MS,
            expiresAt: PREVIEW_NOW_MS + 42 * 60 * 1000,
            auditEventIds: [],
        }] : [],
        diagnostics: [],
    });
}

const HOME_QUICK_TUNNEL_SHARING: LocalServiceCapabilityDisabledReasons = {
    preview: [],
    publicPreview: [],
    sharing: { home: true, temporary: true, homeQuickTunnel: true, maxTtlMs: PUBLIC_PREVIEW_SNAPSHOT.policy.maxTtlMs },
};

const HOME_PUBLIC_ADDRESS_SHARING: LocalServiceCapabilityDisabledReasons = {
    ...HOME_QUICK_TUNNEL_SHARING,
    sharing: { home: true, temporary: true, homeQuickTunnel: false, maxTtlMs: PUBLIC_PREVIEW_SNAPSHOT.policy.maxTtlMs },
};

const TEMPORARY_PREVIEWS = {
    choose: temporaryPreviewState('choose'),
    occupied: temporaryPreviewState('occupied'),
    stopped: temporaryPreviewState('stopped'),
    publicAddress: temporaryPreviewState('publicAddress'),
};
const PUBLIC_PREVIEW_ACTIONS: LocalServicePublicPreviewActions = {
    create: async () => undefined,
    copyUrl: async () => true,
    revoke: async () => undefined,
};

/**
 * Services lab R: this device has no private route to the Machine's previews (the server's preview
 * access owner said so), so the rows offer Share a link instead of Open.
 */
function unreachablePreviews(): LocalServicePreviewState {
    const rows = ['web', 'storybook'].map((id): LocalServicePreviewRow => ({
        previewId: `preview-${id}`,
        resource: { previewId: `preview-${id}` } as LocalServicePreviewRow['resource'],
        accessUrl: null,
        expiresAt: null,
        accessUnavailableReasonCode: 'preview_private_route_unavailable',
        diagnostics: [],
    }));
    return { ...createLocalServicePreviewState(), generatedAt: 1_000, previewIds: rows.map((row) => row.previewId),
        previewsById: new Map(rows.map((row) => [row.previewId, row])) };
}
const PREVIEWS_UNREACHABLE = unreachablePreviews();

const MACHINE_ONLINE = { name: 'MacBook Pro', homeDir: '/Users/leeroy', reachability: 'reachable' as const };

function PublishedHeader(): React.ReactElement {
    const published = usePublishedPaneHeaderContent('services');
    return (
        <PaneHeader
            testID="services-specimen-header"
            title={t('localServices.inventory.title')}
            line={published?.line ?? null}
            actions={published?.action}
        />
    );
}

/** A Start accepted and then failed: the retained operation's error, with its typed establishment cause. */
const START_FAILURES = {
    port_in_use: { cause: 'port_in_use', port: 5173, lastStderrLine: 'OSError: [Errno 98] Address already in use' },
    process_exited: { cause: 'process_exited', exitCode: 1, lastStderrLine: 'Error: Cannot find module \'vite\'' },
    runtime_unavailable: { cause: 'runtime_unavailable', reason: 'port_selection_failed' },
} as const;
export type ServicesSpecimenStartFailure = keyof typeof START_FAILURES;
// The same checkout with docs startable, so its Start can be pressed and fail.
const LAUNCHER_STARTABLE = applyLocalServiceLauncherSnapshot(createLocalServiceLauncherState(), {
    v: 1, machineId: MACHINE, sessionId: SESSION, updatedAt: 3_000,
    targets: [
        runningTarget('web', 'web', 5173, SESSION),
        runningTarget('storybook', 'storybook', 6006, STORYBOOK_SESSION),
        { id: 'package:docs:dev', source: 'package_script', sourceClass: { kind: 'package_script', runTargetId: 'docs:dev', packageName: 'docs', scriptName: 'dev' },
            machineId: MACHINE, title: 'docs', confidence: 'medium', state: 'available', actions: ['start'], commandPreview: 'yarn docs:dev' },
    ],
});

export function ServicesSpecimen(props: Readonly<{ phone: boolean; scan?: 'denied'; remote?: boolean; ports?: 'own' | 'unavailable';
    /** Start fails with this retained establishment cause (press a row's Start). */
    startFailure?: ServicesSpecimenStartFailure;
    temporary?: ServicesSpecimenTemporaryState;
    /** A Home that does not offer Local services (`server_disabled`, `unsupported`, `unknown`). */
    availability?: FeatureAvailabilityArm }>): React.ReactElement {
    const [scope, setScope] = React.useState<ServicesScope>('workspace');
    const account = useActiveServerAccountScope();
    // A real Home id lets the line offer "Choose new ports…" (pressing it asks first; this checkout doesn't exist, so the owner refuses).
    const portsWorkspace = account ? { serverId: account.serverId, machineId: MACHINE, workspaceId: 'checkout', rootPath: '/work/happier' } : null;
    const scopeNote = props.ports ? <WorktreePortsLine result={props.ports === 'own' ? PORTS_OWN : PORTS_UNAVAILABLE}
        workspace={portsWorkspace} testID="services-specimen-ports" /> : null;
    const onForget = React.useCallback(async (target: LocalServiceLaunchTarget) => {
        publishPresentationNotice({
            key: `services-specimen-forget:${target.id}`,
            message: t('localServices.actions.hiddenNotice'),
            severity: 'info',
            undo: { label: t('sessionBoard.companion.actions.undo'), run: () => undefined },
        });
        return { status: 'succeeded' as const };
    }, []);
    return (
        <SurfaceStateSizeProvider size={props.phone ? 'phone' : 'pane'}>
            <View style={styles.root}>
                <View testID="services-specimen" style={props.phone ? styles.panePhone : styles.pane}>
                    <PaneHeaderSlotProvider>
                        <PublishedHeader />
                        <PaneHeaderSlotScope slotKey="services">
                            <DetectedLocalServicesPane
                                inventoryState={props.scan === 'denied' ? INVENTORY_SCAN_DENIED : props.ports ? INVENTORY_PORTS : INVENTORY}
                                launcherState={props.ports ? LAUNCHER_PORTS : props.startFailure ? LAUNCHER_STARTABLE : LAUNCHER}
                                scopeNote={scopeNote}
                                onShowServiceTerminal={async () => null}
                                sessionId={SESSION}
                                scope={scope}
                                onChangeScope={setScope}
                                machine={MACHINE_ONLINE}
                                onOpenServiceInBrowser={NOOP}
                                onStartLauncherTarget={props.startFailure ? async () => ({ ok: false,
                                    errorCode: 'plugin_managed_service_establishment_failed', error: 'plugin_managed_service_establishment_failed',
                                    details: { establishmentFailure: START_FAILURES[props.startFailure!] } }) : NOOP}
                                onTerminateDetectedService={NOOP}
                                onForgetDetectedService={onForget}
                                onCopyServiceUrl={async () => true}
                                publicPreviewState={props.temporary ? TEMPORARY_PREVIEWS[props.temporary] : PUBLIC_PREVIEW}
                                {...(props.temporary ? { publicPreviewCapabilityDisabledReasons: props.temporary === 'publicAddress' ? HOME_PUBLIC_ADDRESS_SHARING : HOME_QUICK_TUNNEL_SHARING } : {})}
                                {...(props.remote ? { previewState: PREVIEWS_UNREACHABLE } : {})}
                                publicPreviewActions={PUBLIC_PREVIEW_ACTIONS}
                                onRefresh={() => undefined}
                                {...(props.availability ? { availability: props.availability } : {})}
                                testID="services-specimen-pane"
                            />
                        </PaneHeaderSlotScope>
                    </PaneHeaderSlotProvider>
                </View>
            </View>
        </SurfaceStateSizeProvider>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { flex: 1, backgroundColor: theme.colors.surface.inset, padding: theme.space.s16, alignItems: 'flex-start' },
    // The right sidebar's width in the lab (services O): a 460 px column.
    pane: {
        width: 460,
        height: 760,
        overflow: 'hidden',
        backgroundColor: theme.colors.surface.base,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.border.default,
    },
    panePhone: { alignSelf: 'stretch', height: 760, overflow: 'hidden', backgroundColor: theme.colors.surface.base },
}));
