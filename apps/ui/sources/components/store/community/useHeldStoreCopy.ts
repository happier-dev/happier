import * as React from 'react';
import { useShallow } from 'zustand/react/shallow';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { getArtifactKindPolicyV1, STORE_COPY_UPDATE_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1,
    WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { readStoreArtifactCopyLineageV1, isWave2CommunityPayloadV1, RegistryCopyLineageV1Schema,
    type RegistryCopyLineageV1, type RegistryItemV1, type RegistryKindV1 } from '@happier-dev/protocol/registries';
import { WorkflowDefinitionArtifactHeaderV1ReadSchema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';

import { useDestinationGlobalParamsSelector } from '@/components/appShell/workspace/DestinationInstanceHost';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { useArtifactInventoryRead } from '@/components/artifacts/useArtifactInventoryRead';
import { readStoreCopyRoute } from '@/components/settings/plugins/model/pluginsSurfaceRoutes';
import { promptCollectionItemHref } from '@/components/settings/prompts/collection/promptCollectionRoutes';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import { isArtifactInventoryReady } from '@/sync/domains/artifacts/artifactInventory';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type { StorageSubscriptionScope } from '@/sync/domains/state/storageSubscriptions';
import { useStorage } from '@/sync/domains/state/storageStore';

type HeldStoreCopy = Readonly<{ artifactId: string; version: string }>;

const OPEN_ONLY_COPY_KINDS = new Map<RegistryKindV1, string>([
    ['designTemplate', DESIGN_WORK_ARTIFACT_KIND_V1],
    ['designSystem', DESIGN_SYSTEM_ARTIFACT_KIND_V1],
    ['workflow', WORKFLOW_DEFINITION_ARTIFACT_KIND_V1],
]);
const openOnlyKindByArtifact = new Map(Array.from(OPEN_ONLY_COPY_KINDS, ([kind, artifactKind]) => [artifactKind, kind] as const));

/** A local editor document can be copied from a listing with a different publication kind. */
export function readHeldStoreCopyRegistryKind(artifactKind: string): RegistryKindV1 | undefined {
    return openOnlyKindByArtifact.get(artifactKind) ?? getArtifactKindPolicyV1(artifactKind).registryKind;
}
export const HELD_STORE_COPY_ARTIFACT_KINDS = Object.freeze([
    ...STORE_COPY_UPDATE_ARTIFACT_KINDS_V1,
    ...OPEN_ONLY_COPY_KINDS.values(),
]);

const NO_KINDS: readonly string[] = Object.freeze([]);
export const heldCopyScope = { settingsScope: true, artifacts: true, artifactsLoaded: true,
    artifactInventoryKindsLoaded: true, artifactInventoryKindsPartial: true } satisfies StorageSubscriptionScope;
export const noSubscription = {} satisfies StorageSubscriptionScope;

/** Where the Account's own document came from in the Store; its header says it, so no body is read. */
export function readStoreCopySource(artifact: DecryptedArtifact) {
    const header = artifact.rawHeader;
    let lineage: RegistryCopyLineageV1 | null | undefined;
    switch (header?.kind) {
        case DESIGN_WORK_ARTIFACT_KIND_V1:
        case DESIGN_SYSTEM_ARTIFACT_KIND_V1:
            lineage = RegistryCopyLineageV1Schema.safeParse(header.storeLineage).data;
            break;
        case WORKFLOW_DEFINITION_ARTIFACT_KIND_V1:
            lineage = WorkflowDefinitionArtifactHeaderV1ReadSchema.safeParse(header).data?.metadata.storeCopy?.lineage;
            break;
        default:
            lineage = readStoreArtifactCopyLineageV1(header ?? undefined);
    }
    return lineage && lineage.memberKey === undefined ? lineage.source : null;
}

/** Where a copied document opens: a Prompt in Prompts, the others in the document view. */
export function storeCopyHref(kind: RegistryItemV1['payload']['kind'], artifactId: string, serverId: string): string {
    return kind === 'prompt' ? promptCollectionItemHref('doc', artifactId, { serverId }) : artifactViewRoute(artifactId);
}

/**
 * The Account's own copy of the listing. Prefer a new copy made on the page, then
 * the named Review copy or the listed version. Design and Workflow handle their own updates.
 */
export function useHeldStoreCopy(item: RegistryItemV1 | null, enabled: boolean, preferredArtifactId: string | undefined): Readonly<{
    copy: HeldStoreCopy | null;
    resolving: boolean;
    retry: (() => void) | null;
    editorArtifactKind: string | null;
}> {
    const payload = enabled ? item?.payload : undefined;
    const versionListed = payload && 'version' in payload ? payload.version : null;
    const editorArtifactKind = (payload && OPEN_ONLY_COPY_KINDS.get(payload.kind)) ?? null;
    const exactBotCopy = payload?.kind === 'botTemplate';
    const artifactKind = exactBotCopy ? BOT_TEMPLATE_ARTIFACT_KIND_V1 : editorArtifactKind ?? (payload && isWave2CommunityPayloadV1(payload)
        && STORE_COPY_UPDATE_ARTIFACT_KINDS_V1.includes(payload.artifactKind) ? payload.artifactKind : null);
    const reviewed = useDestinationGlobalParamsSelector(readStoreCopyRoute);
    const kinds = React.useMemo(() => artifactKind ? [artifactKind] : NO_KINDS, [artifactKind]);
    const held = useStorage(useShallow(state => {
        if (!item || !artifactKind) return { loaded: false, artifactId: null, version: null };
        const loaded = isArtifactInventoryReady(state, kinds);
        let reviewedCopy: HeldStoreCopy | null = null;
        let current: HeldStoreCopy | null = null;
        let earlier: HeldStoreCopy | null = null;
        for (const artifact of Object.values(state.artifacts)) {
            if (artifact.rawHeader?.kind !== artifactKind || !readArtifactAccessCapabilities(artifact).isOwner) continue;
            const source = readStoreCopySource(artifact);
            if (source?.sourceId !== item.summary.sourceId || source.itemId !== item.summary.itemId) continue;
            if (exactBotCopy && source.version !== versionListed) continue;
            const copy = { artifactId: artifact.id, version: source.version };
            if (artifact.id === preferredArtifactId) return { loaded, ...copy };
            if (artifact.id === reviewed) {
                if (!preferredArtifactId) return { loaded, ...copy };
                reviewedCopy = copy;
            }
            if (source.version === versionListed) current ??= copy;
            else earlier ??= copy;
        }
        const copy = reviewed ? reviewedCopy : current ?? earlier;
        return { loaded, artifactId: copy?.artifactId ?? null, version: copy?.version ?? null };
    }), artifactKind ? heldCopyScope : noSubscription);
    const { failed, retry } = useArtifactInventoryRead(artifactKind !== null && !held.loaded, kinds);
    const { artifactId, version } = held;
    const waitingForCopy = artifactKind !== null && artifactId === null && !held.loaded;
    const resolving = waitingForCopy && !failed;
    const retryCopy = waitingForCopy && failed ? retry : null;
    return React.useMemo(() => ({ copy: artifactId && version ? { artifactId, version } : null, resolving,
        retry: retryCopy, editorArtifactKind }), [artifactId, version, resolving, retryCopy, editorArtifactKind]);
}
