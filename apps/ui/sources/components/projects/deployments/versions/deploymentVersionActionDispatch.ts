import {
    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, DEPLOYMENT_VERSION_ASK_ACTION_ID_V1,
    type DeploymentVersionWriteActionIdV1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import {
    DeploymentVersionAskResultV1Schema, DeploymentVersionDraftV1Schema, DeploymentVersionSaveInputV1Schema, DeploymentVersionStartInputV1Schema,
    DeploymentVersionWriteResultV1Schema, deploymentVersionStartAllocationRevisionV1, type DeploymentVersionDraftV1, type DeploymentVersionRuleV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import type { DeploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { HappyError } from '@/utils/errors/errors';
import { prepareDeploymentVersionContent } from '../deploymentReadTransport';
import { readDeploymentProjectOwner } from '../useDeploymentProject';
import { settleDeploymentVersionActionResult } from './deploymentVersionActionResult';
import type { DeploymentVersionActions, DeploymentVersionView, DeploymentVersionDraftView } from './deploymentVersionViews';
import { projectDeploymentVersionAudienceRules } from './deploymentVersionAudienceRules';
import { servedChangeId } from './servedChange';

type SaveInput = ReturnType<typeof DeploymentVersionSaveInputV1Schema.parse>;
type SaveDraftCopy = Readonly<Omit<DeploymentVersionDraftV1, 'choices' | 'pageEvents'> & {
    pageEvents?: Readonly<DeploymentVersionDraftV1['pageEvents']>;
    choices: readonly Readonly<Omit<DeploymentVersionDraftV1['choices'][number], 'name'> & { name: string | null }>[];
}>;
type SaveOrigins = Readonly<{
    allowedOrigins?: Readonly<NonNullable<SaveInput['serving']>['allowedOrigins']>;
    originDomains?: Readonly<NonNullable<SaveInput['originDomains']>>;
}>;

function failed(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
}

function privateDraftFailure(failure: DeploymentArtifactReadFailureV1): ActionExecuteFailure {
    return { ...failure, errorCode: failure.error };
}

export function createDeploymentVersionActions(lifetime: ServerAccountScopeLifetime | null,
    projectSourceId: string | null): DeploymentVersionActions {
    const execute = createFrontDoorActionExecute();
    const context = lifetime ? { surface: 'ui' as const, serverId: lifetime.scope.serverId, expectedAccountId: lifetime.scope.accountId } : null;
    const controller = () => lifetime?.isCurrent() && projectSourceId
        ? readDeploymentProjectOwner(lifetime, projectSourceId).controller : null;
    const current = (environmentId: string, key: string) => controller()?.getChangesSnapshot()?.value?.items
        .find(change => change.key === key)?.environments.find(row => row.environmentId === environmentId);
    const refresh = async () => { await controller()?.refreshChanges(); };
    const beforeWrite = (failure: ActionExecuteFailure) =>
        settleDeploymentVersionActionResult({ ...failure, effectAttempted: false }, refresh);
    const refusal = (code: string) => beforeWrite(failed(code));

    async function write(id: DeploymentVersionWriteActionIdV1,
        input: Record<string, unknown> & Readonly<{ environmentId: string; key: string }>) {
        if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
        const result = await execute(id, { ...input, serverId: context.serverId }, context);
        return settleDeploymentVersionActionResult(result, refresh, output => {
            const parsed = DeploymentVersionWriteResultV1Schema.safeParse(output);
            return parsed.success && parsed.data.environmentId === input.environmentId && parsed.data.key === input.key;
        });
    }

    async function withPrivateContent(environmentId: string, draft: DeploymentVersionDraftV1, requireReference: boolean,
        apply: (content: Awaited<ReturnType<typeof prepareDeploymentVersionContent>>) => ReturnType<DeploymentVersionActions['start']>) {
        if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
        const source = await execute('projects.sources.read', { serverId: context.serverId, sourceId: projectSourceId }, context);
        if (!source.ok) return beforeWrite(source);
        const admitted = ProjectSourcesReadOutputV1Schema.safeParse(source.result);
        if (!admitted.success) return refusal('invalid_action_output');
        if (!admitted.data.ok) return beforeWrite({ ...failed(admitted.data.error), details: admitted.data });
        try {
            const content = await prepareDeploymentVersionContent(lifetime, admitted.data.source, environmentId, draft, requireReference);
            return apply(content);
        } catch (error) {
            const cause = projectActionFailureCauseV1(error, 'deployment.artifact.prepare', { allowUnknownErrorCode: true });
            return beforeWrite({
                ...failed(cause.errorCode ?? 'deployment_content_unavailable'), failureCause: cause,
                ...(error instanceof HappyError ? { requestId: error.requestId, details: error.details } : {}),
            });
        }
    }

    async function saveWithDraft(fields: Omit<SaveInput, 'serverId' | 'draft' | 'content'>, draft: SaveDraftCopy) {
        if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
        const parsed = DeploymentVersionSaveInputV1Schema.safeParse({ ...fields, serverId: context.serverId, draft: {
            title: draft.title, sentence: draft.sentence,
            ...(draft.links === undefined ? {} : { links: draft.links }),
            ...(draft.pageAddress ? { pageAddress: draft.pageAddress } : {}),
            ...(draft.pageEditor ? { pageEditor: draft.pageEditor } : {}),
            ...(draft.pageEvents ? { pageEvents: draft.pageEvents } : {}),
            ...(draft.testReading ? { testReading: draft.testReading } : {}),
            choices: draft.choices.map(({ id, name, sentence }) => ({ id, name: name ?? '', sentence })),
        } });
        if (!parsed.success || !parsed.data.draft) return refusal('invalid_parameters');
        const { draft: copy, ...publication } = parsed.data;
        return withPrivateContent(fields.environmentId, copy, false,
            content => write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...publication, ...content }));
    }

    function readDraftForRewrite(environmentId: string, key: string, expectedRevision: number | null) {
        if (expectedRevision === null) return { ok: true, row: undefined, published: undefined } as const;
        const published = current(environmentId, key);
        const row = published ?? controller()?.getChangesSnapshot()?.value?.drafts
            ?.find(draft => draft.environmentId === environmentId && draft.key === key);
        if (row?.revision !== expectedRevision) {
            return { ok: false, failure: failed(row && row.revision > expectedRevision
                ? 'deployment_conflict' : 'deployment_content_unavailable') } as const;
        }
        if (published?.privateContentFailure) return { ok: false, failure: privateDraftFailure(published.privateContentFailure) } as const;
        return { ok: true, row, published } as const;
    }

    const privateCopy = (row: DeploymentVersionView | DeploymentVersionDraftView | undefined) => ({
        ...(row?.links ? { links: row.links } : {}),
        ...(row?.pageAddress ? { pageAddress: row.pageAddress } : {}),
        ...(row?.pageEditor ? { pageEditor: row.pageEditor } : {}),
        ...(row?.testReading ? { testReading: row.testReading } : {}),
        ...(row?.pageEvents ? { pageEvents: [...row.pageEvents] } : {}),
    });
    return {
        async save({ environmentId, expectedRevision, draft, allowedOrigins, originDomains }:
            Parameters<DeploymentVersionActions['save']>[0] & SaveOrigins) {
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            const prior = readDraftForRewrite(environmentId, draft.key, expectedRevision);
            if (!prior.ok) return beforeWrite(prior.failure);
            const { published: old, row } = prior;
            const publicationBefore = old?.serving;
            const originalVersionId = publicationBefore?.originalVersionId ?? draft.choices[0]?.id;
            if (!originalVersionId) return refusal('invalid_parameters');
            const approvedOrigins = publicationBefore?.allowedOrigins ?? [];
            const requestedOrigins = allowedOrigins ?? approvedOrigins;
            const addedBindings = originDomains?.filter(({ origin }) => requestedOrigins.includes(origin) && !approvedOrigins.includes(origin));
            const pageEvents = draft.pageEvents ?? old?.pageEvents?.filter(({ versionId }) => {
                const before = old.choices.find(({ id }) => id === versionId)?.value;
                const after = draft.choices.find(({ id }) => id === versionId)?.value;
                return before?.kind === 'page' && after?.kind === 'page' && before.address === after.address;
            });
            return saveWithDraft({ environmentId, key: draft.key, expectedRevision, serving: {
                originalVersionId,
                versions: draft.choices.map(({ id, value }) => ({ id, value })),
                rules: publicationBefore?.rules ?? [],
                allowedOrigins: [...requestedOrigins],
            }, ...(addedBindings?.length ? { originDomains: addedBindings } : {}) }, {
                ...privateCopy(row), ...draft, ...(pageEvents ? { pageEvents: [...pageEvents] } : {}),
            });
        },
        saveDraft: ({ environmentId, key, expectedRevision, draft }) => {
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            const prior = readDraftForRewrite(environmentId, key, expectedRevision);
            if (!prior.ok) return beforeWrite(prior.failure);
            return saveWithDraft({ environmentId, key, expectedRevision }, { ...privateCopy(prior.row), ...draft });
        },
        async start({ counted, privateDraft, ...input }) {
            if (!counted) {
                if (!input.publication || !privateDraft) return write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, input);
                return withPrivateContent(input.environmentId, privateDraft, true, ({ content }) => content
                    ? write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, { ...input, content })
                    : refusal('deployment_content_unavailable'));
            }
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            if ('ok' in counted.privateDraft) return beforeWrite(privateDraftFailure(counted.privateDraft));
            const { decision, comparison, measures, participation, groupIds, visitors } = counted.plan;
            const draft = DeploymentVersionDraftV1Schema.safeParse({
                ...counted.privateDraft,
                testReading: { decision, comparison, measures, allocationRevision: deploymentVersionStartAllocationRevisionV1(input.expectedRevision) },
            });
            if (!draft.success) return refusal('invalid_parameters');
            return withPrivateContent(input.environmentId, draft.data, true, ({ content }) => {
                if (!content) return refusal('deployment_content_unavailable');
                const admitted = DeploymentVersionStartInputV1Schema.safeParse({
                    ...input, serverId: context?.serverId,
                    ...(participation === undefined ? {} : { participation }), ...(groupIds === undefined ? {} : { groupIds }),
                    ...(visitors === undefined ? {} : { visitors }),
                    counted: { kind: counted.kind, decision, comparison, content },
                });
                return admitted.success ? write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, admitted.data) : refusal('invalid_parameters');
            });
        },
        pause: input => write(DEPLOYMENT_VERSION_PAUSE_ACTION_ID_V1, input),
        stop: input => write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input),
        keep: input => write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, input),
        moveStep: input => write(DEPLOYMENT_VERSION_MOVE_STEP_ACTION_ID_V1, input),
        turnOff: input => write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, input),
        async ask(input) {
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            const result = await execute(DEPLOYMENT_VERSION_ASK_ACTION_ID_V1, { ...input, serverId: context.serverId }, context);
            return settleDeploymentVersionActionResult(result, refresh, output => DeploymentVersionAskResultV1Schema.safeParse(output).success);
        },
        async keepOnPurpose({ environmentId, key, expectedRevision, keep }) {
            const row = current(environmentId, key);
            if (row && row.revision > expectedRevision) return refusal('deployment_conflict');
            if (row?.revision !== expectedRevision || !row.serving) return refusal('deployment_content_unavailable');
            return write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { environmentId, key, expectedRevision, keepOnPurpose: keep });
        },
        async setAudience({ audience, rules: exactRules, steps, environmentId, key, expectedRevision, copyFromEnvironmentId }) {
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            const row = current(environmentId, key);
            if (row && row.revision > expectedRevision) return refusal('deployment_conflict');
            const serving = row?.revision === expectedRevision ? row.serving : undefined;
            if (!serving) return refusal('deployment_content_unavailable');
            let rules: readonly DeploymentVersionRuleV1[];
            if (audience) {
                const versionId = servedChangeId(serving);
                if (versionId === null) return refusal('invalid_parameters');
                const source = copyFromEnvironmentId ? current(copyFromEnvironmentId, key)?.serving : undefined;
                if (copyFromEnvironmentId && !source) return refusal('deployment_content_unavailable');
                if (source && (source.rules.some(rule => rule.within) || serving.rules.some(rule => rule.within))) {
                    rules = source.rules.map(rule => ({ ...rule,
                        versionId: rule.versionId === source.originalVersionId ? serving.originalVersionId : versionId,
                    }));
                } else {
                    rules = projectDeploymentVersionAudienceRules(serving.rules, versionId, audience, serving.originalVersionId);
                }
            } else {
                rules = exactRules;
            }
            return write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, {
                environmentId, key, expectedRevision, rules,
                ...(copyFromEnvironmentId ? { copyFromEnvironmentId } : {}), ...(row?.supportsSteps && steps ? { steps } : {}),
            });
        },
    };
}
