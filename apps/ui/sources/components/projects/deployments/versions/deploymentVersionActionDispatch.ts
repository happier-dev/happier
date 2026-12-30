import {
    DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_START_ACTION_ID_V1, DEPLOYMENT_VERSION_STOP_ACTION_ID_V1,
    DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1,
    DeploymentVersionSaveInputV1Schema, DeploymentVersionWriteResultV1Schema, type DeploymentVersionDraftV1,
} from '@happier-dev/protocol';
import type { DeploymentVersionWriteActionIdV1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { projectActionFailureCauseV1, type ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { HappyError } from '@/utils/errors/errors';
import { prepareDeploymentVersionContent } from '../deploymentReadTransport';
import { readDeploymentProjectOwner } from '../useDeploymentProject';
import { settleDeploymentVersionActionResult } from './deploymentVersionActionResult';
import type { DeploymentVersionActions } from './deploymentVersionViews';
import { projectDeploymentVersionAudienceRules } from './deploymentVersionAudienceRules';
import { servedChangeId } from './servedChange';

type SaveInput = ReturnType<typeof DeploymentVersionSaveInputV1Schema.parse>;
type SaveDraftCopy = Readonly<Omit<DeploymentVersionDraftV1, 'choices'> & {
    choices: readonly Readonly<Omit<DeploymentVersionDraftV1['choices'][number], 'name'> & { name: string | null }>[];
}>;
type SaveOrigins = Readonly<{
    allowedOrigins?: Readonly<NonNullable<SaveInput['serving']>['allowedOrigins']>;
    originDomains?: Readonly<NonNullable<SaveInput['originDomains']>>;
}>;

function failed(errorCode: string): ActionExecuteFailure {
    return { ok: false, errorCode, error: errorCode };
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
    const refusal = (code: string) => settleDeploymentVersionActionResult(failed(code), refresh);

    async function write(id: DeploymentVersionWriteActionIdV1,
        input: Record<string, unknown> & Readonly<{ environmentId: string; key: string }>) {
        if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
        const result = await execute(id, { ...input, serverId: context.serverId }, context);
        return settleDeploymentVersionActionResult(result, refresh, output => {
            const parsed = DeploymentVersionWriteResultV1Schema.safeParse(output);
            return parsed.success && parsed.data.environmentId === input.environmentId && parsed.data.key === input.key;
        });
    }

    async function saveWithDraft(fields: Omit<SaveInput, 'serverId' | 'draft' | 'content'>, draft: SaveDraftCopy) {
        if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
        const parsed = DeploymentVersionSaveInputV1Schema.safeParse({ ...fields, serverId: context.serverId, draft: {
            title: draft.title, sentence: draft.sentence,
            choices: draft.choices.map(({ id, name, sentence }) => ({ id, name: name ?? '', sentence })),
        } });
        if (!parsed.success || !parsed.data.draft) return refusal('invalid_parameters');
        const { draft: copy, ...publication } = parsed.data;
        const source = await execute('projects.sources.read', { serverId: context.serverId, sourceId: projectSourceId }, context);
        if (!source.ok) return settleDeploymentVersionActionResult(source, refresh);
        const admitted = ProjectSourcesReadOutputV1Schema.safeParse(source.result);
        if (!admitted.success) return refusal('invalid_action_output');
        if (!admitted.data.ok) return settleDeploymentVersionActionResult({
            ...failed(admitted.data.error), details: admitted.data, effectAttempted: admitted.data.effectAttempted,
        }, refresh);
        try {
            const content = await prepareDeploymentVersionContent(lifetime, admitted.data.source.owner, fields.environmentId, copy);
            return write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { ...publication, ...content });
        } catch (error) {
            const cause = projectActionFailureCauseV1(error, 'deployment.artifact.prepare', { allowUnknownErrorCode: true });
            return settleDeploymentVersionActionResult({
                ...failed(cause.errorCode ?? 'deployment_content_unavailable'), failureCause: cause,
                ...(error instanceof HappyError ? { requestId: error.requestId, details: error.details, effectAttempted: error.effectAttempted } : {}),
            }, refresh);
        }
    }

    return {
        async save({ environmentId, expectedRevision, draft, allowedOrigins, originDomains }:
            Parameters<DeploymentVersionActions['save']>[0] & SaveOrigins) {
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            const old = expectedRevision === null ? undefined : current(environmentId, draft.key);
            const privateDraft = expectedRevision === null || old ? undefined : controller()?.getChangesSnapshot()?.value?.drafts
                ?.find(row => row.environmentId === environmentId && row.key === draft.key);
            const currentRevision = (old ?? privateDraft)?.revision;
            if (expectedRevision !== null && currentRevision !== expectedRevision) {
                return refusal(currentRevision !== undefined && currentRevision > expectedRevision
                    ? 'deployment_conflict' : 'deployment_content_unavailable');
            }
            const publicationBefore = old?.serving;
            const originalVersionId = publicationBefore?.originalVersionId ?? draft.choices[0]?.id;
            if (!originalVersionId) return refusal('invalid_parameters');
            const approvedOrigins = publicationBefore?.allowedOrigins ?? [];
            const requestedOrigins = allowedOrigins ?? approvedOrigins;
            const addedBindings = originDomains?.filter(({ origin }) => requestedOrigins.includes(origin) && !approvedOrigins.includes(origin));
            return saveWithDraft({ environmentId, key: draft.key, expectedRevision, serving: {
                originalVersionId,
                versions: draft.choices.map(({ id, value }) => ({ id, value })),
                rules: publicationBefore?.rules ?? [{ id: originalVersionId, versionId: originalVersionId, kind: 'everyone', off: false }],
                allowedOrigins: [...requestedOrigins],
            }, ...(addedBindings?.length ? { originDomains: addedBindings } : {}) }, draft);
        },
        saveDraft: ({ environmentId, key, expectedRevision, draft }) => saveWithDraft({ environmentId, key, expectedRevision }, draft),
        start: ({ environmentId, key, expectedRevision, shares, newVisitorsUntilMs, resultOnMs, ruleId }) =>
            write(DEPLOYMENT_VERSION_START_ACTION_ID_V1, {
                environmentId, key, expectedRevision, shares, newVisitorsUntilMs, resultOnMs, ...(ruleId === undefined ? {} : { ruleId }),
            }),
        stop: input => write(DEPLOYMENT_VERSION_STOP_ACTION_ID_V1, input),
        keep: input => write(DEPLOYMENT_VERSION_KEEP_ACTION_ID_V1, input),
        turnOff: input => write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, input),
        async keepOnPurpose({ environmentId, key, expectedRevision, keep }) {
            const row = current(environmentId, key);
            if (row && row.revision > expectedRevision) return refusal('deployment_conflict');
            if (row?.revision !== expectedRevision || !row.serving) return refusal('deployment_content_unavailable');
            return write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, { environmentId, key, expectedRevision, keepOnPurpose: keep });
        },
        async setAudience({ audience, environmentId, key, expectedRevision }) {
            if (!lifetime?.isCurrent() || !context || !projectSourceId) return refusal('action_account_scope_changed');
            const row = current(environmentId, key);
            if (row && row.revision > expectedRevision) return refusal('deployment_conflict');
            const serving = row?.revision === expectedRevision ? row.serving : undefined;
            if (!serving) return refusal('deployment_content_unavailable');
            const versionId = servedChangeId(serving);
            if (versionId === null) return refusal('invalid_parameters');
            const rules = projectDeploymentVersionAudienceRules(serving.rules, versionId, audience);
            return write(DEPLOYMENT_VERSION_SET_AUDIENCE_ACTION_ID_V1, { environmentId, key, expectedRevision, rules });
        },
    };
}
