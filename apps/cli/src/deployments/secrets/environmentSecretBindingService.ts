import { prepareEnvironmentSecretBindingsV1, type EnvironmentSecretInstallation } from '@happier-dev/deployments';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { type EnvironmentSecretBindingV1 } from '@happier-dev/deployments/contracts/v1';
import { readEnvironmentMachineSecretGrantEnvelope, type MachineSecretGrantIssuerV1, type MachineSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import type { SavedSecretMaterializerV1 } from '@/settings/secrets/savedSecretCatalog';
import { LaunchSecretReferenceOverlayError, materializeSavedSecretReferenceBinding } from '@/settings/secrets/secretReferenceOverlay';
import { environmentSecretMarkV1, type EnvironmentSecretAnchorV1 } from '@happier-dev/protocol/deployments/environmentSecretAnchorV1';
import { sealMachineSecretGrant } from './machineSecretGrant';
import type { SecretRecipientProof } from './proveSecretRecipient';

/** The Saved Secret could not be read under this operation's custody. */
const materialMissing = () => new PluginError({ code: 'secret_missing', message: 'Environment binding custody is unavailable',
    failureCause: { phase: 'deployment.bindings.prepare.material', errorClass: 'Error', errorCode: 'secret_missing', httpStatus: null } });

export type EnvironmentOperationalSecretBinding = Exclude<EnvironmentSecretBindingV1, { purpose: 'variable' }>;
export type { EnvironmentSecretInstallation };
type OperationalDestination = Readonly<{
    binding: EnvironmentOperationalSecretBinding;
    /** Produced by the destination/Domain/data owner under the same admitted mutation. */
    installations: readonly EnvironmentSecretInstallation[];
}>;
type Destinations = Readonly<{
    runtimeInstallations: readonly EnvironmentSecretInstallation[];
    buildInstallation?: EnvironmentSecretInstallation;
    managedBackupInstallations?: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['managedBackupInstallations'];
    operationalDestinations?: readonly OperationalDestination[];
    domainDestinations?: Parameters<typeof prepareEnvironmentSecretBindingsV1>[0]['domainDestinations'];
}>;

export async function prepareEnvironmentSecretBindings(input: Destinations & Readonly<{
    issuer: Readonly<{ homeId: MachineSecretGrantIssuerV1['homeId']; accountId: MachineSecretGrantIssuerV1['accountId'] | null }>;
    environmentId: string;
    /** From the encrypted content that is saved with these secrets. */
    secretAnchor?: EnvironmentSecretAnchorV1;
    bindings: readonly EnvironmentSecretBindingV1[];
    previousBindings: readonly EnvironmentSecretBindingV1[];
    /** Placement mutations supply the prior admitted assignment for exact retained-use comparison. */
    previousDestinations?: Destinations;
    existingGrants: readonly MachineSecretGrantV1[];
    materializer?: SavedSecretMaterializerV1 | (() => Promise<SavedSecretMaterializerV1>);
    /** Canonical admission rechecks principal, exact purpose owners, resources, installations and approval. */
    assertCurrent: () => Promise<void>;
    /** Required for keys the Home delivered; absent only when every destination is this computer's own local key. */
    recipientProof?: SecretRecipientProof;
}>) {

    const materializerFactory = typeof input.materializer === 'function' ? input.materializer : undefined;
    let materializer: SavedSecretMaterializerV1 | undefined = typeof input.materializer === 'function' ? undefined : input.materializer;
    let materializerPromise: Promise<SavedSecretMaterializerV1> | undefined;
    const secretMark = input.secretAnchor && environmentSecretMarkV1(input.secretAnchor, 'grant');
    try { return await prepareEnvironmentSecretBindingsV1({ ...input,
        existingGrants: input.existingGrants.filter(grant => {
            const envelope = readEnvironmentMachineSecretGrantEnvelope(grant.sealedContent);
            return envelope?.issuer.homeId === input.issuer.homeId
                && (envelope.secretMark === undefined || envelope.secretMark === secretMark);
        }),
        sealGrant: async draft => {
            const { homeId, accountId } = input.issuer;
            if (!accountId) throw new PluginError({ code: 'client_required', message: 'Grant issuer custody is unavailable' });
            await input.recipientProof?.prove({ machineId: draft.subject.machineId, installationId: draft.subject.installationId,
                xWingPublicKey: draft.installationXWingPublicKey });
            return sealMachineSecretGrant({ ...draft, issuer: { homeId, accountId }, ...(secretMark ? { secretMark } : {}) });
        },
        ...(input.materializer ? { resolveSecret: async (binding) => {
            const resolvedMaterializer = materializer ?? (materializerFactory
                ? await (materializerPromise ??= Promise.resolve().then(() => materializerFactory()))
                : undefined);
            if (resolvedMaterializer && !materializer) materializer = resolvedMaterializer;
            if (!resolvedMaterializer) throw new PluginError({ code: 'client_required', message: 'Environment binding custody is unavailable' });
            try {
                const value = materializeSavedSecretReferenceBinding({ requirementName: binding.ref,
                    binding: { ref: binding.ref, revision: binding.resourceRevision }, materializer: resolvedMaterializer, exactReference: true });
                if (value == null) throw materialMissing();
                return value;
            } catch (error) {
                if (error instanceof LaunchSecretReferenceOverlayError) throw materialMissing();
                throw error;
            }
        } } : {}),
    }); } catch (error) {
        if (error instanceof Error && 'code' in error && (error.code === 'secret_missing'
            || error.code === 'client_required' || error.code === 'personal_secret_requires_promotion')) {
            // The inner owner's typed cause names which refusal fired; the message stays content-free.
            const carriesCause = 'failureCause' in error || isPluginError(error) && error.data.failureCause !== undefined;
            throw new PluginError({ code: error.code, message: 'Environment binding custody is unavailable',
                ...(carriesCause ? { failureCause: projectActionFailureCauseV1(error) } : {}) });
        }
        throw error;
    }
}
