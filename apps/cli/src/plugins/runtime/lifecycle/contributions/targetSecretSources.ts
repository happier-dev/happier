import type { CanonicalPluginManifestContributes } from '../../../manifest/types';
import type { PluginInvocationContext, PluginSecretSourceAcquisitionV1, PluginSecretSourceRuntimeV1,
    PluginSecretSourceFailureV1, PluginSecretSourceListRequestV1, PluginSecretSourceListResultV1,
    PluginSecretSourceStoreRequestV1, PluginSecretSourceStoreResultV1,
    PluginSecretSourceVerifyRequestV1, PluginSecretSourceVerifyResultV1 } from '@happier-dev/plugin-sdk';
import { PluginSecretSourceListResultV1Schema, PluginSecretSourceStoreResultV1Schema, PluginSecretSourceVerifyResultV1Schema,
    type PluginSecretSourceContributionV1 } from '@happier-dev/protocol/plugins/contributions/public-types';
import type { PluginRuntimeRegistration } from '@happier-dev/cli-common/plugins/registration';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { PluginRuntimeOccurrenceId } from '../../runtimeSlots';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/savedSecretOperationContext';
import { collectDeclaredPluginSecrets } from '../../context/declaredPluginSecrets';

export type SecretSourceLocatorV1 = Readonly<{
    contribution: PluginContributionIdentityV1;
    account: string;
    reference: string;
}>;

export type SecretSourceCallOptionsV1 = Readonly<{
    signal?: AbortSignal;
    /** Whose plugin settings and sign-in the source uses. Omitted, it is the runtime's own Account. */
    requester?: SavedSecretOperationContextV1;
}>;

export type TargetSecretSourcesV1 = Readonly<{
    list(): readonly Readonly<{ contribution: PluginContributionIdentityV1; title: string;
        capabilities?: PluginSecretSourceContributionV1['capabilities'] }>[];
    acquire(source: SecretSourceLocatorV1, options?: SecretSourceCallOptionsV1): Promise<PluginSecretSourceAcquisitionV1>;
    listFields(contribution: PluginContributionIdentityV1, input: PluginSecretSourceListRequestV1,
        options?: SecretSourceCallOptionsV1): Promise<PluginSecretSourceListResultV1>;
    store(contribution: PluginContributionIdentityV1, input: PluginSecretSourceStoreRequestV1,
        options?: SecretSourceCallOptionsV1): Promise<PluginSecretSourceStoreResultV1>;
    verify(contribution: PluginContributionIdentityV1, input: PluginSecretSourceVerifyRequestV1,
        options?: SecretSourceCallOptionsV1): Promise<PluginSecretSourceVerifyResultV1>;
}>;

/** All that reading a Saved Secret needs: a Session runner reaches the daemon's sources through it. */
export type SavedSecretSourceReaderV1 = Pick<TargetSecretSourcesV1, 'acquire'>;

/** The sign-in is whatever Account secret the source's own plugin declares. */
async function hasConfiguredSignIn(target: Parameters<typeof collectDeclaredPluginSecrets>[0][number],
    context: PluginInvocationContext): Promise<boolean> {
    for (const { declaration } of collectDeclaredPluginSecrets([target])) {
        if (declaration.custody === 'account'
            && (await context.services.secrets.status(declaration.id)).state === 'configured') return true;
    }
    return false;
}

/** Executable projection of the existing manifest/activation registration owner. */
export function createTargetSecretSources(params: Readonly<{
    targets: readonly Readonly<{
        pluginId: string;
        manifest: Parameters<typeof collectDeclaredPluginSecrets>[0][number]['manifest']
            & Readonly<{ contributes: Pick<CanonicalPluginManifestContributes, 'secretSources'> }>;
    }>[];
    registry: Readonly<{
        activateContributionsOnDemand(demands: readonly Readonly<{ pluginId: string; family: 'secretSources'; localId: string }>[]): Promise<unknown>;
        readonly targetRegistrations: readonly Readonly<{ pluginId: string; occurrenceId: PluginRuntimeOccurrenceId; registration: PluginRuntimeRegistration }>[];
        isPluginOccurrenceCurrent(pluginId: string, occurrenceId: PluginRuntimeOccurrenceId): boolean;
    }>;
    createInvocationContext(reference: PluginContributionIdentityV1, occurrenceId: PluginRuntimeOccurrenceId, options?: SecretSourceCallOptionsV1): Readonly<{
        context: PluginInvocationContext;
        complete(): void;
    }>;
}>): TargetSecretSourcesV1 {
    async function invoke<Result>(ref: PluginContributionIdentityV1, options: SecretSourceCallOptionsV1 | undefined,
        run: (runtime: PluginSecretSourceRuntimeV1, context: PluginInvocationContext) => Promise<Result>,
        retryable: boolean): Promise<Result | PluginSecretSourceFailureV1> {
        const signal = options?.signal;
        if (signal?.aborted) return { ok: false, code: 'cancelled' };
        const target = params.targets.find(target => target.pluginId === ref.pluginId
            && target.manifest.contributes.secretSources?.some(declaration => declaration.id === ref.localId));
        if (!target) {
            return { ok: false, code: 'source_unavailable', repair: 'configure' };
        }
        try {
            await params.registry.activateContributionsOnDemand([{ ...ref, family: 'secretSources' }]);
            const entry = params.registry.targetRegistrations.find(candidate => candidate.pluginId === ref.pluginId
                && candidate.registration.family === 'secretSources' && candidate.registration.localId === ref.localId);
            if (!entry || !params.registry.isPluginOccurrenceCurrent(ref.pluginId, entry.occurrenceId)) {
                return { ok: false, code: 'source_unavailable', repair: 'configure' };
            }
            const invocation = params.createInvocationContext(ref, entry.occurrenceId, options);
            try {
                const admission = options?.requester?.machineAdmission;
                // Without a sign-in of their own, a source would use the computer's vault session for somebody else.
                // Settings that can't be read here, such as an encrypted Account's, hold no usable sign-in either.
                if (admission && admission.actorAccountId !== admission.custodianAccountId
                    && !await hasConfiguredSignIn(target, invocation.context).catch(() => false)) {
                    return signal?.aborted ? { ok: false, code: 'cancelled' }
                        : { ok: false, code: 'source_unavailable', repair: 'configure' };
                }
                const runtime = entry.registration.value as PluginSecretSourceRuntimeV1;
                return await run(runtime, invocation.context);
            } finally {
                invocation.complete();
            }
        } catch {
            // Native/plugin errors may contain secret output; only closed reasons escape.
            return signal?.aborted
                ? { ok: false, code: 'cancelled' }
                : { ok: false, code: 'acquisition_failed', ...(retryable ? { repair: 'retry' as const } : {}) };
        }
    }
    return Object.freeze({
        list() {
            return params.targets.flatMap(target => (target.manifest.contributes.secretSources ?? []).map(declaration => ({
                contribution: { pluginId: target.pluginId, localId: declaration.id }, title: declaration.title,
                ...(declaration.capabilities ? { capabilities: declaration.capabilities } : {}),
            })));
        },
        acquire(source, options) {
            return invoke(source.contribution, options,
                (runtime, context) => runtime.acquire({ account: source.account, reference: source.reference }, context), true);
        },
        listFields(contribution, input, options) {
            return invoke(contribution, options,
                async (runtime, context): Promise<PluginSecretSourceListResultV1> => runtime.list
                    ? PluginSecretSourceListResultV1Schema.parse(await runtime.list(input, context)) : { ok: false, code: 'unsupported' }, true);
        },
        store(contribution, input, options) {
            return invoke(contribution, options,
                async (runtime, context): Promise<PluginSecretSourceStoreResultV1> => runtime.store
                    ? PluginSecretSourceStoreResultV1Schema.parse(await runtime.store(input, context)) : { ok: false, code: 'unsupported' }, false);
        },
        verify(contribution, input, options) {
            return invoke(contribution, options,
                async (runtime, context): Promise<PluginSecretSourceVerifyResultV1> => runtime.verify
                    ? PluginSecretSourceVerifyResultV1Schema.parse(await runtime.verify(input, context)) : { ok: false, code: 'unsupported' }, true);
        },
    });
}
