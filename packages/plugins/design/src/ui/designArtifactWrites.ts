import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { ArtifactActionInputSchemasV1, ArtifactActionOutputSchemasV1, DESIGN_SYSTEM_ARTIFACT_KIND_V1, type ArtifactRevisionV1, type RegistryItemPointerV1Schema } from '@happier-dev/plugin-sdk/resources';
import type { z } from 'zod';
import type { HostedWebArtifactBinaryClient, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1 } from '../artifacts/designPackageV1.js';
import type { DesignParameterMedia } from '../artifacts/designParameters.js';
import type { DesignSystemV1 } from '../artifacts/designSystemV1.js';
import { designWorkDocument, type DesignWorkCreation } from '../artifacts/designWorkCreation.js';
import { DESIGN_ACTION_IDS } from '../actions/designActionIds.js';
import type { DesignArtifactExecute } from './designArtifactReads.js';
import { say } from './designText.js';

export type DesignTeamOwner = Extract<NonNullable<ReturnType<typeof ArtifactActionInputSchemasV1['artifact.create']['parse']>['owner']>, { kind: 'team' }>;

export type DesignOwnerSelection = Readonly<{ owner: DesignTeamOwner | null; label: string }>;

export async function chooseDesignArtifactOwner(host: Partial<Pick<PluginUiHostApi, 'selectActionInput'>> | undefined,
    purpose: 'create' | 'copy', signal: AbortSignal, owner?: DesignTeamOwner): Promise<DesignOwnerSelection | null> {
    if (!host?.selectActionInput) return { owner: null, label: say('plugins.design.ui.yours', 'Yours') } as const;
    const selected = await host.selectActionInput({ hostAction: { action: 'artifact.create', projection: 'artifactOwner' },
        purpose, ...(owner ? { owner } : {}) }, { signal });
    if (selected.kind === 'cancelled' || signal.aborted) return null;
    if (selected.kind !== 'artifactOwner') throw new Error(say('plugins.design.ui.theOwnerPickerCouldNot', 'The owner picker could not open.'));
    return { owner: selected.owner?.kind === 'team' ? selected.owner : null, label: selected.label };
}

export async function duplicateDesignArtifact(
    execute: DesignArtifactExecute,
    input: Readonly<{
        ref: Readonly<{ serverId: string; artifactId: string }>;
        title: string;
        revision?: ArtifactRevisionV1;
    }>,
    options: Readonly<{ signal: AbortSignal; host?: Partial<Pick<PluginUiHostApi, 'selectActionInput'>> }>,
): Promise<{ kind: 'approval' } | { kind: 'cancelled' } | { kind: 'copied'; artifactId: string }> {
    const choice = await chooseDesignArtifactOwner(options.host, 'copy', options.signal);
    if (!choice) return { kind: 'cancelled' };
    const result = await execute(DESIGN_ACTION_IDS.duplicate, {
        ...input, ...(choice.owner ? { owner: choice.owner } : { destination: 'personal' }),
    }, { signal: options.signal });
    if (isPluginActionApprovalRequestCreated(result)) return { kind: 'approval' };
    if (!isRecord(result) || typeof result.artifactId !== 'string' || !result.artifactId) {
        throw new Error(say('plugins.design.ui.theCopyCouldNotBe', 'The copy could not be opened.'));
    }
    return { kind: 'copied', artifactId: result.artifactId };
}

export function createHostedDesignWork(
    binary: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload'>,
    executeAction: (id: 'artifact.create', input: JsonValue, options: { signal: AbortSignal }) => Promise<unknown>,
    input: DesignWorkCreation & { media?: DesignParameterMedia },
    signal: AbortSignal,
): Promise<unknown> {
    const { header, filing, snapshot } = designWorkDocument(input);
    const metadata = { header, ...(filing === undefined ? {} : { filing }) };
    if (!input.media) return executeAction('artifact.create', { ...metadata, body: snapshot }, { signal });
    const bytes = encodeDesignPackageV1({ snapshot, assets: [...input.media.assets.values()], fontFaces: input.media.fontFaces });
    const artifactId = globalThis.crypto.randomUUID();
    return binary.withStagedUpload({ artifactId, mime: DESIGN_PACKAGE_MIME_V1, bytes },
        uploadHandle => executeAction('artifact.create', { artifactId, ...metadata, uploadHandle }, { signal }), { signal });
}

export async function createDesignSystemArtifact(
    executeAction: DesignArtifactExecute,
    title: string,
    system: DesignSystemV1,
    signal: AbortSignal,
    owner?: DesignTeamOwner,
) {
    const result = await executeAction('artifact.create', {
        header: { kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, title },
        body: JSON.stringify(system),
        ...(owner ? { owner } : {}),
    }, { signal });
    return readCreatedDesignSystem(result);
}

export async function adoptPublishedDesignSystem(
    executeAction: DesignArtifactExecute,
    source: z.infer<typeof RegistryItemPointerV1Schema>,
    signal: AbortSignal,
    owner?: DesignTeamOwner,
) {
    const result = await executeAction(DESIGN_ACTION_IDS.storeAdopt, {
        kind: 'designSystem', source, ...(owner ? { owner } : {}),
    }, { signal });
    return isPluginActionApprovalRequestCreated(result) ? result : readCreatedDesignSystem(result);
}

function readCreatedDesignSystem(result: unknown) {
    if (isPluginActionApprovalRequestCreated(result)) {
        throw new Error(say('plugins.design.ui.approveTheRequestToFinishSaving', 'Approve the request to finish saving the design system.'));
    }
    const created = ArtifactActionOutputSchemasV1['artifact.create'].safeParse(result);
    if (!created.success) throw new Error(say('plugins.design.ui.theDesignSystemCouldNotBe', 'The design system could not be saved.'));
    return created.data;
}
