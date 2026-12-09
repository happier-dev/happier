import {
    ComposerSurfaceMountBindingV1Schema,
    PluginUiSurfaceBindingV1Schema,
    type ComposerSurfaceMountBindingV1,
    type PluginUiDestinationBindingV1,
    type PluginUiInlineSurfaceBindingV1,
    type PluginUiMountContextV1,
    type PluginUiSurfaceBindingV1,
    type PluginUiTargetedContributionSurfaceV1,
} from '@happier-dev/protocol/plugins/ui';
import type {
    DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1,
    DaemonPluginUiComposerSurfaceCatalogEntryV1,
} from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { readDaemonPluginUiTargetedSurfaceMountV1, type PluginUiTargetedSurfaceMountCoreV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { getPluginMachineExecutionOriginRef } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { PluginResourceContextV1 } from '@happier-dev/protocol/plugins/contributions/v2';
import type { PluginUiInstanceKeyV1, PluginUiLaunchInputV1 } from '@happier-dev/protocol/plugins/ui';
import type { PluginUiHostApiSurfaceTargetV1 } from '@happier-dev/protocol/plugins/ui';
import { buildPluginSurfacePaneLaunchKey } from './pluginSurfaceDestinationNavigation';
import { getPluginSurfaceTargetMountKey, resolvePluginSurfaceTarget } from './pluginSurfaceContext';

/**
 * A singleton sidebar and its unopened chrome share the same ordinary surface
 * Resource context. Explicit instance/input handoffs retain their existing values.
 * The digest represents the existing pane key plus exact target inside the
 * Resource protocol's bounded opaque instance-key field.
 */
export function resolvePluginSidebarResourceContext(input: Readonly<{
    binding: PluginUiDestinationBindingV1;
    sessionId?: string;
    target?: PluginUiHostApiSurfaceTargetV1;
    mountInstanceKey?: string;
    launchInput?: PluginUiLaunchInputV1;
}>): Extract<PluginResourceContextV1, { kind: 'surface' }> | null {
    if (input.binding.container !== 'rightSidebarTab' && input.binding.container !== 'appPage') return null;
    if (input.target && (input.target.kind !== input.binding.targetKind
        || input.target.kind === 'session' && input.sessionId !== undefined && input.target.sessionId !== input.sessionId)) return null;
    const target = input.target ? { resolved: true as const, target: input.target }
        : resolvePluginSurfaceTarget({ targetKind: input.binding.targetKind, sessionId: input.sessionId });
    if (!target.resolved) return null;
    const paneKey = buildPluginSurfacePaneLaunchKey({ container: input.binding.container, destination: input.binding.destination });
    const mountInstanceKey = input.mountInstanceKey
        ?? `sidebar:${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify([paneKey, getPluginSurfaceTargetMountKey(target.target)]))))}`;
    return Object.freeze({ kind: 'surface', mountInstanceKey, launchInput: input.launchInput ?? null, target: target.target });
}

/**
 * The minimum producer facts the host needs to verify a destination mount.
 *
 * This deliberately names no renderer implementation, artifact, Host API,
 * lifecycle, currentness, or crash state. Those stay with their incumbent
 * owners below `PluginSurfaceHost`; this owner only carries the admitted mount
 * facts to them unchanged.
 */
export type PluginSurfaceMountDescriptor = Readonly<{
    pluginId: string;
    descriptorId: string;
    binding?: unknown;
}>;

/** The Registry-normalized destination arm of the generalized mount seam. */
export type PluginSurfaceDestinationMountBinding<
    TDescriptor extends PluginSurfaceMountDescriptor = PluginSurfaceMountDescriptor,
> = Readonly<{
    kind: 'destination';
    descriptor: TDescriptor;
    renderer: Readonly<Record<string, unknown>>;
    destinationBinding: PluginUiDestinationBindingV1;
}>;

/** The Registry-normalized inline arm of the generalized mount seam. */
export type PluginSurfaceInlineMountBinding<
    TDescriptor extends PluginSurfaceMountDescriptor = PluginSurfaceMountDescriptor,
> = Readonly<{
    kind: 'inline';
    descriptor: TDescriptor;
    renderer: Readonly<Record<string, unknown>>;
    inlineBinding: PluginUiInlineSurfaceBindingV1;
}>;

/**
 * One daemon-selected embedded mount, rematched against the current public A
 * snapshot before the physical host consumes any B-private renderer fact.
 *
 * The selected renderer is producer-owned: this binding does not select a
 * fallback, interpret input, or resolve an alternate contributor.
 */
export type PluginSurfaceTargetedMountBinding<
    TMount extends PluginUiTargetedSurfaceMountCoreV1 = PluginUiTargetedSurfaceMountCoreV1,
> = Readonly<{
    kind: 'targetedSurface';
    mount: TMount;
    renderer: TMount['selectedRenderer']['renderer'];
}>;

/**
 * One host-stamped Composer mount paired with the daemon's one exact current
 * renderer selection. The catalog remains the renderer/origin owner; this
 * binding only proves that its static facts still match the live Composer
 * scope, instance, and closed launch input supplied by the UI owner.
 */
export type PluginSurfaceComposerMountBinding<
    TMount extends ComposerSurfaceMountBindingV1 = ComposerSurfaceMountBindingV1,
    TCatalogEntry extends DaemonPluginUiComposerSurfaceCatalogEntryV1 = DaemonPluginUiComposerSurfaceCatalogEntryV1,
> = Readonly<{
    kind: 'composer';
    mount: TMount;
    catalogEntry: TCatalogEntry;
    renderer: TCatalogEntry['selectedRenderer']['renderer'];
}>;

/** One exact cold-projected embedded surface with no destination semantics. */
export type PluginSurfaceEphemeralMountBinding = Readonly<{
    kind: 'ephemeral';
    surface: DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1;
    renderer: DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1['selectedRenderer']['renderer'];
}>;

/**
 * Destination and target mounts join at this one discriminated seam. The
 * target arm carries Main's exact selected candidate; consumers cannot turn it
 * into a destination or repeat selection.
 */
export type PluginSurfaceMountBinding<
    TDescriptor extends PluginSurfaceMountDescriptor = PluginSurfaceMountDescriptor,
    TTargetedMount extends PluginUiTargetedSurfaceMountCoreV1 = PluginUiTargetedSurfaceMountCoreV1,
    TComposerMount extends ComposerSurfaceMountBindingV1 = ComposerSurfaceMountBindingV1,
    TComposerCatalogEntry extends DaemonPluginUiComposerSurfaceCatalogEntryV1 = DaemonPluginUiComposerSurfaceCatalogEntryV1,
> = PluginSurfaceDestinationMountBinding<TDescriptor>
    | PluginSurfaceInlineMountBinding<TDescriptor>
    | PluginSurfaceTargetedMountBinding<TTargetedMount>
    | PluginSurfaceComposerMountBinding<TComposerMount, TComposerCatalogEntry>
    | PluginSurfaceEphemeralMountBinding;

/**
 * Project the one public destination mount fact from the admitted binding the
 * host already verified. Callers cannot supply a container or destination: an
 * embedded arm will enter this physical seam only through its own normalized
 * producer, never by pretending to be a destination.
 */
export function createPluginSurfaceDestinationMountContext<
    TDescriptor extends PluginSurfaceMountDescriptor,
>(
    mount: PluginSurfaceDestinationMountBinding<TDescriptor>,
    instanceKey?: PluginUiInstanceKeyV1,
): PluginUiMountContextV1 {
    return Object.freeze({
        kind: 'destination',
        destination: mount.destinationBinding.destination,
        container: mount.destinationBinding.container,
        ...(instanceKey === undefined ? {} : { instanceKey }),
    });
}

/**
 * The exact inline role is public embedded context, never a destination
 * substitute. Presentation remains host-owned and is admitted by the role
 * slot before this function is called.
 */
export function createPluginSurfaceInlineMountContext<
    TDescriptor extends PluginSurfaceMountDescriptor,
>(
    mount: PluginSurfaceInlineMountBinding<TDescriptor>,
    presentation: 'content' | 'fill',
): PluginUiMountContextV1 {
    return Object.freeze({
        kind: 'embedded',
        role: mount.inlineBinding.role,
        presentation,
    });
}

/**
 * The public embedded mount is derived only from the exact producer-selected
 * private candidate. It deliberately names no destination/container, so an
 * embedded target can never enter destination navigation or restoration.
 */
export function createPluginSurfaceTargetedMountContext<
    TMount extends PluginUiTargetedSurfaceMountCoreV1,
>(
    mount: PluginSurfaceTargetedMountBinding<TMount>,
): PluginUiMountContextV1 {
    return Object.freeze({
        kind: 'embedded',
        role: mount.mount.role,
        presentation: mount.mount.presentation,
    });
}

/**
 * Composer mounts are embedded content surfaces. Their compact/popover/dialog
 * geometry belongs to the incumbent control, attachment-row, or presentation
 * owner rather than the generic mount context, which must not invent a
 * destination/container for a Composer scope.
 */
export function createPluginSurfaceComposerMountContext<
    TMount extends ComposerSurfaceMountBindingV1,
    TCatalogEntry extends DaemonPluginUiComposerSurfaceCatalogEntryV1,
>(
    mount: PluginSurfaceComposerMountBinding<TMount, TCatalogEntry>,
): PluginUiMountContextV1 {
    return Object.freeze({
        kind: 'embedded',
        role: mount.mount.role,
        presentation: 'content',
    });
}

export function createPluginSurfaceEphemeralMountContext(): PluginUiMountContextV1 {
    return Object.freeze({
        kind: 'embedded',
        role: 'ephemeralInput',
        presentation: 'content',
    });
}

export function readPluginSurfaceEphemeralMountBinding(
    surface: DaemonContributionRegistryProjectionAutomationEligibleEventSetupSurfaceV1,
): PluginSurfaceEphemeralMountBinding | null {
    const selected = surface.selectedRenderer;
    if (
        surface.contribution.pluginId !== selected.identity.pluginId
        || getPluginMachineExecutionOriginRef(surface.executionOrigin).pluginId !== surface.contribution.pluginId
        || surface.contributorTargetedContributions.target.pluginId !== surface.contribution.pluginId
        || surface.contributorTargetedContributions.target.occurrenceId !== surface.occurrenceId
        || surface.rendererChain.some((identity) => identity.pluginId !== surface.contribution.pluginId)
        || selected.renderer.contributionId !== selected.identity.localId
        || !surface.rendererChain.some((identity) => (
            identity.pluginId === selected.identity.pluginId
            && identity.localId === selected.identity.localId
        ))
    ) return null;
    return Object.freeze({ kind: 'ephemeral', surface, renderer: selected.renderer });
}

function readOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}

function readRendererBindingId(renderer: Readonly<Record<string, unknown>>): string | null {
    return readOptionalString(renderer.contributionId) ?? null;
}

function sameContributionIdentity(
    left: Readonly<{ pluginId: string; localId: string }>,
    right: Readonly<{ pluginId: string; localId: string }>,
): boolean {
    return left.pluginId === right.pluginId && left.localId === right.localId;
}

function sameComposerRendererChain(
    left: readonly Readonly<{ pluginId: string; localId: string }>[],
    right: readonly Readonly<{ pluginId: string; localId: string }>[],
): boolean {
    return left.length === right.length
        && left.every((renderer, index) => {
            const candidate = right[index];
            return candidate !== undefined && sameContributionIdentity(renderer, candidate);
        });
}

/**
 * Read one mount from the cold target-semantic projection for the exact
 * currently mounted target. The data-only public contribution snapshot is
 * intentionally not an admission input here: the Registry has already
 * selected this mount after target-owned semantic decoding. Both a missing
 * candidate and a duplicate candidate fail closed; consumers must never pick
 * an arbitrary renderer/order after target admission.
 */
export function readPluginSurfaceTargetedMountBinding<
    TMount extends PluginUiTargetedSurfaceMountCoreV1,
>(input: Readonly<{
    mounts: readonly TMount[];
    target: TMount['target'];
    surface: PluginUiTargetedContributionSurfaceV1;
}>): PluginSurfaceTargetedMountBinding<TMount> | null {
    const mount = readDaemonPluginUiTargetedSurfaceMountV1(input);
    if (!mount) return null;
    return Object.freeze({
        kind: 'targetedSurface',
        mount,
        renderer: mount.selectedRenderer.renderer,
    });
}

function matchesComposerSurfaceCatalogEntry(
    mount: ComposerSurfaceMountBindingV1,
    catalogEntry: DaemonPluginUiComposerSurfaceCatalogEntryV1,
): boolean {
    return sameContributionIdentity(mount.contribution, catalogEntry.contribution)
        && mount.occurrenceId === catalogEntry.occurrenceId
        && mount.projectionGeneration === catalogEntry.projectionGeneration
        && mount.role === catalogEntry.role
        && sameContributionIdentity(mount.selectedRenderer, catalogEntry.selectedRenderer.identity)
        && sameComposerRendererChain(mount.rendererChain, catalogEntry.rendererChain);
}

/**
 * Read one exact Composer mount from the current daemon catalog. The caller
 * supplies only the already-decoded current catalog response; this adapter
 * never retains it, chooses a fallback renderer, or derives a renderer/origin
 * from a broad UI projection. A stale/mutated host mount, missing catalog row,
 * or duplicate row fails closed before the physical host can create effects.
 */
export function readPluginSurfaceComposerMountBinding<
    TMount extends ComposerSurfaceMountBindingV1,
    TCatalogEntry extends DaemonPluginUiComposerSurfaceCatalogEntryV1,
>(input: Readonly<{
    mount: TMount;
    catalogEntries: readonly TCatalogEntry[];
}>): PluginSurfaceComposerMountBinding<TMount, TCatalogEntry> | null {
    // The mount is host-stamped but may have crossed an opaque UI boundary;
    // retain its identity rather than a parsed clone once the closed input
    // relation (role/contribution/composer) has been revalidated.
    if (!ComposerSurfaceMountBindingV1Schema.safeParse(input.mount).success) return null;

    const catalogEntries = input.catalogEntries.filter((catalogEntry) => (
        matchesComposerSurfaceCatalogEntry(input.mount, catalogEntry)
    ));
    if (catalogEntries.length !== 1) return null;

    const catalogEntry = catalogEntries[0]!;
    return Object.freeze({
        kind: 'composer',
        mount: input.mount,
        catalogEntry,
        renderer: catalogEntry.selectedRenderer.renderer,
    });
}

/**
 * Prove one already-normalized Registry binding against the canonical grammar
 * without cloning it. Zod parsing copies object data, so the host must bind
 * the Registry's exact admitted object rather than a parse-local copy.
 */
function isAdmittedPluginUiSurfaceBindingV1(
    value: unknown,
): value is PluginUiSurfaceBindingV1 {
    return PluginUiSurfaceBindingV1Schema.safeParse(value).success;
}

/**
 * Read one already-normalized physical mount binding without selecting a
 * renderer or inventing a destination. The Registry/CLI remains the only
 * binding admission owner; a mismatch returns `null` so its consumer can fail
 * closed before it constructs a controller, loader, or renderer.
 */
export function readPluginSurfaceMountBinding<
    TDescriptor extends PluginSurfaceMountDescriptor,
>(input: Readonly<{
    descriptor: TDescriptor;
    renderer: Readonly<Record<string, unknown>>;
}>): PluginSurfaceMountBinding<TDescriptor> | null {
    const binding = input.descriptor.binding;
    const rendererId = readRendererBindingId(input.renderer);
    if (!isAdmittedPluginUiSurfaceBindingV1(binding) || !rendererId) {
        return null;
    }

    if (binding.kind === 'destination') {
        if (
            binding.destination.pluginId !== input.descriptor.pluginId
            || binding.destination.localId !== input.descriptor.descriptorId
            || binding.renderer.pluginId !== input.descriptor.pluginId
            || binding.renderer.localId !== rendererId
        ) return null;
        return Object.freeze({
            kind: 'destination',
            descriptor: input.descriptor,
            renderer: input.renderer,
            destinationBinding: binding,
        });
    }

    if (
        binding.surface.pluginId !== input.descriptor.pluginId
        || binding.surface.localId !== input.descriptor.descriptorId
        || binding.renderer.pluginId !== input.descriptor.pluginId
        || binding.renderer.localId !== rendererId
    ) return null;

    return Object.freeze({
        kind: 'inline',
        descriptor: input.descriptor,
        renderer: input.renderer,
        inlineBinding: binding,
    });
}
