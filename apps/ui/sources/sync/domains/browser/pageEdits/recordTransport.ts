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
    deploymentVersionTargetsExistV1,
    projectDeploymentVersionAudiencesV1,
    type DeploymentVersionDraftV1,
    type DeploymentVersionPageEventV1,
    type DeploymentVersionReadableItemV1,
    type DeploymentVersionSaveInputV1,
    type DeploymentVersionServingV1,
    type DeploymentVersionWriteResultV1Schema,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DEPLOYMENT_VERSION_ORIGIN_UNVERIFIED_REASON_V1 } from '@happier-dev/protocol/deployments/deploymentVersionRefusalsV1';
import type { z } from 'zod';

import {
    createPageEditorRecord, type PageEditorAddressNotChecked, type PageEditorPreparedComparison, type PageEditorRecordDraft, type PageEditorRecordPorts, type PageEditorRecordSnapshot,
} from './record';

type Target = Parameters<NonNullable<PageEditorRecordPorts['reopen']>>[0];
type PublicationRequest = Parameters<NonNullable<PageEditorRecordPorts['publish']>>[0];
type SaveInput = Omit<DeploymentVersionSaveInputV1, 'serverId'>;
type DeploymentVersionDraftRefV1 = NonNullable<DeploymentVersionReadableItemV1['content']>;
type WriteReceipt = z.infer<typeof DeploymentVersionWriteResultV1Schema>;
type Serving = NonNullable<SaveInput['serving']>;
type Audience = DeploymentVersionReadableItemV1['audience'];
type EditorRowFields = 'revision' | 'content' | 'latestPublication' | 'serving' | 'audience';
type AdmittedRow = Pick<DeploymentVersionReadableItemV1, EditorRowFields> & Partial<Omit<DeploymentVersionReadableItemV1, EditorRowFields>>;
type ComparisonAddress = Pick<DeploymentVersionReadableItemV1, 'environmentName' | 'production'>;
type StoredDraft = DeploymentVersionDraftV1 & { pageEditor: NonNullable<DeploymentVersionDraftV1['pageEditor']> };
type Outcome<T> = ActionExecuteFailure | Readonly<{ ok: true; result: T | ActionApprovalRequestCreatedResult }>;

/** The Environment's existing Actions and exact mode-aware Artifact owner, scoped to one Project. */
export type AdmittedPageEditorVersionActions = Readonly<{
    read(input: Target, signal?: AbortSignal): Promise<Outcome<AdmittedRow | null>>;
    readComparisonAddress?(): Promise<ActionExecuteFailure | Readonly<{ ok: true; result: ComparisonAddress }>>;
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

function preparePublishedPageEvents(
    { name, pageAddress, versions }: PageEditorRecordDraft,
    existing: DeploymentVersionDraftV1 | undefined,
    serving: Serving,
): DeploymentVersionPageEventV1[] {
    const editedIds = new Set<string>(versions.map(version => version.id));
    for (const version of existing?.pageEditor?.versions ?? []) editedIds.add(version.id);
    const pageIds = new Set(serving.versions.filter(version => version.value.kind === 'page').map(version => version.id));
    const events = (existing?.pageEvents ?? []).filter(event => !editedIds.has(event.versionId));
    for (const { id: versionId, entries } of versions) {
        if (!pageIds.has(versionId)) continue;
        const shown = entries.filter(entry => !entry.hidden);
        // Only a change that does nothing but count is named after what it counts.
        const meaning = shown.every(({ payload }) => payload.kind === 'event') ? name : null;
        for (const { id: ruleId, payload } of shown) {
            if (payload.kind !== 'event') continue;
            events.push({ versionId, ruleId, name: payload.rule.name, meaning, address: pageAddress, pathIndex: 0 });
        }
    }
    return events;
}

function pagePublication(audience: Audience, serving: DeploymentVersionServingV1 | null, revision: number | undefined): PageEditorRecordSnapshot['publication'] {
    if (!audience || revision === undefined) return null;
    const test = serving?.test;
    if (serving && test?.state === 'running' && Date.now() >= test.startedAtMs) {
        // From its first day on, the running test alone decides who sees the change, whatever the rules around it say.
        const changed = test.shares.reduce((sum, { versionId, percent }) => versionId === serving.originalVersionId ? sum : sum + percent, 0);
        const share = Math.round(changed * (test.participation ?? 100) / 100);
        return { revision, audience: 'share', share: Math.min(99, Math.max(1, share)), named: [] };
    }
    const named = [...audience.people.map(person => person.name ?? person.id), ...audience.groups.map(group => group.name)];
    const share = audience.share || null;
    const { visitors, restricted } = audience;
    if (named.length || visitors?.length || restricted?.length) return { revision, audience: null, share, named,
        ...(visitors?.length ? { visitors } : {}), ...(restricted?.length ? { restricted } : {}) };
    if (share !== null) return { revision, audience: share === 100 ? 'everybody' : 'share', share, named };
    return audience.us ? { revision, audience: 'onlyUs', share, named } : null;
}

type OpenedDraft = {
    row: AdmittedRow;
    publicationRevision: number | undefined;
    draft: StoredDraft;
};
function publicationServing(serving: Serving, current: Serving | null): Serving {
    return !current && serving.rules.length === 0
        ? { ...serving, rules: [deploymentVersionOriginalRuleV1(serving.originalVersionId)] }
        : serving;
}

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
        const { content } = row;
        if (!content) return artifactFailure(deploymentArtifactReadFailureV1('missing'));
        const result = await actions.openDraft(input.environmentId, content, signal);
        if (!result.ok) return 'errorCode' in result ? result : artifactFailure(result);
        if (!result.content.pageEditor) return artifactFailure(deploymentArtifactReadFailureV1('content'));
        return { ok: true, result: { row, publicationRevision: row.latestPublication?.revision, draft: { ...result.content, pageEditor: result.content.pageEditor } } };
    }

    async function prepareWrite(input: Parameters<NonNullable<PageEditorRecordPorts['save']>>[0], publish?: PublicationRequest) {
        const { expectedRevision, draft } = input;
        // A read that failed is tried again here; a new change has nothing to read.
        const basis = opened?.ok ? opened : !opened && expectedRevision === null
            ? { ok: true as const, result: null }
            : (opened = await load(input));
        if (!basis.ok) return basis;
        const current = basis.result;
        if (current && isApproval(current)) return { ok: true as const, result: current };
        if ((current?.row.revision ?? null) !== expectedRevision) return changed;

        const merged = preparePrivateDraft(draft, current?.draft);
        const parsed = DeploymentVersionDraftV1Schema.safeParse(merged);
        if (!parsed.success) return { ok: false as const, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
        const currentServing = current?.row.serving ?? null;
        const preparedPublication = publish && preparePublication
            ? await preparePublication(publish, currentServing) : { ok: true as const, result: null };
        if (!preparedPublication.ok) return preparedPublication;
        const publication = preparedPublication.result;
        if (publication && isApproval(publication)) return { ok: true as const, result: publication };

        if (!publication) return { ok: true as const, result: { current, merged, draft: parsed.data, publication } };

        const pageEvents = preparePublishedPageEvents(draft, current?.draft, publication.serving);
        return { ok: true as const, result: { current, merged: { ...merged, pageEvents }, draft: { ...parsed.data, pageEvents }, publication } };
    }

    async function write(input: Parameters<NonNullable<PageEditorRecordPorts['save']>>[0], publish?: PublicationRequest) {
        const { environmentId, key, expectedRevision } = input;
        const preparation = await prepareWrite(input, publish);
        if (!preparation.ok) return preparation;
        if (isApproval(preparation.result)) return { ok: true as const, result: preparation.result };
        const { current, merged, draft, publication } = preparation.result;
        const prepared = await actions.prepareDraft(environmentId, draft);
        if (!prepared.ok) return prepared;
        if (isApproval(prepared.result)) return { ok: true as const, result: prepared.result };

        const receipt = await actions.save({ environmentId, key, expectedRevision, ...prepared.result, ...publication });
        if (!receipt.ok) return isOriginUnverifiedFailure(receipt) ? { ok: false as const, reason: 'addressNotChecked' as const } : receipt;
        if (isApproval(receipt.result)) return receipt;

        const { revision } = receipt.result;
        const currentServing = current?.row.serving ?? null;
        const serving = publication ? { ...publicationServing(publication.serving, currentServing), test: currentServing?.test ?? null } : currentServing;
        const groupNames = new Map(current?.row.audience?.groups.map(group => [group.id, group.name]));
        const audience = publication && serving ? projectDeploymentVersionAudiencesV1(serving, groupNames).audience : current?.row.audience;
        opened = { ok: true, result: { row: { ...current?.row, revision, serving, audience,
            content: prepared.result.content ?? current?.row.content ?? null }, draft: merged,
            publicationRevision: publication ? revision : current?.publicationRevision } };
        return publication
            ? { ok: true as const, result: { ...receipt.result, publication: pagePublication(audience, serving, revision) } }
            : receipt;
    }

    async function prepareComparison(input: PublicationRequest) {
        const prepared = await prepareWrite(input, input);
        if (!prepared.ok) return prepared;
        if (isApproval(prepared.result)) return { ok: true as const, result: prepared.result };
        const { current, draft, publication } = prepared.result;
        if (!publication || !actions.readComparisonAddress) return { ok: false as const, error: 'deployment_content_unavailable', errorCode: 'deployment_content_unavailable' };
        const before = current?.row;
        const address = before?.environmentName !== undefined && before.production !== undefined
            ? { ok: true as const, result: { environmentName: before.environmentName, production: before.production } }
            : await actions.readComparisonAddress();
        if (!address.ok) return address;
        const { key, environmentId, expectedRevision } = input;
        const proposed = publicationServing(publication.serving, before?.serving ?? null);
        // Who sees the change now. The proposed rules can't say: an edited page no longer has the version people got.
        const now = before?.serving ? projectDeploymentVersionAudiencesV1(before.serving, new Map(before.audience?.groups.map(group => [group.id, group.name]))) : undefined;
        const withTest: DeploymentVersionServingV1 = { ...proposed, test: before?.serving?.test ?? null };
        const serving = withTest.test && !deploymentVersionTargetsExistV1(withTest) ? { ...proposed, test: null } : withTest;
        const row = {
            ...before, ...address.result, environmentId, key, mayChange: true, revision: (expectedRevision ?? 0) + 1,
            changedAtMs: before?.changedAtMs ?? 0, lastAskedOnDay: before?.lastAskedOnDay ?? null,
            content: before?.content ?? null, serving, audience: before?.audience ?? now?.audience, offFor: now?.offFor,
        } satisfies DeploymentVersionReadableItemV1;
        return { ok: true as const, result: { row, draft, publication: { expectedRevision, ...publication },
            turnedOff: before?.serving?.rules.every(rule => rule.off) ?? false } satisfies PageEditorPreparedComparison };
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
                    revision: row.row.revision,
                    publication: pagePublication(row.row.audience, row.row.serving, row.publicationRevision),
                    draft: { ...row.draft.pageEditor, name: row.draft.title },
                },
            };
        },
        save: input => write(input),
        ...(preparePublication ? { publish: (input: PublicationRequest) => write(input, input) } : {}),
        ...(preparePublication && actions.readComparisonAddress ? { prepareComparison } : {}),
        turnOff: async input => {
            if (input.expectedRevision === null) return { ok: false, error: 'invalid_parameters', errorCode: 'invalid_parameters' };
            const receipt = await actions.turnOff({ ...input, expectedRevision: input.expectedRevision });
            if (receipt.ok && !isApproval(receipt.result)) opened = undefined;
            return receipt;
        },
    };
    return createPageEditorRecord(target, ports);
}
