import { isManagedOpaquePresetResourceDependencyV1, type ManagedResourceDependencyV1, type ManagedResourceDispositionV1 } from '@happier-dev/protocol/machines/managed/managedDependencyV1';

import { Modal, type IModal } from '@/modal';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveUnknownAccountActorName } from '@/sync/domains/account/accountActorPresentation';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { requestOpenExternalUrl as openExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import { describeManagedLifecycleState, managedLifecycleActionLabel, type ManagedLifecycleState } from './managedLifecyclePresentation';
import { nativeIdentityLines } from './managedMachineDisplay';
import { managedConfirmedAbsenceState } from './managedCreationPresentation';
import { describeManagedProvisionerKind, readSettledMachineName, readSettledManagedMachineName } from './managedProvisionerKind';

/** What the person knows the resource as; an opaque preset row names no provider. */
function managedResourceProvider(resource: ManagedResourceDependencyV1): Readonly<{ provider: string; name: string }> | null {
    return isManagedOpaquePresetResourceDependencyV1(resource) ? null : describeManagedProvisionerKind(resource.provider);
}

/** The machine it is managed from, by its settled name on the resource's own Home; left out when this device can't name it yet. */
function managedResourceControllerName(resource: ManagedResourceDependencyV1): string | null {
    const machineId = resource.controller?.machineId;
    return machineId ? readSettledMachineName(machineId, resolveServerProfileScopeIdForIdentifier(resource.homeId)) : null;
}

/**
 * What tells this resource apart from another of the same provider, in the words its own page uses (lab m-life
 * recovery): the Happier tag or recovery reference, the native identity and the machine it is managed from.
 */
function managedResourceFacts(resource: ManagedResourceDependencyV1): string[] {
    const controller = managedResourceControllerName(resource);
    const native = isManagedOpaquePresetResourceDependencyV1(resource) ? null : resource;
    return [
        ...(native?.recovery ? [`${t(native.recovery.reference === resource.managedId
            ? 'managedMachines.detail.happierTag' : 'managedMachines.detail.recoveryReference')} ${native.recovery.reference}`] : []),
        ...(native?.resource ? nativeIdentityLines(native.resource.value) : []),
        ...(controller ? [`${t('managedMachines.config.managedFrom')} ${controller}`] : []),
    ];
}

/** The review's recovery facts in the lifecycle vocabulary the machine's own page uses; null when nothing more is known. */
function managedResourceState(resource: ManagedResourceDependencyV1, name: string, provider?: string): ManagedLifecycleState | null {
    if (resource.allocation === 'confirmed-absent') return isManagedOpaquePresetResourceDependencyV1(resource)
        ? { kind: 'absent' } : managedConfirmedAbsenceState(resource);
    if (resource.allocation === 'bound' && resource.observation?.availability === 'absent') return { kind: 'notFound', provider };
    if (resource.cleanup) return resource.cleanup.disposition !== 'pending' ? { kind: 'cleanupUnknown' }
        : { kind: resource.cleanup.reason === 'creation_canceled' ? 'creationCanceledCleanup' : 'deleting' };
    if (resource.allocation === 'may-exist') return { kind: 'mayExist', name };
    if (resource.observation?.availability === 'unavailable') return { kind: 'observationUnavailable' };
    return null;
}

/** A computer made from a preset, by its own name; one that somebody made with a key this person (`accountId`) shared says so. */
function presetComputerName(resource: ManagedResourceDependencyV1, accountId: string | undefined): string | null {
    if (!isManagedOpaquePresetResourceDependencyV1(resource)) return null;
    const name = readSettledManagedMachineName(resource.managedId, resolveServerProfileScopeIdForIdentifier(resource.homeId));
    const owner = accountId === undefined || accountId === resource.custodianAccountId ? null : resolveUnknownAccountActorName('value');
    return owner ? `${name ?? t('common.machine')} · ${owner}` : name;
}

function managedRemovalResourcePresentation(resource: ManagedResourceDependencyV1, accountId?: string): { text: string; notFound: boolean } {
    const provider = managedResourceProvider(resource);
    const name = provider?.name ?? presetComputerName(resource, accountId) ?? t('common.machine');
    const state = managedResourceState(resource, name, provider?.provider);
    if (state?.kind === 'notFound') {
        return { text: `${name} · ${t('managedMachines.creation.absentUnderCurrentKey', { provider: state.provider })}`, notFound: true };
    }
    // A may-exist line already names the resource; it is not said twice.
    if (state?.kind === 'mayExist') {
        return { text: `${describeManagedLifecycleState(state).cause} ${t('managedCleanup.checkAtProvider')}`, notFound: false };
    }
    const presentation = state ? describeManagedLifecycleState(state) : null;
    return { text: presentation ? `${name} · ${presentation.cause ?? presentation.line}` : name, notFound: false };
}

/** One line per resource: its name, then where it stands. `accountId` is the reviewing person's own Account. */
export function describeManagedRemovalResource(resource: ManagedResourceDependencyV1, accountId?: string): string {
    return managedRemovalResourcePresentation(resource, accountId).text;
}

/** The lead when a whole Account is erased, by its person or by a Home administrator. */
function accountErasureReviewLead(showCharges: boolean): readonly string[] {
    return showCharges ? [t('managedCleanup.eraseReview'), t('managedCleanup.pendingDetail')] : [t('managedCleanup.eraseReview')];
}

/** Native owners supply non-secret recovery facts and validate these exact expectations on retry. */
export async function reviewManagedResourceRemoval(
    resources: readonly ManagedResourceDependencyV1[],
    modal: Pick<IModal, 'confirm'> = Modal,
    options?: Readonly<{ confirmationRequired?: boolean; accountErasure?: boolean; accountId?: string }>,
): Promise<ManagedResourceDispositionV1[] | null> {
    const dispositions = resources.map((resource): ManagedResourceDispositionV1 => {
        const lifecycle = {
            managedId: resource.managedId,
            expectedIntentRevision: resource.intentRevision,
            expectedAllocation: resource.allocation,
            responsibility: 'manual' as const,
        };
        return isManagedOpaquePresetResourceDependencyV1(resource) ? { ...lifecycle, opaquePreset: true } : {
            ...lifecycle,
            ...(resource.resource ? { expectedResource: resource.resource } : {}),
            ...(resource.nativeOperationRef ? { expectedNativeOperationRef: resource.nativeOperationRef } : {}),
            ...(resource.recovery ? { expectedRecovery: resource.recovery } : {}),
        };
    });
    if (options?.confirmationRequired === false) return dispositions;
    const rows = resources.map(resource => {
        const { text, notFound } = managedRemovalResourcePresentation(resource, options?.accountId);
        const facts = managedResourceFacts(resource);
        const consoleUrl = isManagedOpaquePresetResourceDependencyV1(resource) ? undefined : resource.recovery?.consoleUrl;
        const link = consoleUrl ? { label: managedLifecycleActionLabel('openProvider', managedResourceProvider(resource)?.provider),
            onPress: () => fireAndForget(openExternalUrl(consoleUrl), { tag: 'reviewManagedResourceRemoval.openConsole' }) } : undefined;
        // The resource's line, then what tells it apart; its console link closes its own facts.
        const lines = [text, ...(facts.length > 0 ? [facts.join('\n')] : [])];
        return { notFound, paragraphs: lines.map((text, index) => ({ text, ...(link && index === lines.length - 1 ? { link } : {}) })) };
    });
    const showCharges = rows.length === 0 || rows.some(row => !row.notFound);
    const lead = options?.accountErasure ? accountErasureReviewLead(showCharges) : showCharges ? [t('managedCleanup.removalReview')] : [];
    const confirmed = await modal.confirm(
        t('managedCleanup.reviewTitle'),
        undefined,
        {
            messageParagraphs: [
                ...lead.map(text => ({ text })),
                ...rows.flatMap(row => row.paragraphs),
            ],
            confirmText: t('managedCleanup.acceptManual'),
            cancelText: t('common.cancel'),
            destructive: true,
        },
    );
    return confirmed ? dispositions : null;
}
