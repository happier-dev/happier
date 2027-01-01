import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { useMemo } from 'react';
import { projectDeploymentReceiptUrlFactsV1, selectDeploymentRuntimeTargetLinkV1 } from '@happier-dev/deployments';
import { PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { deploymentArtifactReadFailureV1 } from '@happier-dev/protocol/deployments/deploymentArtifactContentReferenceV1';
import {
    DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
} from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { readDeploymentDomainServingUrlV1 } from '@happier-dev/protocol/deployments/deploymentDomainContentV1';
import { DeploymentPageEditRevisionV1AnswerSchema } from '@happier-dev/protocol/deployments/deploymentPageEditsV1';
import { deploymentPageFileContentType, deploymentPageFileName } from '@happier-dev/protocol/deployments/deploymentPageFilesV1';
import {
    DeploymentVersionListResultV1Schema, DeploymentVersionWriteResultV1Schema,
    type DeploymentVersionReadableItemV1,
} from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { ProjectSourcesReadOutputV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';

import {
    createDeploymentReadTransport, openDeploymentVersionContent, prepareDeploymentVersionContent,
} from '@/components/projects/deployments/deploymentReadTransport';
import type { PageEditorPublishedVersion } from '@/sync/domains/browser/pageEdits/types';
import { preparePageEditorPages, preparePageEditorServing } from '@/sync/domains/browser/pageEdits/publication';
import { createPageEditorRecordTransport, type AdmittedPageEditorVersionActions, type PreparePageEditorPublication } from '@/sync/domains/browser/pageEdits/recordTransport';
import { getServerProfileById } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

import type { PageEditorHostInput } from './usePageEditorHost';

const execute = createFrontDoorActionExecute();
const failed = (errorCode: string) => ({ ok: false as const, error: errorCode, errorCode });
const ok = <T>(result: T) => ({ ok: true as const, result });

function createSource(lifetime: ServerAccountScopeLifetime, projectSourceId: string, environmentId: string) {
    const { serverId, accountId } = lifetime.scope;
    const context = { surface: 'ui' as const, serverId, expectedAccountId: accountId };
    const stale = failed('action_account_scope_changed');
    const transport = createDeploymentReadTransport(lifetime);
    const scope = { ...lifetime.scope, projectSourceId };
    async function list(signal?: AbortSignal) {
        if (!lifetime.isCurrent()) return stale;
        const response = await execute(DEPLOYMENT_VERSION_LIST_ACTION_ID_V1, { serverId, projectSourceId }, { ...context, signal });
        if (!lifetime.isCurrent() || signal?.aborted) return stale;
        if (!response.ok) return response;
        const parsed = DeploymentVersionListResultV1Schema.safeParse(response.result);
        if (!parsed.success) return failed('invalid_action_output');
        const items = parsed.data.items.filter(row => row.environmentId === environmentId);
        return ok(items);
    }
    async function write(id: typeof DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1 | typeof DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1,
        input: Parameters<AdmittedPageEditorVersionActions['save']>[0]) {
        if (!lifetime.isCurrent() || input.environmentId !== environmentId) return stale;
        const response = await execute(id, { ...input, serverId }, context);
        if (!response.ok) return response;
        const approval = ActionApprovalRequestCreatedResultAnswerSchema.safeParse(response.result);
        if (approval.success) return ok(approval.data);
        const receipt = DeploymentVersionWriteResultV1Schema.safeParse(response.result);
        return receipt.success && receipt.data.environmentId === environmentId && receipt.data.key === input.key
            ? ok(receipt.data) : failed('invalid_action_output');
    }
    const actions: AdmittedPageEditorVersionActions = {
        read: async ({ key }, signal) => {
            const result = await list(signal);
            if (!result.ok) return result;
            const row = result.result.find((item): item is DeploymentVersionReadableItemV1 => item.mayChange && item.key === key);
            if (!row && result.result.some(item => !item.mayChange)) return failed('deployment_access_denied');
            return ok(row ?? null);
        },
        readComparisonAddress: async () => {
            const controller = new AbortController();
            const retirement = lifetime.onRetire(() => controller.abort());
            try {
                const result = await transport.readEnvironmentNames(scope, { environmentId }, { signal: controller.signal });
                if (!result.ok) return { ...failed(result.failure.code), ...result.failure };
                const row = result.value.items.find(item => item.id === environmentId);
                return row ? ok({ environmentName: row.name, production: row.protection === 'production' })
                    : failed('deployment_content_unavailable');
            } finally { retirement.dispose(); }
        },
        prepareDraft: async (_environmentId, draft) => {
            if (!lifetime.isCurrent()) return stale;
            const response = await execute(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId: projectSourceId }, context);
            if (!response.ok) return response;
            const result = ProjectSourcesReadOutputV1Schema.safeParse(response.result);
            if (!result.success) return failed('invalid_action_output');
            if (!result.data.ok) return { ...failed(result.data.error), details: result.data, effectAttempted: result.data.effectAttempted };
            try {
                return ok(await prepareDeploymentVersionContent(lifetime, result.data.source, environmentId, draft));
            } catch (error) {
                return readActionFailureEnvelope(error) ?? failed('deployment_content_unavailable');
            }
        },
        openDraft: async (_environmentId, ref, signal) => {
            try {
                const controller = new AbortController();
                const retirement = lifetime.onRetire(() => controller.abort());
                try {
                    return await openDeploymentVersionContent(lifetime, ref, signal
                        ? AbortSignal.any([signal, controller.signal]) : controller.signal);
                } finally {
                    retirement.dispose();
                }
            } catch (error) {
                const failure = readActionFailureEnvelope(error);
                return failure ?? deploymentArtifactReadFailureV1('content');
            }
        },
        save: input => write(DEPLOYMENT_VERSION_SAVE_ACTION_ID_V1, input),
        turnOff: input => write(DEPLOYMENT_VERSION_TURN_OFF_ACTION_ID_V1, input),
    };
    const preparePublication: PreparePageEditorPublication = async (input, current) => {
        const { draft, versionId, compareWithToday } = input;
        if (!lifetime.isCurrent()) return stale;
        const profile = getServerProfileById(serverId);
        const homeUrl = profile?.publicServerUrl ?? profile?.canonicalServerUrl ?? profile?.serverUrl;
        if (!homeUrl || !transport.listDomains) return failed('deployment_content_unavailable');
        const pages = preparePageEditorPages({ homeUrl, environmentId, draft, versionId, compareWithToday });
        if (!pages) return failed('invalid_parameters');

        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        try {
            let cursor: string | undefined;
            let incomplete = false;
            const unchecked = () => incomplete ? failed('deployment_content_unavailable')
                : { ok: false as const, reason: 'addressNotChecked' as const };
            const origin = pages[0]!.origin;
            do {
                const domains = await transport.listDomains(scope, environmentId, { cursor }, { signal: controller.signal });
                if (!domains.ok) return { ...failed(domains.failure.code), ...domains.failure };
                incomplete ||= domains.value.coverage === 'partial';
                const domain = domains.value.items.find(({ domain, content }) => {
                    if (domain.state !== 'active' || domain.deletedAtMs != null) return false;
                    const address = readDeploymentDomainServingUrlV1(content);
                    return address !== null && new URL(address).origin === origin;
                });
                if (domain) {
                    return ok(preparePageEditorServing({ ...input, pages, current, domainId: domain.domain.id }));
                }
                cursor = domains.value.nextCursor ?? undefined;
            } while (cursor !== undefined);
            if (!origin.startsWith('https://')) return unchecked();
            const options = { signal: controller.signal };
            const detail = await transport.readEnvironment(scope, environmentId, options);
            if (!detail.ok) return detail.failure.code === 'not_found' ? unchecked() : { ...failed(detail.failure.code), ...detail.failure };
            const target = selectDeploymentRuntimeTargetLinkV1(detail.value);
            if (detail.value.environment.purpose !== 'standard' || target?.source.kind !== 'plugin'
                || target.targetKind === 'ownServer' || !target.activeDeploymentId) return unchecked();
            const receipt = await transport.readReceipt(scope, environmentId, target.activeDeploymentId, options);
            if (!receipt.ok) return receipt.failure.code === 'not_found' ? unchecked() : { ...failed(receipt.failure.code), ...receipt.failure };
            const { deployment, content } = receipt.value;
            return deployment.state === 'succeeded' && content
                && projectDeploymentReceiptUrlFactsV1(content).builtInUrls?.some(url => new URL(url).origin === origin)
                ? ok(preparePageEditorServing({ ...input, pages, current, deploymentId: deployment.id })) : unchecked();
        } finally {
            retirement.dispose();
        }
    };
    const recordForKey = (key: string) => createPageEditorRecordTransport({ environmentId, key }, actions, preparePublication);
    const record: NonNullable<PageEditorHostInput['record']> = (requestedLifetime, request) => {
        if (requestedLifetime !== lifetime || !lifetime.isCurrent()
            || request.projectSourceId !== projectSourceId || request.environmentId !== environmentId) return undefined;
        return { key: request.key, pageAddress: request.address,
            owner: recordForKey(request.key) };
    };
    const readCountPage = async (address: string, signal: AbortSignal) => {
        const result = await list(signal);
        if (!result.ok) return undefined;
        const profile = getServerProfileById(serverId);
        if (!profile) return undefined;
        const homes = [profile.publicServerUrl, profile.canonicalServerUrl, profile.serverUrl].filter(Boolean);
        const page = new URL(address);
        const files = new Map<string, PageEditorPublishedVersion['page']['assetScope']>();
        const running: { id: string; address: string }[][] = [];
        for (const row of result.result) {
            if (!row.mayChange) continue;
            const { serving } = row;
            if (!serving?.allowedOrigins.includes(page.origin)) continue;
            const servedIds = new Set(serving.rules.filter(rule => !rule.off).map(rule => rule.versionId));
            const testedIds = new Set(serving.test?.state === 'running' ? serving.test.shares.map(share => share.versionId) : []);
            const candidates: (typeof running)[number] = [];
            for (const { id, value } of serving.versions) {
                if (value.kind !== 'page' || (!servedIds.has(id) && !testedIds.has(id))) continue;
                const homeUrl = homes.find(homeUrl => {
                    const name = homeUrl && deploymentPageFileName(value.address, { homeUrl, environmentId });
                    return !!name && deploymentPageFileContentType(name) === 'application/json';
                });
                if (!homeUrl) continue;
                files.set(value.address, { homeUrl, environmentId });
                if (id !== serving.originalVersionId && id !== 'today' && testedIds.has(id)) candidates.push({ id, address: value.address });
            }
            if (candidates.length) running.push(candidates);
        }
        const revisions = new Map(await Promise.all([...files].map(async ([url, assetScope]) => {
            const response = await fetch(url, { signal, credentials: 'omit', redirect: 'error' });
            if (!response.ok) throw new Error('deployment_content_unavailable');
            const revision = DeploymentPageEditRevisionV1AnswerSchema.parse(await response.json());
            return [url, { assetScope, revision }] as const;
        })));
        if (signal.aborted || !lifetime.isCurrent()) return undefined;
        const covering = new Map([...revisions].filter(([, { revision }]) => revision.paths.includes(page.pathname)));
        let versions: PageEditorPublishedVersion[] = [];
        for (const candidates of running) {
            versions = candidates.flatMap(({ id, address }) => {
                const file = covering.get(address);
                if (!file) return [];
                const { events, ...revision } = file.revision;
                return [{ id, page: { address, assetScope: file.assetScope, revision } }];
            });
            if (versions.length) break;
        }
        const rules = [...covering.values()].flatMap(({ revision }) => revision.events);
        return { environmentId, address, rules, versions };
    };
    return { record, recordForKey, readCountPage };
}

export function usePageEditorRecordSource(lifetime: ServerAccountScopeLifetime | null,
    projectSourceId: string | null | undefined, environmentId: string | null | undefined) {
    return useMemo(() => lifetime && projectSourceId && environmentId
        ? createSource(lifetime, projectSourceId, environmentId) : undefined, [lifetime, projectSourceId, environmentId]);
}
