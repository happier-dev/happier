import * as React from 'react';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, type RegistryUpdateCheckResultV1, type RegistryKindV1, type RegistryAppUpdateDemandV1 } from '@happier-dev/protocol/registries';
import type { MountedAuthoringActionExecute } from '@/sync/ops/actions/sessionAuthoringActions';
import type { DeploymentEnvironmentDetailV1 } from '@happier-dev/deployments/contracts/v1';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { z } from 'zod/mini';
import { invalidateUiRegistryUpdateMemoV1, RegistryUpdateMachineFailureSchema, type RegistryUpdateMachineFailure } from './registryHostDeps';
import { useRegistryActionRead } from './useRegistryActionRead';
import { useMachineListStatusForServer } from '@/sync/store/hooks';
import { useRegistrySourceRevision } from './useRegistrySourceRevision';

export type RegistryUpdateCheckState = Readonly<{
    checking: boolean;
    /** Last complete check; an unchecked item cannot advance this freshness fact. */
    checkedAt: number | null;
    /** Timestamp carried by the latest finite reply, including partial coverage. */
    attemptedAt?: number | null;
    failed: boolean;
    code: string | null;
    machineFailures?: readonly RegistryUpdateMachineFailure[];
    /** Latest attempt, including the per-item source failures the tracker deliberately does not persist. */
    results: RegistryUpdateCheckResultV1['results'];
    /** Native versions held when this attempt began; newer native facts supersede its overlay. */
    basis?: ReadonlyMap<string, string>;
}>;
const MachineFailuresSchema = z.array(RegistryUpdateMachineFailureSchema);
const EMPTY_CHECK: RegistryUpdateCheckState = Object.freeze({ checking: false, checkedAt: null, failed: false, code: null, results: [] });

/** Transient user-requested checks, shared by Updates and the item detail; no schedule or durable failure state. */
export function useRegistryUpdateCheck(input: Readonly<{
    scopeKey: string;
    scope?: ServerAccountScope | null;
    execute: MountedAuthoringActionExecute;
    isCurrent: () => boolean;
    kind?: RegistryKindV1;
    keys?: readonly string[];
    environments?: readonly RegistryAppUpdateDemandV1[];
    retry: () => void;
    enabled?: boolean;
    captureBasis?: () => ReadonlyMap<string, string>;
}>) {
    const { scopeKey, scope, execute, isCurrent, kind, retry } = input;
    const keysKey = JSON.stringify(input.keys ?? null);
    const environmentsKey = JSON.stringify(input.environments ?? []);
    const requestKey = JSON.stringify([scopeKey, kind ?? null, keysKey, environmentsKey]);
    const enabled = input.enabled !== false;
    const [state, setState] = React.useState(() => ({ key: requestKey, check: EMPTY_CHECK }));
    const latest = React.useRef({ scopeKey, requestKey, enabled, isCurrent, captureBasis: input.captureBasis });
    latest.current = { scopeKey, requestKey, enabled, isCurrent, captureBasis: input.captureBasis };
    const checkNow = React.useCallback(async () => {
        const scopeIsCurrent = () => latest.current.scopeKey === scopeKey && latest.current.isCurrent();
        const canPresent = () => latest.current.enabled && latest.current.requestKey === requestKey && scopeIsCurrent();
        if (!canPresent()) return;
        const basis = latest.current.captureBasis?.();
        setState(previous => ({ key: requestKey, check: { ...(previous.key === requestKey ? previous.check : EMPTY_CHECK), checking: true } }));
        try {
            const keys: string[] | null = JSON.parse(keysKey);
            const environments: RegistryAppUpdateDemandV1[] = JSON.parse(environmentsKey);
            const demand = kind === 'app' ? { kind, environments }
                : { ...(kind ? { kind } : {}), ...(keys ? { keys } : {}) };
            if (kind === 'app' && scope) invalidateUiRegistryUpdateMemoV1(scope, demand);
            const result = await execute('registries.updates.check', demand);
            if (!scopeIsCurrent()) return;
            const details = result.ok ? undefined : readRecord(result.details);
            const machineFailures = MachineFailuresSchema.safeParse(details?.machineFailures).data;
            const output = result.ok ? result.result : details?.partialUpdateCheck;
            const parsed = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].safeParse(output);
            setState(previous => {
                if (previous.key !== requestKey) return previous;
                const before = previous.check;
                if (!parsed.success) return { key: requestKey, check: { ...before, checking: false, failed: true,
                    code: result.ok ? 'invalid_action_output' : result.errorCode ?? result.error, machineFailures } };
                const failures = parsed.data.results.flatMap(item => item.upstream.state === 'unchecked' ? [item.upstream.reason.state] : []);
                const failed = !result.ok || failures.length > 0;
                return { key: requestKey, check: { checking: false,
                    attemptedAt: parsed.data.checkedAt,
                    checkedAt: failed ? before.checkedAt : parsed.data.checkedAt,
                    failed, code: !result.ok ? result.errorCode ?? result.error : failures.length ? [...new Set(failures)].join(',') : null,
                    results: parsed.data.results, machineFailures, ...(basis ? { basis } : {}) } };
            });
            if (canPresent()) retry();
        } catch (error) {
            if (scopeIsCurrent()) setState(previous => previous.key === requestKey
                ? { key: requestKey, check: { ...previous.check, checking: false, failed: true,
                    code: error instanceof Error ? error.message : 'unknown', machineFailures: undefined } }
                : previous);
        }
    }, [scopeKey, scope, requestKey, execute, kind, keysKey, environmentsKey, retry]);
    return { check: enabled && isCurrent() && state.key === requestKey ? state.check : EMPTY_CHECK, checkNow };
}

/** The open Environment supplies its exact finite demand; the registry owner owns the observation. */
export function useRegistryAppUpdate(detail: DeploymentEnvironmentDetailV1 | null, enabled: boolean, scope: ServerAccountScope) {
    const environment = detail?.environment;
    const templateRef = detail?.content?.template?.templateRef;
    const sourceId = templateRef?.sourceId;
    const itemId = templateRef?.itemId;
    const active = enabled && Boolean(environment?.capabilities.read && templateRef);
    const sourceIds = React.useMemo(() => sourceId ? [sourceId] : undefined, [sourceId]);
    const sourceRevision = useRegistrySourceRevision(active, sourceIds, scope);
    const machineInventory = useMachineListStatusForServer(active ? scope.serverId : '');
    const input = React.useMemo(() => ({ kind: 'app' as const, environments: environment
        ? [{ environmentId: environment.id, expectedRevision: environment.revision }] : [] }), [environment?.id, environment?.revision]);
    const cacheKey = React.useMemo(() => environment && templateRef
        ? JSON.stringify({ environmentId: environment.id, sourceId, itemId, ref: templateRef.ref })
        : '', [environment?.id, sourceId, itemId, templateRef?.ref]);
    const read = useRegistryActionRead('registries.updates.check', input,
        value => value, sourceRevision, active, {
            scope,
            installMachineId: environment?.controllerMachineId,
            sourceIds,
            cacheKey,
            resolving: active && machineInventory === 'loading',
        });
    const result = active && !read.stale && read.error === null
        ? read.value?.results.find(result => result.key === environment?.id) : undefined;
    return { upstream: result?.upstream ?? null, sourceTitle: result?.sourceTitle,
        loading: read.loading, error: read.error, status: read.status, refresh: read.refresh };
}
