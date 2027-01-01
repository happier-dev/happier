import { z } from 'zod/mini';
import { extend, omit } from 'zod/mini';
import { PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1, PROJECT_SOURCE_LIST_ACTION_ID_V1, PROJECT_SOURCE_READ_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { PresentUserRequiredResponseSchema } from '@/app/api/utils/requirePresentUser';
import { homeDomainActionPathForMethod } from '../actions/homeDomainActionRoute';
import {
    ProjectSourcesListInputV1Schema, ProjectSourcesListOutputV1Schema,
    ProjectSourcesReadInputV1Schema, ProjectSourcesReadOutputV1Schema, PROJECT_SOURCES_READ_BATCH_PATH_V1,
    ProjectSourcesReadBatchInputV1Schema, ProjectSourcesReadBatchOutputV1Schema, type ProjectSourcesReadOutputV1,
    ProjectSourcesCreateInputV1Schema, ProjectSourcesCreateOutputV1Schema,
    ProjectSourcesUpdateInputV1Schema, ProjectSourcesUpdateOutputV1Schema,
    ProjectSourcesDeleteInputV1Schema, ProjectSourcesDeleteOutputV1Schema,
    PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1, ProjectSourcesFailureV1Schema,
} from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { buildProjectSourceSetupUrlV1 } from '@happier-dev/protocol/projects/sources/projectSourceSetupLinkV1';
import { inReadSnapshot, inTx } from '@/storage/inTx';
import { readTeamOperationAuthenticationFromRequest } from '@/app/teams/actorContext';
import { createProjectSourceInTx, readProjectSourceInTx, readProjectSourcesInTx, listProjectSourcesInTx, updateProjectSourceInTx,
    deleteProjectSourceInTx, resolveProjectSourceAccessInTx, sameProjectSourceRepositorySelection } from '@/app/projects/sources/projectSourceService';
import type { Fastify } from '../../types';
import { sendJsonWithHttpEntityTag } from '@/app/api/utils/httpEntityTag';
import { appendHttpVaryHeader } from '@/app/api/utils/httpEntityTagOnSend';
import { LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1, projectLegacyManagedSessionDefaultsV1 } from '@happier-dev/protocol/teams';
import {
    ProjectDeploymentDefaultsReadInputV1Schema, ProjectDeploymentDefaultsSetInputV1Schema,
    ProjectDeploymentDefaultsOutputV1Schema, ProjectDeploymentDefaultsFailureV1Schema,
    type ProjectDeploymentDefaultsOutputV1,
} from '@happier-dev/protocol';
import { readProjectDeploymentDefaultsInTx, setProjectDeploymentDefaultsInTx } from '@/app/projects/projectDeploymentDefaultsService';
import { AutomationValidationError } from '@/app/automations/automationValidation';
import { resolveDeploymentPreviewRetirementPoolSelections } from '@/app/deployments/deploymentPreviewRetirement';

const params = z.strictObject({ id: z.string().check(z.minLength(1)) });
function defaultsResultStatus(result: ProjectDeploymentDefaultsOutputV1): 200 | 400 | 403 | 404 | 409 {
    return result.ok ? 200 : result.error === 'project_defaults_unavailable' ? 404
        : result.error === 'project_defaults_access_denied' ? 403
        : result.error === 'project_defaults_conflict' || result.error === 'project_defaults_content_unavailable' ? 409 : 400;
}
function resultStatus(result: { ok: boolean; error?: 'source_invalid' | 'source_unavailable' | 'team_authentication_required' }): 200 | 400 | 403 | 404;
function resultStatus(result: { ok: boolean; error?: 'source_invalid' | 'source_unavailable' | 'source_access_denied' | 'source_conflict' | 'team_authentication_required' }): 200 | 400 | 403 | 404 | 409;
function resultStatus(result: { ok: boolean; error?: string }): 200 | 400 | 403 | 404 | 409 | 503;
function resultStatus(result: { ok: boolean; error?: string }): 200 | 400 | 403 | 404 | 409 | 503 {
    return result.ok ? 200
    : result.error === 'source_conflict'
        || PROJECT_SOURCE_MOVE_CONTINUITY_FAILURES_V1.some(code => code === result.error) ? 409
    : result.error === 'source_access_denied' || result.error === 'team_authentication_required' ? 403
    : result.error === 'source_unavailable' ? 404
    : result.error === 'artifact_unavailable' || result.error === 'source_backend_unavailable' ? 503 : 400;
}

export type ProjectSourceRouteDeps = Readonly<{
    /** The Home's application origin and portable carrier: the one producer every Home link renders from. */
    resolveSetupLinkTarget?: () => Promise<Readonly<{ applicationOrigin: string | null; homeTarget: string | null }>>;
}>;

function projectSourceDefaultsForHttp<Result extends ProjectSourcesReadOutputV1>(
    result: Result, includeLeveledSettings: boolean,
): Result {
    if (includeLeveledSettings || !result.ok || result.sessionDefaults?.defaults?.settings === undefined) return result;
    return { ...result, sessionDefaults: { ...result.sessionDefaults,
        defaults: projectLegacyManagedSessionDefaultsV1(result.sessionDefaults.defaults) } };
}

function sourceHasSetup(result: ProjectSourcesReadOutputV1): boolean {
    return result.ok && Boolean(result.source.attachments?.some(attachment => attachment.purpose === 'setup'));
}

/** A Source that carries a setup gets the link this Home renders for it; null when the Home has no link target. */
function renderSetupLink(target: Awaited<ReturnType<NonNullable<ProjectSourceRouteDeps['resolveSetupLinkTarget']>>> | undefined,
    sourceId: string): string | null {
    if (!target?.applicationOrigin || !target.homeTarget?.trim()) return null;
    try {
        return buildProjectSourceSetupUrlV1({ sourceId, homeTarget: target.homeTarget, applicationOrigin: target.applicationOrigin });
    } catch { return null; }
}

/** Metadata-only front doors share one admission, membership and CAS owner. */
export function projectSourceRoutes(app: Fastify, deps: ProjectSourceRouteDeps = {}): void {
    const defaultsResponse = { 200: ProjectDeploymentDefaultsOutputV1Schema, 304: z.undefined(),
        400: ProjectDeploymentDefaultsFailureV1Schema, 403: ProjectDeploymentDefaultsFailureV1Schema,
        404: ProjectDeploymentDefaultsFailureV1Schema, 409: ProjectDeploymentDefaultsFailureV1Schema };
    app.get(homeDomainActionPathForMethod(PROJECT_DEPLOYMENT_DEFAULTS_READ_ACTION_ID_V1, 'GET'), { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true, schema: {
        params, querystring: omit(ProjectDeploymentDefaultsReadInputV1Schema, { projectSourceId: true }), response: defaultsResponse,
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'project_defaults_invalid' });
        const result = await inReadSnapshot(tx => readProjectDeploymentDefaultsInTx(tx, request.userId,
            { serverId: request.query.serverId, projectSourceId: request.params.id }, readTeamOperationAuthenticationFromRequest(request),
            request.externalActionExecutionAuthorizationBinding));
        if (result.ok) return sendJsonWithHttpEntityTag(request, reply, result);
        return reply.code(defaultsResultStatus(result)).send(result);
    });
    app.put('/v1/projects/:id/deployment-defaults', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true, schema: {
        params, body: ProjectDeploymentDefaultsSetInputV1Schema, response: defaultsResponse,
    } }, async (request, reply) => {
        if (request.validationError || request.body.projectSourceId !== request.params.id) {
            return reply.code(400).send({ ok: false, error: 'project_defaults_invalid' });
        }
        const result = await inTx(tx => setProjectDeploymentDefaultsInTx(tx, request.userId, request.body,
            readTeamOperationAuthenticationFromRequest(request)), { isolationLevel: 'Serializable' });
        return reply.code(defaultsResultStatus(result)).send(result);
    });
    const readResponse = { 200: ProjectSourcesReadOutputV1Schema, 304: z.undefined(), 400: ProjectSourcesReadOutputV1Schema, 403: ProjectSourcesReadOutputV1Schema, 404: ProjectSourcesReadOutputV1Schema, 409: ProjectSourcesFailureV1Schema, 503: ProjectSourcesFailureV1Schema };
    app.get('/v1/projects/sources', { preHandler: app.authenticate,
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: PROJECT_SOURCE_LIST_ACTION_ID_V1 }, attachValidation: true, schema: {
        querystring: extend(omit(ProjectSourcesListInputV1Schema, { audience: true, limit: true }), { audience: z.optional(z.string()), limit: z.optional(z.coerce.number().check(z.int(), z.positive())) }),
        response: { 200: ProjectSourcesListOutputV1Schema, 304: z.undefined(), 400: ProjectSourcesListOutputV1Schema, 403: z.union([ProjectSourcesListOutputV1Schema, PresentUserRequiredResponseSchema]), 404: ProjectSourcesListOutputV1Schema, 409: ProjectSourcesFailureV1Schema, 503: ProjectSourcesFailureV1Schema },
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        let audience: unknown;
        try { audience = request.query.audience === undefined ? undefined : JSON.parse(request.query.audience); }
        catch { return reply.code(400).send({ ok: false, error: 'source_invalid' }); }
        const result = await inReadSnapshot(tx => listProjectSourcesInTx(tx, request.userId, { ...request.query, audience }, readTeamOperationAuthenticationFromRequest(request)));
        if (result.ok) return sendJsonWithHttpEntityTag(request, reply, result);
        return reply.code(resultStatus(result)).send(result);
    });
    app.get('/v1/projects/sources/:id', { preHandler: app.authenticate,
        config: { allowApiToken: true, allowAdmittedRemoteMcpAction: PROJECT_SOURCE_READ_ACTION_ID_V1 }, attachValidation: true, schema: {
        params, querystring: omit(ProjectSourcesReadInputV1Schema, { sourceId: true }),
        response: { ...readResponse, 403: z.union([ProjectSourcesReadOutputV1Schema, PresentUserRequiredResponseSchema]) },
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        appendHttpVaryHeader(reply, 'Accept');
        const admittedSource = request.externalActionDeploymentSourceRead;
        if (admittedSource && admittedSource.source.id !== request.params.id) {
            return reply.code(404).send({ ok: false, error: 'source_unavailable' });
        }
        const result = admittedSource ? { ok: true as const, ...admittedSource }
            : await inReadSnapshot(tx => readProjectSourceInTx(tx, request.userId, { serverId: request.query.serverId, sourceId: request.params.id }, readTeamOperationAuthenticationFromRequest(request)));
        if (!result.ok) return reply.code(resultStatus(result)).send(result);
        const projected = projectSourceDefaultsForHttp(result, request.headers.accept === LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1);
        const response = sourceHasSetup(result) ? { ...projected,
            setupLink: renderSetupLink(await deps.resolveSetupLinkTarget?.(), result.source.id) } : projected;
        return sendJsonWithHttpEntityTag(request, reply, response);
    });
    app.post(PROJECT_SOURCES_READ_BATCH_PATH_V1, { preHandler: app.authenticate, attachValidation: true, schema: {
        body: ProjectSourcesReadBatchInputV1Schema,
        response: { 200: ProjectSourcesReadBatchOutputV1Schema, 400: ProjectSourcesFailureV1Schema },
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        const results = await inReadSnapshot(tx => readProjectSourcesInTx(tx, request.userId, request.body.sourceIds,
            readTeamOperationAuthenticationFromRequest(request)));
        const target = results.some(({ result }) => sourceHasSetup(result)) ? await deps.resolveSetupLinkTarget?.() : undefined;
        appendHttpVaryHeader(reply, 'Accept');
        const includeLeveledSettings = request.headers.accept === LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1;
        return reply.send({ results: results.map(({ sourceId, result }) => {
            const projected = projectSourceDefaultsForHttp(result, includeLeveledSettings);
            return { sourceId, result: sourceHasSetup(result) ? { ...projected, setupLink: renderSetupLink(target, sourceId) } : projected };
        }) });
    });
    app.post('/v1/projects/sources', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true, schema: {
        body: ProjectSourcesCreateInputV1Schema, response: { ...readResponse, 200: ProjectSourcesCreateOutputV1Schema, 409: ProjectSourcesCreateOutputV1Schema },
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        const result = await inTx(tx => createProjectSourceInTx(tx, request.userId, request.body, readTeamOperationAuthenticationFromRequest(request)), { /* Project source replay and Team/audience/Artifact admission span independent rows. */ isolationLevel: "Serializable" });
        return reply.code(resultStatus(result)).send(result);
    });
    app.patch('/v1/projects/sources/:id', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true, schema: {
        params, body: ProjectSourcesUpdateInputV1Schema, response: { ...readResponse, 200: ProjectSourcesUpdateOutputV1Schema, 409: ProjectSourcesUpdateOutputV1Schema, 503: ProjectSourcesUpdateOutputV1Schema },
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        if (request.body.sourceId !== request.params.id) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        try {
            const authentication = readTeamOperationAuthenticationFromRequest(request);
            const { sourceId, expectedRevision, patch } = request.body;
            const { repository } = patch;
            const presetPoolSelectionsByAccount = repository !== undefined && app.machineDaemonPresence
                ? await resolveDeploymentPreviewRetirementPoolSelections({
                    projectSourceId: sourceId, expectedRevision, io: app.machineDaemonPresence,
                    shouldPrepare: async () => {
                        const source = await inReadSnapshot(tx => resolveProjectSourceAccessInTx(tx, request.userId, sourceId, authentication));
                        return source.ok && source.canManage
                            && !sameProjectSourceRepositorySelection(source.source.repository, repository);
                    },
                }) : undefined;
            const result = await inTx(tx => updateProjectSourceInTx(tx, request.userId, request.body,
                authentication, presetPoolSelectionsByAccount), { /* Source and preview-role admission span independent rows. */ isolationLevel: "Serializable" });
            appendHttpVaryHeader(reply, 'Accept');
            return reply.code(resultStatus(result)).send(
                projectSourceDefaultsForHttp(result, request.headers.accept === LEVELED_SESSION_SETTINGS_HTTP_PROJECTION_V1),
            );
        } catch (error) {
            // Catch only after inTx has rolled back Source, enablement and Runs.
            if (error instanceof AutomationValidationError) return reply.code(409).send({ ok: false, error: 'source_conflict' });
            throw error;
        }
    });
    app.delete('/v1/projects/sources/:id', { preHandler: app.authenticate, config: { allowApiToken: true }, attachValidation: true, schema: {
        params, body: ProjectSourcesDeleteInputV1Schema, response: {
            200: ProjectSourcesDeleteOutputV1Schema, 400: ProjectSourcesDeleteOutputV1Schema,
            403: ProjectSourcesDeleteOutputV1Schema, 404: ProjectSourcesDeleteOutputV1Schema, 409: ProjectSourcesDeleteOutputV1Schema,
            503: ProjectSourcesFailureV1Schema,
        },
    } }, async (request, reply) => {
        if (request.validationError) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        if (request.body.sourceId !== request.params.id) return reply.code(400).send({ ok: false, error: 'source_invalid' });
        const result = await inTx(tx => deleteProjectSourceInTx(tx, request.userId, request.body, readTeamOperationAuthenticationFromRequest(request)), { /* Project source replay and Team/audience/Artifact admission span independent rows. */ isolationLevel: "Serializable" });
        return reply.code(resultStatus(result)).send(result);
    });
}
