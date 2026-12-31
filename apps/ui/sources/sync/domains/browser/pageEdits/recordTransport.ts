import type {
    ActionApprovalRequestCreatedResult,
    ActionExecuteFailure,
} from '@happier-dev/protocol/actions/actionExecutionResult';
import {
    deploymentArtifactReadFailureV1,
    type DeploymentArtifactReadFailureV1,
    type DeploymentArtifactReadResultV1,
} from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import {
    DeploymentVersionDraftV1Schema,
    deploymentVersionOriginalRuleV1,
    projectDeploymentVersionAudiencesV1,
    type DeploymentVersionDraftV1,
    type DeploymentVersionReadableItemV1,
    type DeploymentVersionSaveInputV1,
    type DeploymentVersionWriteResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import type { z } from 'zod';

import {
    createPageEditorRecord, type PageEditorAddressNotChecked, type PageEditorRecordDraft, type PageEditorRecordPorts, type PageEditorRecordSnapshot,
} from './record';

type Target = Parameters<NonNullable<PageEditorRecordPorts['reopen']>>[0];
type PublicationRequest = Parameters<NonNullable<PageEditorRecordPorts['publish']>>[0];
type SaveInput = Omit<DeploymentVersionSaveInputV1, 'serverId'>;
type DeploymentVersionDraftRefV1 = NonNullable<DeploymentVersionReadableItemV1['content']>;
type WriteReceipt = z.infer<typeof DeploymentVersionWriteResultV1Schema>;
type Serving = NonNullable<SaveInput['serving']>;
type Audience = DeploymentVersionReadableItemV1['audience'];
type AdmittedRow = Pick<DeploymentVersionReadableItemV1, 'revision' | 'content' | 'latestPublication' | 'serving' | 'audience'>;
type StoredDraft = DeploymentVersionDraftV1 & { pageEditor: NonNullable<DeploymentVersionDraftV1['pageEditor']> };
type Outcome<T> = ActionExecuteFailure | Readonly<{ ok: true; result: T | ActionApprovalRequestCreatedResult }>;

/** The Environment's existing Actions and exact mode-aware Artifact owner, scoped to one Project. */
export type AdmittedPageEditorVersionActions = Readonly<{
    read(input: Target, signal?: AbortSignal): Promise<Outcome<AdmittedRow | null>>;
    prepareDraft(environmentId: string, draft: DeploymentVersionDraftV1): Promise<Outcome<Pick<SaveInput, 'draft' | 'content'>>>;
    openDraft(environmentId: string, ref: DeploymentVersionDraftRefV1, signal?: AbortSignal): Promise<DeploymentArtifactReadResultV1<DeploymentVersionDraftV1> | ActionExecuteFailure>;
    save(input: SaveInput): Promise<Outcome<WriteReceipt>>;
    turnOff(input: Target & { expectedRevision: number }): Promise<Outcome<WriteReceipt>>;
}>;

export type PreparePageEditorPublication = (input: PublicationRequest, current: Serving | null) => Promise<PageEditorAddressNotChecked | Outcome<
    Required<Pick<SaveInput, 'serving' | 'pageFiles'>> & Pick<SaveInput, 'originDomains'>
>>;

function isApproval<T extends object>(result: T | ActionApprovalRequestCreatedResult): result is ActionApprovalRequestCreatedResult {
    return 'kind' in result && result.kind === 'approval_request_created';
}

function isOriginUnverifiedFailure(result: ActionExecuteFailure): boolean {
    return result.errorCode === 'deployment_access_denied' && typeof result.details === 'object' && result.details !== null
        && 'reason' in result.details && result.details.reason === DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1;
}

function artifactFailure(failure: DeploymentArtifactReadFailureV1): ActionExecuteFailure {
    return { ...failure, errorCode: failure.error };
}

function preparePrivateDraft(
    { name, pageAddress, where, versions }: PageEditorRecordDraft,
    existing: DeploymentVersionDraftV1 | undefined,
): StoredDraft {
    const choicesById = new Map(existing?.choices.map(choice => [choice.id, choice]));
    const edited = new Map<string, DeploymentVersionDraftV1['choices'][number]>(versions.map(({ id, name }) => [id, {
        id, name: name ?? '', sentence: choicesById.get(id)?.sentence ?? null,
    }]));
    const previouslyEdited = new Set<string>(existing?.pageEditor?.versions.map(version => version.id));
    const choices = (existing?.choices ?? []).flatMap(choice => {
        const updated = edited.get(choice.id);
        edited.delete(choice.id);
        return updated ? [updated] : previouslyEdited.has(choice.id) ? [] : [choice];
    });
    return {
        sentence: null,
        ...existing,
        title: name,
        choices: [...choices, ...edited.values()],
        pageEditor: { pageAddress, where, versions: versions.map(version => ({ ...version, entries: [...version.entries] })) },
    };
}

function pagePublication(audience: Audience, revision: number | undefined): PageEditorRecordSnapshot['publication'] {
    if (!audience || revision === undefined) return null;
    const named = [...audience.people.map(person => person.name ?? person.id), ...audience.groups.map(group => group.name)];
    const share = audience.share || null;
    if (named.length) return { revision, audience: null, share, named };
    if (share !== null) return { revision, audience: share === 100 ? 'everybody' : 'share', share, named };
    return audience.us ? { revision, audience: 'onlyUs', share, named } : null;
}

type OpenedDraft = {
    revision: number;
    publicationRevision: number | undefined;
    serving: Serving | null;
    audience: Audience;
    draft: StoredDraft;
};
const changed = { ok: false, error: 'deployment_conflict', errorCode: 'deployment_conflict' } as const;

export function createPageEditorRecordTransport(
    target: Target,
    actions: AdmittedPageEditorVersionActions,
    preparePublication?: PreparePageEditorPublication,
) {
    let opened: Outcome<OpenedDraft | null> | undefined;
    async function load(input: Target, signal?: AbortSignal): Promise<Outcome<OpenedDraft | null>> {
        const read = await actions.read(input, signal);
        if (!read.ok) return read;
        const row = read.result;
        if (row === null || isApproval(row)) return { ok: true, result: row };
        const { content, revision, latestPublication, serving, audience } = row;
        if (!content) return artifactFailure(deploymentArtifactReadFailureV1('missing'));
        const result = await actions.openDraft(input.environmentId, content, signal);
        if (!result.ok) return 'errorCode' in result ? result : artifactFailure(result);
        if (!result.content.pageEditor) return artifactFailure(deploymentArtifactReadFailureV1('content'));
        return { ok: true, result: { revision, publicationRevision: latestPublication?.revision, serving, audience,
            draft: { ...result.content, pageEditor: result.content.pageEditor } } };
    }

    async function write(input: Parameters<NonNullable<PageEditorRecordPorts['save']>>[0], publish?: PublicationRequest) {
        const { environmentId, key, expectedRevision, draft } = input;
        // A read that failed is tried again here; a new change has nothing to read.
        const basis = opened?.ok ? opened : !opened && expectedRevision === null
            ? { ok: true as const, result: null }
            : (opened = await load(input));
        if (!basis.ok) return basis;
        const current = basis.result;
        if (current && isApproval(current)) return { ok: true as const, result: current };
        if ((current?.revision ?? null) !== expectedRevision) return changed;

        const merged = preparePrivateDraft(draft, current?.draft);
        const parsed = DeploymentVersionDraftV1Schema.safeParse(merged);
        if (!parsed.success) return { ok: false as const, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
        const currentServing = current?.serving ?? null;
        const preparedPublication = publish && preparePublication
            ? await preparePublication(publish, currentServing) : { ok: true as const, result: null };
        if (!preparedPublication.ok) return preparedPublication;
        const publication = preparedPublication.result;
        if (publication && isApproval(publication)) return { ok: true as const, result: publication };

        const prepared = await actions.prepareDraft(environmentId, parsed.data);
        if (!prepared.ok) return prepared;
        if (isApproval(prepared.result)) return { ok: true as const, result: prepared.result };

        const receipt = await actions.save({ environmentId, key, expectedRevision, ...prepared.result, ...publication });
        if (!receipt.ok) return isOriginUnverifiedFailure(receipt) ? { ok: false as const, reason: 'addressNotChecked' as const } : receipt;
        if (isApproval(receipt.result)) return receipt;

        const { revision } = receipt.result;
        let serving = currentServing;
        let audience = current?.audience;
        let publicationRevision = current?.publicationRevision;
        if (publication) {
            serving = publication.serving;
            if (!currentServing && serving.rules.length === 0) {
                serving = { ...serving, rules: [deploymentVersionOriginalRuleV1(serving.originalVersionId)] };
            }
            const groupNames = new Map(current?.audience?.groups.map(group => [group.id, group.name]));
            audience = projectDeploymentVersionAudiencesV1(serving, groupNames).audience;
            publicationRevision = revision;
        }
        opened = { ok: true, result: { revision, draft: merged, serving, audience, publicationRevision } };
        return publication
            ? { ok: true as const, result: { ...receipt.result, publication: pagePublication(audience, publicationRevision) } }
            : receipt;
    }

    const ports: PageEditorRecordPorts = {
        reopen: async (input, signal) => {
            const read = await load(input, signal);
            if (!signal?.aborted) opened = read;
            if (!read.ok) return read;
            const row = read.result;
            if (row === null || isApproval(row)) return { ok: true, result: row };
            return {
                ok: true,
                result: {
                    revision: row.revision,
                    publication: pagePublication(row.audience, row.publicationRevision),
                    draft: { ...row.draft.pageEditor, name: row.draft.title },
                },
            };
        },
        save: input => write(input),
        ...(preparePublication ? { publish: (input: PublicationRequest) => write(input, input) } : {}),
        turnOff: async input => {
            if (input.expectedRevision === null) return { ok: false, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
            const receipt = await actions.turnOff({ ...input, expectedRevision: input.expectedRevision });
            if (receipt.ok && !isApproval(receipt.result)) opened = undefined;
            return receipt;
        },
    };
    return createPageEditorRecord(target, ports);
}
