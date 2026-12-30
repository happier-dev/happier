import type { ReactNode } from 'react';
import type { ManagedCreationSelectionV1 } from '@happier-dev/protocol/machines/managed/managedConfigurationV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { createMachinePresetCollectionClient, hasOpenedManagedMachinePresetCreationV1, isOpenedManagedMachinePresetV1, type OpenedManagedMachinePresetCreationV1, type OpenedManagedMachinePresetV1, type ManagedMachinePresetListEntryV1 } from '@/sync/ops/machines/machinePresetCollectionClient';

import { isDeferredManagedMachineAuthorPresetDraft, managedMachinePresetOrigin, readManagedMachineSelectionReceipt, type ManagedMachineSelectionDraft } from '@/sync/domains/state/newSessionManagedMachineDraft';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';
import type { resolveMachineDestinationPurposeEligibility } from './buildMachineDestinationModel';
import { resolveHomeMadeMachineRetentionV1, supportedMachineRetentionEffectsV1 } from '@happier-dev/protocol/machines/managed/resolveMachineRetentionPolicyV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ManagedMachineEnrollmentIdentityV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { ManagedProvisionerSelection } from '@/components/settings/machines/managed/MachineProvisionerPicker';
import { describeScheduledPresetRule } from '@/components/settings/machines/managed/managedRetentionPresentation';
import type { ManagedConfiguratorDraft } from '@/components/settings/machines/managed/managedConfiguratorModel';

export {
    createManagedMachineSelectionDraft,
    ManagedMachineSelectionDraftSchema,
    ManagedMachineSelectionDraftReadSchema,
    type ManagedMachineSelectionDraft,
} from '@/sync/domains/state/newSessionManagedMachineDraft';

/**
 * Where a "New machine" review starts. A Project may hand off its exact controller/config selectors.
 * Reopening a one-off can resume everything its receipt reviewed.
 */
export type ManagedMachineConfigurationContinuation = ManagedProvisionerSelection & Readonly<{
    optionsSelectors?: Readonly<Record<string, unknown>>;
    name?: string;
    credentials?: ManagedConfiguratorDraft['credentials'];
    enrollmentIdentity?: ManagedMachineEnrollmentIdentityV1;
    archiveEffect?: ManagedMachineSelectionDraft['archiveEffect'];
}>;

/** A one-off draft's step two, seeded again with its reviewed provider, controller, choices, name, accounts and Keep it. */
export function managedOneOffEditContinuation(draft: ManagedMachineSelectionDraft | null | undefined,
    serverId: string | null | undefined): ManagedMachineConfigurationContinuation | undefined {
    if (!draft || !serverId || isDeferredManagedMachineAuthorPresetDraft(draft) || draft.selection.kind !== 'one-off') return undefined;
    const { launch, controller } = draft.receipt;
    const choices = launch.choices;
    return { serverId, provisioner: buildQualifiedPluginContributionKey(launch.provider),
        ...(controller ? { controller } : {}),
        // Only an object of choices is a query the provider can answer again.
        ...(typeof choices === 'object' && choices !== null && !Array.isArray(choices)
            ? { optionsSelectors: choices as Readonly<Record<string, unknown>> } : {}),
        name: launch.name,
        ...(launch.credentials?.length ? { credentials: launch.credentials } : {}),
        ...(draft.enrollmentIdentity ? { enrollmentIdentity: draft.enrollmentIdentity } : {}),
        archiveEffect: draft.archiveEffect };
}

function presetReviewContent({ name: _name, controllerDisplayName: _label, enrollmentIdentity: _identity,
    launch, ...content }: ManagedMachinePresetContentV1) {
    if (!launch) return content;
    const { name: _launchName, ...launchReview } = launch;
    return { ...content, launch: launchReview };
}

/** Revise the staged choice only when the displayed preset still describes the same work. */
export async function reviseManagedMachinePresetSelection(draft: ManagedMachineSelectionDraft,
    preset: OpenedManagedMachinePresetV1, scope: ServerAccountScope): Promise<ManagedMachineSelectionDraft | null> {
    if (draft.selection.kind !== 'preset' || !draft.presetContentOverride || !draft.presetOrigin || preset.archivedAt !== undefined) return null;
    const { revision: _previousRevision, name: _previousName, recipientEnvelope, ...previousOrigin } = draft.presetOrigin;
    const hadPressedFunding = previousOrigin.homeFunding !== undefined;
    const presetOrigin = managedMachinePresetOrigin(preset, hadPressedFunding, hadPressedFunding);
    const { revision: _revision, recipientEnvelope: _currentEnvelope, ...currentOrigin } = presetOrigin;
    if (!sameStrictJsonValue(previousOrigin, currentOrigin, { omitUndefinedObjectMembers: true })) return null;

    const client = createMachinePresetCollectionClient(scope, preset.homeId);
    const [previous, current] = await client.readAcquireContents(preset, draft.presetContentOverride, recipientEnvelope);
    if (!previous || !current || !sameStrictJsonValue(presetReviewContent(previous), presetReviewContent(current))) return null;

    const selection = { ...draft.selection, revision: preset.revision };
    // A selected custom instance name is independent of the reusable preset's title.
    const launchName = previous.launch?.name === previous.name ? current.launch?.name : previous.launch?.name;
    if (isDeferredManagedMachineAuthorPresetDraft(draft)) {
        const prepared = current.launch && launchName && launchName !== current.launch.name
            ? await client.prepareAcquireOverride(preset, { launchName }) : null;
        if (prepared?.kind === 'failed') return null;
        return { ...draft, selection, presetContentOverride: prepared?.override ?? { content: preset.recipientProjection.content },
            presetOrigin: { ...presetOrigin, name: launchName ?? preset.name } };
    }

    const enrollmentIdentity = draft.enrollmentIdentity ?? previous.enrollmentIdentity;
    const prepared = enrollmentIdentity || launchName && launchName !== current.launch?.name
        ? await client.prepareAcquireOverride(preset, { enrollmentIdentity, launchName }) : null;
    if (prepared?.kind === 'failed') return null;
    return { ...draft, selection, presetOrigin, presetContentOverride: prepared?.override ?? { content: preset.recipientProjection.content },
        receipt: { ...draft.receipt, launch: { ...draft.receipt.launch, name: launchName ?? draft.receipt.launch.name } } };
}

/** A reviewed receipt may continue through the composer's ordinary creation owner. */
export type ManagedMachineUseOptions = Readonly<{ send?: boolean; create?: boolean; prewarmAccountId?: string }>;
/** A place that only remembers which saved preset to start: choosing it is the whole choice, and a machine for one Session is none. */
export type ManagedPresetChoice = (preset: OpenedManagedMachinePresetV1) => void;
export type ManagedMachineUse = (draft: ManagedMachineSelectionDraft, options?: ManagedMachineUseOptions, serverId?: string) => void;

/** Preset offers are presentation, never enrolled Machines or published Runner artifacts. */
export type ManagedMachineSelectionOffer = Readonly<{
    id: string;
    homeId: string;
    /** Stable preset identity; revision is resolved by the existing current offer/configurator. */
    presetId?: string;
    /** A saved preset, a computer the Home provides, or the one-off configuration entry. */
    kind?: 'preset' | 'cloud' | 'one-off';
    title: string;
    /** What it makes and its Keep it rule (lab m-pick: "CX32 · Falkenstein · Until I delete it"); the searchable text. */
    subtitle?: string;
    /** The drawn line, led by its provider (lab m-pick: "Hetzner · CX32 · …"); `extra` ends it. */
    subtitleLine?: (extra?: string) => ReactNode;
    /** A preset's provider mark; the one-off entry has none. */
    mark?: ReactNode;
    /** The composer picker's size columns for a preset ("2 vCPU", its memory and disk, "—" when unknown), or on a phone one fact. */
    columns?: ReactNode;
    /** The composer picker's line under the name: where it runs and its Keep it rule, its size being in the columns. */
    columnsLine?: ReactNode;
    /** What the preset makes, beside its name ("Vercel sandbox"). */
    kindTag?: ReactNode;
    /** What its provider makes, for the picker's Kind filter: a sandbox, a cloud machine, or neither. */
    provisionerKind?: 'sandbox' | 'cloud' | null;
    /** What holds for every offer of its kind, said once under them. */
    sectionNote?: string;
    draft?: ManagedMachineSelectionDraft;
    disabled?: boolean;
    unavailableText?: string;
    /** Its group's read: still running (one held row), or failed (one row whose `onSelect` reads again). */
    read?: 'pending' | 'failed';
    /** The Stop entry: the computers that hold its source's hours. It opens them in place instead of being chosen itself. */
    stopRunning?: Readonly<{
        computers: readonly Readonly<{ managedId: string; name: string }>[];
        /** Reads the Home's local Session list when the person opens the Stop entry. Null means no local basis. */
        readComputers: () => readonly Readonly<{ managedId: string; sessionIds: readonly string[] | null }>[];
        /** Opens one computer's page, where Stop is. */
        onOpen: (managedId: string) => void;
    }>;
    /** Opens shared configuration for an offer which has not yet been reviewed. */
    onSelect?: (options?: Readonly<{ poolId?: string }>) => void;
}>;

export type ManagedMachineDestinationProjection = Readonly<{
    state: 'pending' | 'available' | 'unavailable';
    rowCount: number;
}>;

/** Live controller admission, never stored with a launch snapshot or paid acquisition. */
export type ManagedMachineArchiveChoiceAvailability = Readonly<{
    controllerMachineId?: string;
    controllerName?: string;
    custodian?: NonNullable<Machine['access']>['custodian'];
    custodianAccountId?: string;
    supportedEffects: readonly ManagedMachineSelectionDraft['archiveEffect'][];
    reason?: Extract<ReturnType<typeof resolveMachineDestinationPurposeEligibility>, { eligible: false }>['reason'];
    nativeUnsupportedEffects: readonly ('stop' | 'delete')[];
}>;

/** The reviewed creation chooses retention; it grants no ordinary controller access. */
export function resolveManagedMachineArchiveChoiceAvailability(input: Readonly<{
    draft: ManagedMachineSelectionDraft;
    controller?: Machine;
    /** The admitted managed row pins the same custodian as its controller. */
    controllerOwnership?: 'owned' | 'shared';
    custodianAccountId?: string;
}>): ManagedMachineArchiveChoiceAvailability {
    const receipt = readManagedMachineSelectionReceipt(input.draft);
    const pair = receipt?.controller;
    const controllerMachineId = pair?.machineId;
    const candidate = input.controller;
    const controller = pair && candidate?.id === pair.machineId
        && candidate.installationId === pair.installationId ? candidate : undefined;
    const custodianAccountId = controller?.access?.custodian.accountId ?? input.custodianAccountId;
    const eligibility = pair && (controller || input.controllerOwnership)
        ? { eligible: true as const }
        : { eligible: false as const, reason: 'access_unavailable' as const };
    const nativeEffects = receipt ? supportedMachineRetentionEffectsV1(receipt.retentionCapabilities.supportedIntents) : [];
    return {
        controllerMachineId,
        ...(controller ? { controllerName: getMachineDisplayName(controller) } : {}),
        ...(controller?.access ? { custodian: controller.access.custodian } : {}),
        ...(custodianAccountId ? { custodianAccountId } : {}),
        supportedEffects: eligibility.eligible ? ['keep', ...nativeEffects] : ['keep'],
        ...(!eligibility.eligible ? { reason: eligibility.reason } : {}),
        nativeUnsupportedEffects: (['stop', 'delete'] as const).filter(effect => !nativeEffects.includes(effect)),
    };
}

/** The rule a schedule on this preset follows, where the review had chosen another one that only a direct start uses. */
export function readScheduledPresetRule(draft: ManagedMachineSelectionDraft | null | undefined,
    preset: Pick<OpenedManagedMachinePresetV1, 'retention' | 'stopWhenQuiet'> | null | undefined): string | null {
    const receipt = readManagedMachineSelectionReceipt(draft);
    if (!draft || !receipt || !preset || draft.selection.kind !== 'preset' || receipt.retentionCapabilities.finiteOnly) return null;
    const followed = resolveHomeMadeMachineRetentionV1(preset.retention ?? undefined, preset.stopWhenQuiet);
    return draft.archiveEffect === 'keep' && sameStrictJsonValue(receipt.retention, followed) ? null
        : describeScheduledPresetRule(preset, receipt.retentionCapabilities.supportedIntents);
}

export function managedMachineSelectionOptionId(selection: ManagedCreationSelectionV1): string {
    return selection.kind === 'preset'
        ? `managed-machine:${selection.homeId}:preset:${selection.id}:${selection.revision}`
        : `managed-machine:${selection.homeId}:one-off`;
}

type UnopenedManagedMachinePresetV1 = Exclude<ManagedMachinePresetListEntryV1, OpenedManagedMachinePresetV1>;

/**
 * Current-Home presets open the shared review; no offer admits native effects. A preset this Account cannot open yet
 * keeps its place as an unavailable offer when its presenter can say why (`describeUnopened`); otherwise it is left out.
 */
export function buildManagedMachineSelectionOffers(params: Readonly<{
    homeId: string;
    presets: readonly ManagedMachinePresetListEntryV1[];
    oneOffTitle: string;
    oneOffSubtitle?: string;
    describeOffer?: (preset: OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) => string | undefined;
    describeUnavailable?: (preset: OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) => string | undefined;
    describeUnopened?: (preset: UnopenedManagedMachinePresetV1) => Readonly<{ title: string; reason: string }> | null;
    markFor?: (preset: OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) => ReactNode;
    lineFor?: (preset: OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1, extra?: string) => ReactNode;
    /** The composer picker's parts for a preset row: its kind beside the name, its line and its size columns. */
    pickerPartsFor?: (preset: OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) => Pick<ManagedMachineSelectionOffer, 'kindTag' | 'columnsLine' | 'columns' | 'provisionerKind'>;
    onConfigure: (preset: (OpenedManagedMachinePresetV1 & OpenedManagedMachinePresetCreationV1) | null, options?: Readonly<{ poolId?: string }>) => void;
}>): readonly ManagedMachineSelectionOffer[] {
    return [...params.presets.flatMap((entry): ManagedMachineSelectionOffer[] => {
        if (entry.homeId !== params.homeId || entry.archivedAt !== undefined) return [];
        if (!isOpenedManagedMachinePresetV1(entry)) {
            const unopened = params.describeUnopened?.(entry);
            return unopened ? [{
                id: managedMachineSelectionOptionId({ kind: 'preset', homeId: entry.homeId, id: entry.id, revision: entry.revision }),
                homeId: entry.homeId, presetId: entry.id, kind: 'preset', title: unopened.title,
                disabled: true, unavailableText: unopened.reason,
            }] : [];
        }
        if (!hasOpenedManagedMachinePresetCreationV1(entry)) return [];
        const preset = entry;
        const unavailableText = params.describeUnavailable?.(preset);
        return [{
            id: managedMachineSelectionOptionId({ kind: 'preset', homeId: preset.homeId, id: preset.id, revision: preset.revision }),
            homeId: preset.homeId,
            presetId: preset.id,
            kind: 'preset' as const,
            title: preset.name,
            subtitle: params.describeOffer?.(preset),
            ...(unavailableText === undefined ? {} : { disabled: true, unavailableText }),
            ...(params.markFor ? { mark: params.markFor(preset) } : {}),
            ...(params.lineFor ? { subtitleLine: (extra?: string) => params.lineFor!(preset, extra) } : {}),
            ...(params.pickerPartsFor ? params.pickerPartsFor(preset) : {}),
            onSelect: options => params.onConfigure(preset, options),
        }];
    }), {
        id: `managed-machine:${params.homeId}:one-off`, homeId: params.homeId, kind: 'one-off' as const,
        title: params.oneOffTitle, subtitle: params.oneOffSubtitle,
        onSelect: () => params.onConfigure(null),
    }];
}
