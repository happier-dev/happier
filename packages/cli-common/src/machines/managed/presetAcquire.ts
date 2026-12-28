import { resolvePluginLocalizedStringV2Text } from '@happier-dev/protocol/plugins/contributions/public-types';
import { ManagedMachinePresetContentV1Schema, ManagedMachinePresetLaunchNameOverrideV1Schema,
    ManagedMachinePresetStoredContentV1Schema, replaceManagedMachinePresetLaunchNameV1,
    resolveManagedMachinePresetAcquireOverrideV1, type ManagedMachinePresetContentV1,
    type ManagedMachinePresetLaunchNameOverrideV1, type ManagedMachinePresetNativeControlResultV1,
    type ManagedMachinePresetStoredContentCarrierV1, type ManagedMachinePresetStoredContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachineFullV1Schema, type ManagedMachineFullV1,
  type ManagedOpaquePresetMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { MachineProvisionerContributionV1 } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import { MachineProvisionerDestroyResultV1Schema, MachineProvisionerPowerResultV1Schema,
    MachineProvisionerRebuildResultV1Schema } from '@happier-dev/protocol/plugins/contributions/machineProvisioners';
import type { ManagedConfigurationFactsV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import type { AcquireResultV1, ProviderObservationV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import type { MachineSetupSourceFactsMapV1 } from '@happier-dev/protocol/machines/setup/machineSetupSourcesV1';
import type { ManagedMachinePresetPreparationExecutionV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetPreparationV1';

export type ManagedOpaquePresetContentOpenerV1 = (content: ManagedMachinePresetStoredContentV1) =>
  ManagedMachinePresetContentV1 | null | Promise<ManagedMachinePresetContentV1 | null>;

/** The prepared artifact has its own executable identity; its source digest stays with the source receipt. */
export function readManagedOpaquePresetAcquireEffectDigestV1(content: ManagedMachinePresetContentV1): string | undefined {
    return content.preparationExecution === undefined ? content.authorEffectReview?.reviewedEffectDigest : undefined;
}

export type PreparedManagedOpaquePresetAcquireV1 = Readonly<{
    /** The authenticated carrier that the host later reseals with its immutable review. */
    content: ManagedMachinePresetStoredContentV1;
    /** Local-only full content; it never crosses the Home boundary. */
    opened: ManagedMachinePresetContentV1 & Readonly<{ launch: NonNullable<ManagedMachinePresetContentV1['launch']> }>;
    launchName: string;
}>;

/**
 * Classifies a private native intent result before the keyholding report
 * sealer retains it in the admitted preset snapshot. The Home-facing report
 * consumes only the protocol's structural projection of the same result.
 */
export function readManagedOpaquePresetNativeControlResultV1(machine: Pick<ManagedMachineFullV1, 'desired'>,
    value: unknown): ManagedMachinePresetNativeControlResultV1 | null {
    if (machine.desired === 'rebuild') {
        const result = MachineProvisionerRebuildResultV1Schema.safeParse(value);
        return result.success ? { kind: 'rebuild', result: result.data } : null;
    }
    if (machine.desired === 'delete') {
        const result = MachineProvisionerDestroyResultV1Schema.safeParse(value);
        return result.success ? { kind: 'delete', result: result.data } : null;
    }
    const result = MachineProvisionerPowerResultV1Schema.safeParse(value);
    return result.success ? { kind: 'power', intent: machine.desired, result: result.data } : null;
}

/**
 * The single keyholding report-seal owner shared by controller daemons and
 * Account-hosted execution. It retains private provider facts only in the
 * same admitted preset carrier; callers project structural report results
 * separately through the protocol owner.
 */
export function prepareManagedOpaquePresetReportV1(params: Readonly<{
    machine: ManagedOpaquePresetMachineV1;
    content: ManagedMachinePresetStoredContentCarrierV1;
    recipients: readonly unknown[];
    opened: ManagedMachinePresetContentV1 & Readonly<{ launch: NonNullable<ManagedMachinePresetContentV1['launch']> }>;
    accountId: string;
    accountKey?: Uint8Array;
    dataKey?: Uint8Array;
    randomBytes: (length: number) => Uint8Array;
    reviewedFacts?: ManagedConfigurationFactsV1;
    nativeResult?: AcquireResultV1;
    observation?: ProviderObservationV1;
    nativeControlResult?: ManagedMachinePresetNativeControlResultV1;
    setupSourceFacts?: MachineSetupSourceFactsMapV1;
    preparationExecution?: ManagedMachinePresetPreparationExecutionV1;
}>): Readonly<{ content: ManagedMachinePresetStoredContentV1; opened: ManagedMachinePresetContentV1 }> | null {
    if (params.accountId !== params.machine.custodianAccountId) return null;
    const content = ManagedMachinePresetStoredContentV1Schema.safeParse(params.content);
    if (!content.success) return null;
    const reviewedFacts = params.reviewedFacts ?? params.opened.reviewedFacts;
    const preparationExecution = params.preparationExecution ?? params.opened.preparationExecution;
    // A bound Rebuild replaces the original acquisition identity. Preserve
    // that resource in the existing snapshot field before a later Delete
    // replaces the control result with its operation reference.
    const nativeResult = params.nativeResult ?? (params.nativeControlResult?.kind === 'rebuild'
        && params.nativeControlResult.result.kind === 'bound'
        ? { kind: 'bound' as const, resource: params.nativeControlResult.result.resource }
        : undefined);
    // A pending update still belongs to the accepted Delete whose handle will check it again.
    const previousControlResult = params.opened.nativeControlResult;
    const nativeControlResult = params.nativeControlResult?.kind === 'delete' && params.nativeControlResult.result.kind === 'pending'
        && previousControlResult?.kind === 'delete' && previousControlResult.result.kind === 'accepted'
        ? previousControlResult : params.nativeControlResult;
    const mode = params.machine.preset.contentEncryptionMode;
    const custody = params.dataKey ? { dataKey: params.dataKey } : params.accountKey
        ? { recipients: params.recipients, accountId: params.accountId, accountKey: params.accountKey } : null;
    const replaced = mode === 'plain'
        ? replaceManagedMachinePresetLaunchNameV1({ presetId: params.machine.preset.id, mode, content: content.data,
            launchName: params.opened.launch.name, ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
            ...(nativeResult === undefined ? {} : { nativeResult }),
            ...(params.observation === undefined ? {} : { observation: params.observation }),
            ...(nativeControlResult === undefined ? {} : { nativeControlResult }),
            ...(preparationExecution === undefined ? {} : { preparationExecution }),
            ...(params.setupSourceFacts === undefined ? {} : { setupSourceFacts: params.setupSourceFacts }) })
        : !custody ? null : replaceManagedMachinePresetLaunchNameV1({ presetId: params.machine.preset.id,
            mode, content: content.data, ...custody,
            launchName: params.opened.launch.name, ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
            ...(nativeResult === undefined ? {} : { nativeResult }),
            ...(params.observation === undefined ? {} : { observation: params.observation }),
            ...(nativeControlResult === undefined ? {} : { nativeControlResult }),
            ...(preparationExecution === undefined ? {} : { preparationExecution }),
            ...(params.setupSourceFacts === undefined ? {} : { setupSourceFacts: params.setupSourceFacts }),
            randomBytes: params.randomBytes });
    if (!replaced) return null;
    const opened = ManagedMachinePresetContentV1Schema.safeParse({ ...params.opened, launch: params.opened.launch,
        ...(reviewedFacts === undefined ? {} : { reviewedFacts }),
        ...(nativeResult === undefined ? {} : { nativeResult }),
        ...(params.observation === undefined ? {} : { observation: params.observation }),
        ...(nativeControlResult === undefined ? {} : { nativeControlResult }),
        ...(preparationExecution === undefined ? {} : { preparationExecution }),
        ...(params.setupSourceFacts === undefined ? {} : { setupSourceFacts: params.setupSourceFacts }) });
    return opened.success ? { content: replaced, opened: opened.data } : null;
}

/**
 * A control result is newer than the original acquire result whenever it
 * names a replacement resource or a terminal/recoverable delete state. Other
 * control effects operate on the same resource, so the original admitted
 * identity remains the local execution basis.
 */
function readLatestOpaquePresetNativeProjection(opened: ManagedMachinePresetContentV1) {
    const native = opened.nativeResult;
    const control = opened.nativeControlResult;
    if (control?.kind === 'rebuild') {
        if (control.result.kind === 'bound') return { resource: control.result.resource };
        if (control.result.kind === 'unknown') return {
            ...(native?.kind === 'bound' ? { resource: native.resource } : {}),
            recovery: control.result.recovery,
        };
    }
    if (control?.kind === 'delete') {
        // Home retains allocation `bound` until the accepted Delete settles.
        // Its private continuation therefore needs the latest sealed bound
        // resource and the new operation reference; dropping the former makes the
        // local full projection invalid before the observer can finish.
        if (control.result.kind === 'accepted') return {
            ...(native?.kind === 'bound' ? { resource: native.resource } : {}),
            nativeOperationRef: control.result.nativeOperationRef,
        };
        if (control.result.kind === 'confirmed') return {};
    }
    return native?.kind === 'bound' ? { resource: native.resource }
        : native?.kind === 'pending' ? { nativeOperationRef: native.nativeOperationRef }
            : native?.kind === 'unknown' ? { recovery: native.recovery } : {};
}

/** Whether a creation Setup has anything to run; an empty script body is no work. */
export function managedMachineSetupHasWorkV1(setup: ManagedMachinePresetContentV1['setup'] | undefined): boolean {
    return Boolean(setup?.toolchain || setup?.items?.length || setup?.scripts?.some(script => script.body));
}

/**
 * A host-local full view is the only presentation/execution form of an opaque
 * row. The structural row stays exactly server-shaped; this helper never
 * serializes or mutates it.
 */
export function hydrateManagedOpaquePresetMachineV1(params: Readonly<{
    machine: ManagedOpaquePresetMachineV1;
    opened: ManagedMachinePresetContentV1;
}>): ManagedMachineFullV1 | null {
    const execution = params.opened.preparationExecution;
    const { resource } = params.machine;
    // The Home chose the provider, so its preset names none; the computer it got does.
    const launch = execution?.launch ?? params.opened.launch ?? (params.opened.funding?.kind === 'home' && resource
        ? { provider: resource.contributionRef, schemaVersion: resource.schemaVersion, name: params.opened.name, choices: {} } : undefined);
    if (!launch) return null;
    const setup = execution === undefined ? params.opened.setup : execution.deferredSetup ?? {};
    // Home cannot read a sealed recipe, so it records no Setup at admission and
    // treats an unrecorded creation Setup as pending. The keyholder applies the
    // same rule once it has opened content with Setup work.
    const recorded = params.machine.machineSetup
        ?? (managedMachineSetupHasWorkV1(setup) ? { state: 'pending' as const } : undefined);
    const machineSetup = recorded === undefined ? undefined
        : setup === undefined ? null : { ...recorded, setup,
            ...(params.opened.setupSourceFacts === undefined ? {} : { sourceFacts: params.opened.setupSourceFacts }) };
    if (machineSetup === null) return null;
    // Native identity and detailed observations are sealed with the admitted
    // snapshot. They are restored only in this local keyholding projection;
    // callers must re-project the structural row before any Home response.
    const nativeProjection = readLatestOpaquePresetNativeProjection(params.opened);
    // Home records a Stop on the structural row alone: once it is the newer read, its facts win over the sealed ones and
    // the sealed details it doesn't carry stay.
    const sealed = params.opened.observation;
    const observation = sealed && params.machine.observation && params.machine.observation.observedAt > sealed.observedAt
        ? { ...sealed, ...params.machine.observation } : sealed ?? params.machine.observation;
    const startRefusal = params.machine.startRefusal ?? (params.machine.allocation === 'confirmed-absent'
        && !params.machine.enrolledMachineId && params.opened.nativeResult?.kind === 'rejected'
        ? params.opened.nativeResult.code : undefined);
    const full = ManagedMachineFullV1Schema.safeParse({ ...params.machine, ...nativeProjection, launch,
        ...(startRefusal === undefined ? {} : { startRefusal }),
        ...(params.opened.enrollmentIdentity === undefined ? {} : { enrollmentIdentity: params.opened.enrollmentIdentity }),
        ...(params.opened.reviewedFacts === undefined ? {} : { reviewedFacts: params.opened.reviewedFacts }),
        ...(observation === undefined ? {} : { observation }),
        ...(machineSetup === undefined ? {} : { machineSetup }) });
    return full.success ? full.data : null;
}

/**
 * The Account keyholding host is the one owner of an opaque preset's initial
 * Machine name. An optional sealed override may change only that name; absent
 * an override, each new Machine receives the selected provider's own label.
 */
export async function prepareManagedOpaquePresetAcquireV1(params: Readonly<{
    content: unknown;
    override?: unknown;
    provisioner: Pick<MachineProvisionerContributionV1, 'id' | 'title'>;
    open: ManagedOpaquePresetContentOpenerV1;
}>): Promise<PreparedManagedOpaquePresetAcquireV1 | null> {
    const baseCarrier = ManagedMachinePresetStoredContentV1Schema.safeParse(params.content);
    if (!baseCarrier.success) return null;
    const base = await params.open(baseCarrier.data);
    if (!base?.launch) return null;

    let carrier = baseCarrier.data;
    let opened = { ...base, launch: base.launch };
    let launchName = base.launch.name;
    if (params.override !== undefined) {
        const override = ManagedMachinePresetLaunchNameOverrideV1Schema.safeParse(params.override);
        if (!override.success) return null;
        const overrideCarrier = ManagedMachinePresetStoredContentV1Schema.safeParse(override.data.content);
        if (!overrideCarrier.success) return null;
        const overrideContent = await params.open(overrideCarrier.data);
        if (!overrideContent?.launch) return null;
        const resolved = resolveManagedMachinePresetAcquireOverrideV1({ baseContent: base, overrideContent });
        if (!resolved) return null;
        carrier = overrideCarrier.data;
        opened = { ...overrideContent, launch: overrideContent.launch };
        launchName = resolved.launchName ?? (base.reviewedFacts === undefined
            ? resolvePluginLocalizedStringV2Text(params.provisioner.title).trim() || params.provisioner.id : opened.launch.name);
    } else if (base.reviewedFacts === undefined) {
        // `title` is the selected host declaration's localized display value;
        // `id` remains the canonical non-empty fallback for a malformed label.
        launchName = resolvePluginLocalizedStringV2Text(params.provisioner.title).trim() || params.provisioner.id;
    }
    const full = ManagedMachinePresetContentV1Schema.safeParse({ ...opened,
        launch: { ...opened.launch, name: launchName } });
    if (!full.success || !full.data.launch) return null;
    return { content: carrier, opened: { ...full.data, launch: full.data.launch }, launchName };
}

export type { ManagedMachinePresetLaunchNameOverrideV1 };
