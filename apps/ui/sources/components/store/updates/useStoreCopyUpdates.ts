import * as React from 'react';
import { STORE_COPY_UPDATE_ARTIFACT_KINDS_V1, getArtifactKindPolicyV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, isWave2CommunityArtifactKindV1, registryCopyUpdateKeyV1, type RegistryItemPointerV1,
    type RegistryUpdateCheckResultV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';

import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { readRegistryFailureStatus } from '@/registries/describeRegistrySourceStatus';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import { useStorage } from '@/sync/domains/state/storageStore';

import { heldCopyScope, noSubscription, readStoreCopySource } from '../community/useHeldStoreCopy';

type HeldCopy = Readonly<{ artifactId: string; title: string; kind: Wave2CommunityArtifactKindV1; source: RegistryItemPointerV1 }>;
/** `latest: null`: its source no longer has it, so there is no newer version to name. */
export type StoreCopyUpdate = HeldCopy & Readonly<{ latest: string | null }>;
type CheckedRow = RegistryUpdateCheckResultV1['results'][number];
/** Each copied version's own answer; null when its check failed before the source answered. */
type Checked = ReadonlyMap<string, CheckedRow | null>;

const NOT_CHECKED: Readonly<{ pending: ReturnType<typeof useMountedActionExecution>['getSignal'] | null; checked: Checked | null }> = Object.freeze({ pending: null, checked: null });
const NO_COPIES: readonly HeldCopy[] = Object.freeze([]);
const NO_COPY_INVENTORY: readonly string[] = Object.freeze([]);

/** Newer versions of the documents a person copied from the Store, asked for only when they press Check now. */
export function useStoreCopyUpdates(execution: ReturnType<typeof useMountedActionExecution>, scopeKey: string, presented: boolean) {
    const artifacts = useStorage(state => presented ? state.artifacts : null, presented ? heldCopyScope : noSubscription);
    const loaded = useStorage(state => presented && isArtifactInventoryReady(state, STORE_COPY_UPDATE_ARTIFACT_KINDS_V1),
        presented ? heldCopyScope : noSubscription);
    const { failed, retry } = useArtifactInventoryRead(presented && !loaded,
        presented ? STORE_COPY_UPDATE_ARTIFACT_KINDS_V1 : NO_COPY_INVENTORY);
    const inventoryFailed = presented && failed;
    const inventoryLoading = presented && !loaded && !failed;
    const copies = React.useMemo(() => artifacts ? Object.values(artifacts).flatMap((artifact): HeldCopy[] => {
        const kind = getArtifactKindPolicyV1(artifact.rawHeader?.kind).registryKind;
        if (!kind || !isWave2CommunityArtifactKindV1(kind) || !readArtifactAccessCapabilities(artifact).isOwner
            || !STORE_COPY_UPDATE_ARTIFACT_KINDS_V1.includes(String(artifact.rawHeader?.kind))) return [];
        const source = readStoreCopySource(artifact);
        return source ? [{ artifactId: artifact.id, title: artifact.title ?? source.itemId, kind, source }] : [];
    }) : NO_COPIES, [artifacts]);

    const [state, setState] = React.useState(() => ({ scopeKey, ...NOT_CHECKED }));
    const { pending, checked } = presented && state.scopeKey === scopeKey ? state : NOT_CHECKED;
    const { execute, getSignal, isCurrent, ready } = execution;
    const checking = ready && pending === getSignal;
    const checkNow = React.useCallback(async () => {
        if (!copies.length) return;
        setState(before => ({ scopeKey, pending: getSignal, checked: before.scopeKey === scopeKey ? before.checked : null }));
        const unique = new Map(copies.map(({ kind, source }) => {
            const copy = { kind, source };
            return [registryCopyUpdateKeyV1(copy), copy] as const;
        }));
        const result = await execute('registries.updates.check', { copies: [...unique.values()] }).catch(() => null);
        const reason = result && !result.ok ? readRegistryFailureStatus(result.details, result.errorCode) : undefined;
        const parsed = result?.ok ? REGISTRY_ACTION_OUTPUT_SCHEMAS_V1['registries.updates.check'].safeParse(result.result) : null;
        const byCopy = new Map(parsed?.data?.results.map(row => [row.key, row]));
        const answers = [...unique].map(([key, { kind, source }]): [string, CheckedRow | null] => [
            key, byCopy.get(key) ?? (reason ? { kind, key, sourceId: source.sourceId, upstream: { state: 'unchecked', reason } } : null),
        ]);
        if (isCurrent()) setState({ scopeKey, pending: null, checked: new Map(answers) });
    }, [copies, execute, getSignal, isCurrent, scopeKey]);

    return React.useMemo(() => {
        const entries: StoreCopyUpdate[] = [];
        const results: CheckedRow[] = [];
        let unchecked = 0;
        // A copy updated since the check holds another version, so its old answer no longer counts.
        for (const copy of copies) {
            const answer = checked?.get(registryCopyUpdateKeyV1(copy));
            if (answer === undefined) continue;
            const upstream = answer?.upstream;
            if (!upstream || upstream.state === 'unchecked') {
                unchecked += 1;
                if (answer) results.push(answer);
            }
            else if (upstream.state === 'update_available' && upstream.latest?.kind === 'version') entries.push({ ...copy, latest: upstream.latest.version });
            else if (upstream.state === 'removed_from_source') entries.push({ ...copy, latest: null });
        }
        return { tracked: copies.length, answered: checked ? copies.filter(copy => checked.has(registryCopyUpdateKeyV1(copy))).length - unchecked : 0,
            entries, unchecked, results, checking, loaded, checkNow, inventoryFailed, inventoryLoading, retryInventory: retry };
    }, [copies, checked, checking, loaded, checkNow, inventoryFailed, inventoryLoading, retry]);
}
