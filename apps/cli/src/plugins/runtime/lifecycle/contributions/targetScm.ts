import type {
    BackendRuntimeRegistration as ScmBackendRuntimeRegistration,
} from '@happier-dev/plugin-sdk/scm/backend';
import type {
    HostingProviderRuntimeRegistration as ScmHostingProviderRuntimeRegistration,
} from '@happier-dev/plugin-sdk/scm/hosting';

import type { ContributionRuntimeRegistration } from '@/plugins/runtime/api/registrationRightsHost';
import { createGuardedRuntimeView } from '@/plugins/runtime/guardedRuntimeView';

import type { ActivationTarget } from '../activation/targets';

type TargetRegistration = Readonly<{
    pluginId: string;
    occurrenceId: string;
    registration: ContributionRuntimeRegistration;
}>;

/**
 * Registration already owns method identity and static-data capture. This
 * target adapter only fences the committed generation's values at invocation;
 * it deliberately does not clone descriptors, walk prototypes, or
 * recapture author-owned structure. The guarded view mirrors the
 * captured object's structure instead, so enumeration and property access
 * report the same members.
 */
function guardCapturedRuntimeValue<T>(params: Readonly<{
    value: T;
    pluginId: string;
    family: 'scmBackends' | 'scmHostingProviders';
    isOccurrenceCurrent(): boolean;
}>): T {
    const guardedByValue = new WeakMap<object, object>();
    /** A method runs on its own object: the view is read-only, and an adapter may hold state or private fields. */
    const methodsByOwner = new WeakMap<object, WeakMap<object, object>>();
    const assertActive = (): void => {
        if (!params.isOccurrenceCurrent()) {
            throw new Error(`Plugin '${params.pluginId}' ${params.family} runtime is no longer active`);
        }
    };
    const assertOperationNotAborted = (args: readonly unknown[]): void => {
        const input = args[0];
        if (!input || typeof input !== 'object') return;
        const operationInput = input as Readonly<{
            signal?: unknown;
            context?: Readonly<{ signal?: unknown }>;
        }>;
        const operationSignals = [operationInput.signal, operationInput.context?.signal];
        if (operationSignals.some((signal) => signal instanceof AbortSignal && signal.aborted)) {
            throw new Error(`Plugin '${params.pluginId}' ${params.family} operation was aborted`);
        }
    };

    const guardFunction = (owner: object, value: Function): unknown => {
        const methods = methodsByOwner.get(owner) ?? new WeakMap<object, object>();
        methodsByOwner.set(owner, methods);
        const cached = methods.get(value);
        if (cached) return cached;
        const guardedFunction = Object.freeze((...args: readonly unknown[]): unknown => {
            assertActive();
            assertOperationNotAborted(args);
            return Reflect.apply(value, owner, args);
        });
        methods.set(value, guardedFunction);
        return guardedFunction;
    };

    const guardObject = (value: object): object => {
        const cached = guardedByValue.get(value);
        if (cached) return cached;
        const guardedObject = createGuardedRuntimeView({ owner: value, guard: member => typeof member === 'function'
            ? guardFunction(value, member) : typeof member === 'object' && member !== null ? guardObject(member) : member });
        guardedByValue.set(value, guardedObject);
        return guardedObject;
    };

    return (typeof params.value === 'object' && params.value !== null ? guardObject(params.value) : params.value) as T;
}

export type TargetScmRuntimeEntries = Readonly<{
    backends: readonly Readonly<{ pluginId: string; occurrenceId: string; registration: ScmBackendRuntimeRegistration }>[];
    hostingProviders: readonly Readonly<{ pluginId: string; occurrenceId: string; registration: ScmHostingProviderRuntimeRegistration }>[];
}>;

export function createTargetScmRuntimeEntries(params: Readonly<{
    activationTargets: readonly ActivationTarget[];
    targetRegistrations: readonly TargetRegistration[];
    isOccurrenceCurrent(): boolean;
}>): TargetScmRuntimeEntries {
    const backends: Array<Readonly<{ pluginId: string; occurrenceId: string; registration: ScmBackendRuntimeRegistration }>> = [];
    const hostingProviders: Array<Readonly<{ pluginId: string; occurrenceId: string; registration: ScmHostingProviderRuntimeRegistration }>> = [];

    for (const entry of params.targetRegistrations) {
        if (entry.registration.family !== 'scmBackends' && entry.registration.family !== 'scmHostingProviders') continue;
        const target = params.activationTargets.find((candidate) => candidate.pluginId === entry.pluginId);
        if (!target) {
            throw new Error(`Target SCM registration '${entry.pluginId}/${entry.registration.localId}' has no activation target`);
        }
        if (entry.registration.family === 'scmBackends') {
            const declaration = target.manifest.contributes.scmBackends.find(
                (backend) => backend.id === entry.registration.localId,
            );
            if (!declaration) {
                throw new Error(`Target SCM backend registration '${entry.pluginId}/${entry.registration.localId}' has no matching manifest contribution`);
            }
            backends.push(Object.freeze({
                pluginId: target.pluginId,
                occurrenceId: entry.occurrenceId,
                registration: Object.freeze({
                    id: declaration.id,
                    ...(entry.registration.value.runtime === undefined
                        ? {}
                        : { runtime: entry.registration.value.runtime }),
                    handlers: guardCapturedRuntimeValue({
                        value: entry.registration.value.handlers,
                        pluginId: target.pluginId,
                        family: 'scmBackends',
                        isOccurrenceCurrent: params.isOccurrenceCurrent,
                    }),
                }),
            }));
            continue;
        }
        const declaration = target.manifest.contributes.scmHostingProviders.find(
            (provider) => provider.id === entry.registration.localId,
        );
        if (!declaration) {
            throw new Error(`Target SCM hosting-provider registration '${entry.pluginId}/${entry.registration.localId}' has no matching manifest contribution`);
        }
        hostingProviders.push(Object.freeze({
            pluginId: target.pluginId,
            occurrenceId: entry.occurrenceId,
            registration: Object.freeze({
                id: declaration.id,
                adapter: guardCapturedRuntimeValue({
                    value: entry.registration.value.adapter,
                    pluginId: target.pluginId,
                    family: 'scmHostingProviders',
                    isOccurrenceCurrent: params.isOccurrenceCurrent,
                }),
            }),
        }));
    }

    return Object.freeze({
        backends: Object.freeze(backends),
        hostingProviders: Object.freeze(hostingProviders),
    });
}
