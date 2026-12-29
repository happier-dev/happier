import { BrowserViewTargetV1Schema, type BrowserViewTargetV1 } from '@happier-dev/protocol/browser/target/v1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { LocalServiceLauncherSnapshotV1 } from '@happier-dev/protocol/local/services/launcher/v1';

import { resolvePluginBrowserPolicyDecision } from '@/sync/domains/plugins/browser/policy';
import {
    resolvePluginLocalizedText,
    type PluginLocalizedTextResolver,
} from '@/sync/domains/plugins/ui/i18n';
import type { PluginUiPolicyEvaluationContext } from '@/sync/domains/plugins/ui/policy';
import type {
    PluginBrowserProjectionModel,
    PluginBrowserTargetProjection,
} from '@/sync/domains/plugins/browser/targets';
import {
    buildLocalServiceRows,
    groupLocalServiceRowsBySection,
    type ServiceRow,
} from '@/sync/domains/local/services/serviceRow';

import type { BrowserRecentTarget } from './recents';
import { readBrowserLoopbackAddressPort } from '../shell/address';

/** `failed` and `ready` are the workspace's declared Services that are not running (Local services' own sections). */
export type BrowserLaunchpadSection = 'running' | 'failed' | 'ready' | 'plugin' | 'recent' | 'unavailable';

export type BrowserLaunchpadRowSourceKind = 'localService' | 'hostedPluginWeb' | 'pluginExternalUrl' | 'recent';

export type BrowserLaunchpadRow = Readonly<{
    id: string;
    section: BrowserLaunchpadSection;
    sourceKind: BrowserLaunchpadRowSourceKind;
    title: string;
    subtitle?: string;
    detail: string;
    target: BrowserViewTargetV1 | null;
    currentUrl?: string;
    currentUrlExpiresAt?: number;
    launchMode?: 'newView' | 'currentView';
    profileMode?: 'ephemeral' | 'session' | 'user' | 'plugin';
    disabledReason: string | null;
    lastSeenAt: number;
    /**
     * A running local service: the Local services row itself, from the one row model
     * (`buildLocalServiceRows`). The launchpad renders it with `ServiceRowView`, so a running preview
     * looks and behaves the same in Local services and in the phone Browser tab (lab W).
     */
    serviceRow?: ServiceRow;
}>;

type UnknownRecord = Readonly<Record<string, unknown>>;

const SECTION_WEIGHT: Readonly<Record<BrowserLaunchpadSection, number>> = {
    running: 0,
    failed: 1,
    ready: 2,
    plugin: 3,
    recent: 4,
    unavailable: 5,
};

function asRecord(value: unknown): UnknownRecord | null {
    return value && typeof value === 'object' && !Array.isArray(value)
        ? value as UnknownRecord
        : null;
}

function readString(value: unknown): string | null {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null;
}

function readHttpEndpointUrl(entry: UnknownRecord): string | null {
    const endpointUrl = readString(entry.endpointUrl)
        ?? readString(asRecord(entry.endpoint)?.url)
        ?? readString(asRecord(entry.runtime)?.endpointUrl);
    if (!endpointUrl) {
        return null;
    }
    try {
        const parsed = new URL(endpointUrl);
        return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.toString() : null;
    } catch {
        return null;
    }
}

function readEndpointExpiresAt(entry: UnknownRecord): number | null {
    const value = entry.endpointExpiresAt
        ?? asRecord(entry.endpoint)?.expiresAt
        ?? asRecord(entry.runtime)?.endpointExpiresAt;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function parseTarget(value: unknown): BrowserViewTargetV1 | null {
    const result = BrowserViewTargetV1Schema.safeParse(value);
    return result.success ? result.data : null;
}

/**
 * The workspace's Services, as the Local services rows: the running ones that are actually up (to
 * open), then the declared ones that are not running (to start, or to read why they couldn't), so a
 * workspace with Services never reads as empty. Stale and stopped listeners stay in Local services
 * with their own state.
 */
function rowsFromServices(snapshot: LocalServiceLauncherSnapshotV1 | null | undefined): BrowserLaunchpadRow[] {
    if (!snapshot || snapshot.targets.length === 0) return [];
    const serviceRows = buildLocalServiceRows({
        inventoryRows: [],
        launchTargets: snapshot.targets,
        sessionId: snapshot.sessionId ?? null,
        scope: 'workspace',
    });
    const output: BrowserLaunchpadRow[] = [];
    for (const { section, rows } of groupLocalServiceRowsBySection(serviceRows)) {
        if (section !== 'running' && section !== 'failed' && section !== 'ready') continue;
        for (const serviceRow of rows) {
            if (section === 'running' && serviceRow.status !== 'running' && serviceRow.status !== 'starting') continue;
            output.push({
                id: `service:${serviceRow.id}`,
                section,
                sourceKind: 'localService',
                title: serviceRow.title,
                detail: serviceRow.target.source,
                target: serviceRow.primaryAction?.kind === 'open'
                    ? serviceRow.primaryAction.openTarget.browserTarget ?? null
                    : null,
                disabledReason: null,
                lastSeenAt: snapshot.updatedAt,
                serviceRow,
            });
        }
    }
    return output;
}

function rowFromPluginTarget(
    entry: PluginBrowserTargetProjection,
    nowMs: number,
    policyContext?: PluginUiPolicyEvaluationContext,
    localizePluginText?: PluginLocalizedTextResolver,
): BrowserLaunchpadRow | null {
    const policyDecision = resolvePluginBrowserPolicyDecision(entry, policyContext, localizePluginText);
    if (!policyDecision.visible) {
        return null;
    }
    const target = parseTarget(entry.target);
    const display = asRecord(entry.display);
    const title = localizePluginText?.(entry.pluginId, display?.title)
        ?? resolvePluginLocalizedText({
            projection: null,
            pluginId: entry.pluginId,
            value: display?.title,
        });
    if (!target || !title) {
        return null;
    }
    const subtitle = readString(display?.addressLabel) ?? undefined;
    if (target.kind === 'externalUrl') {
        const launchMode = entry.launchMode;
        const profileMode = entry.profileMode;
        if (
            (launchMode !== 'newView' && launchMode !== 'currentView')
            || (profileMode !== 'ephemeral' && profileMode !== 'session' && profileMode !== 'user' && profileMode !== 'plugin')
        ) {
            return null;
        }
        return {
            id: `pluginExternalUrl:${entry.id}`,
            section: policyDecision.enabled ? 'plugin' : 'unavailable',
            sourceKind: 'pluginExternalUrl',
            title,
            subtitle,
            detail: entry.pluginId,
            target,
            currentUrl: target.url,
            launchMode,
            profileMode,
            disabledReason: policyDecision.unavailableReason,
            lastSeenAt: 0,
        };
    }
    if (target.kind !== 'hostedPluginWeb') {
        return null;
    }
    const endpointUrl = readHttpEndpointUrl(entry);
    const endpointExpiresAt = readEndpointExpiresAt(entry);
    const endpointExpired = typeof endpointExpiresAt === 'number' && endpointExpiresAt <= nowMs;
    const disabledReason = !endpointUrl
        ? 'hosted_plugin_endpoint_unavailable'
        : endpointExpired
            ? 'hosted_plugin_endpoint_expired'
            : null;
    const currentUrl = disabledReason === null ? endpointUrl : undefined;
    const currentUrlExpiresAt = disabledReason === null && typeof endpointExpiresAt === 'number'
        ? endpointExpiresAt
        : undefined;
    return {
        id: `pluginHostedWeb:${entry.id}`,
        section: 'plugin',
        sourceKind: 'hostedPluginWeb',
        title,
        subtitle,
        detail: entry.pluginId,
        target,
        ...(currentUrl ? { currentUrl } : {}),
        ...(typeof currentUrlExpiresAt === 'number' ? { currentUrlExpiresAt } : {}),
        disabledReason,
        // B-RC6: derive `lastSeenAt` from a STABLE per-entry source (the endpoint's own expiry), never
        // `nowMs` — folding the poll clock into row identity churned the sort key every poll and made
        // the launchpad flicker. `nowMs` is used ONLY for expiry comparison above, never for identity.
        lastSeenAt: typeof endpointExpiresAt === 'number' ? endpointExpiresAt : 0,
    };
}

function rowFromRecent(entry: BrowserRecentTarget): BrowserLaunchpadRow {
    const title = entry.target.display?.title ?? entry.target.targetId;
    const address = entry.target.display?.addressLabel;
    return {
        id: `recent:${entry.target.targetId}`,
        section: 'recent',
        sourceKind: 'recent',
        title,
        // A page without a title of its own is named by its address: said once.
        ...(address && address !== title ? { subtitle: address } : {}),
        detail: entry.target.kind,
        target: entry.target,
        // Like a typed address: the start page becomes the chosen page. A second tab would show the same page twice.
        launchMode: 'currentView',
        disabledReason: null,
        lastSeenAt: entry.openedAt,
    };
}

function rankRows(a: BrowserLaunchpadRow, b: BrowserLaunchpadRow): number {
    const sectionDelta = SECTION_WEIGHT[a.section] - SECTION_WEIGHT[b.section];
    if (sectionDelta !== 0) {
        return sectionDelta;
    }
    const seenDelta = b.lastSeenAt - a.lastSeenAt;
    if (seenDelta !== 0) {
        return seenDelta;
    }
    return a.title.localeCompare(b.title);
}

function dedupeRows(rows: readonly BrowserLaunchpadRow[]): readonly BrowserLaunchpadRow[] {
    const seenTargets = new Set<string>();
    const output: BrowserLaunchpadRow[] = [];
    for (const row of rows) {
        const targetKey = row.target ? `${row.target.kind}:${row.target.targetId}` : row.id;
        if (seenTargets.has(targetKey)) {
            continue;
        }
        seenTargets.add(targetKey);
        output.push(row);
    }
    return output;
}

/**
 * The running Service an ended relay preview belongs to, read from the launchpad's own running rows
 * (the Services rows), so "Open again" reopens it through the same Services opener and never
 * guesses. The same preview still listed wins; then the same declared Service (Machine, workspace
 * and declaration, whichever occurrence is current). A listener on the same port does not prove
 * it is the page that ended; unmatched previews recover through Services.
 */
export function selectRunningServiceForEndedPreview(
    rows: readonly BrowserLaunchpadRow[],
    ended: BrowserViewTargetV1,
): ServiceRow['target'] | null {
    if (ended.kind !== 'localServicePreview') return null;
    const running = rows.flatMap((row) => row.serviceRow?.primaryAction?.kind === 'open'
        ? [row.serviceRow.primaryAction.openTarget] : []);
    return selectServiceForEndedPreview(running, ended);
}

/**
 * The running Service a typed localhost address names. Preview registration is an Open effect,
 * so a Service can be selected before it has a Browser target.
 */
export function selectLaunchpadServiceRowForAddress(
    rows: readonly BrowserLaunchpadRow[],
    url: string,
): BrowserLaunchpadRow | null {
    const port = readBrowserLoopbackAddressPort(url);
    if (!port) return null;
    return rows.find((row) => {
        if (row.section !== 'running' || row.disabledReason !== null) return false;
        const service = row.serviceRow;
        const preview = row.target?.kind === 'localServicePreview' ? row.target : undefined;
        if (service?.primaryAction?.kind !== 'open' && !preview) return false;
        const address = service?.target.endpointUrl ?? preview?.display?.addressLabel
            ?? (service?.target.source === 'inventory_entry' ? service.target.subtitle : undefined);
        return readBrowserLoopbackAddressPort(address) === port;
    }) ?? null;
}

/** Same identity match for current Services facts, including a failed replacement occurrence. */
export function selectServiceForEndedPreview(
    targets: readonly ServiceRow['target'][],
    ended: BrowserViewTargetV1,
): ServiceRow['target'] | null {
    if (ended.kind !== 'localServicePreview') return null;
    const samePreview = targets.find(target => target.machineId === ended.machineId && target.browserTarget?.kind === 'localServicePreview'
        && target.browserTarget.targetId === ended.targetId);
    if (samePreview) return samePreview;
    const declared = ended.serviceTarget;
    if (declared) {
        const key = createCanonicalJsonSigningInput(declared.declaration);
        return targets.find(target => target.machineId === declared.machineId
            && target.declaration !== undefined && createCanonicalJsonSigningInput(target.declaration) === key
            && (target.cwd ?? null) === (declared.cwd ?? null)) ?? null;
    }
    return null;
}

export function buildBrowserLaunchpadRows(input: Readonly<{
    launcherSnapshot?: LocalServiceLauncherSnapshotV1 | null;
    pluginBrowserProjection?: PluginBrowserProjectionModel | null;
    pluginBrowserPolicyContext?: PluginUiPolicyEvaluationContext;
    localizePluginText?: PluginLocalizedTextResolver;
    recents?: readonly BrowserRecentTarget[];
    nowMs?: number;
}>): readonly BrowserLaunchpadRow[] {
    const nowMs = input.nowMs ?? Date.now();
    const serviceRows = rowsFromServices(input.launcherSnapshot);
    const pluginRows = Object.values(input.pluginBrowserProjection?.targetsById ?? {})
        .map((entry) => rowFromPluginTarget(
            entry,
            nowMs,
            input.pluginBrowserPolicyContext,
            input.localizePluginText,
        ))
        .filter((row): row is BrowserLaunchpadRow => Boolean(row));
    const recentRows = (input.recents ?? []).map(rowFromRecent);
    return dedupeRows([...serviceRows, ...pluginRows, ...recentRows].sort(rankRows));
}
