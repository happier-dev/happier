import { subscribe } from 'node:diagnostics_channel';
import { appendFileSync } from 'node:fs';
import { projectRequestOriginForLog, REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';

const { path, homeRoute, privateRowsReadRoute, projectRowsListRoute } = JSON.parse(
  process.env.HAPPIER_E2E_SESSION_DEFAULTS_REQUEST_CENSUS,
);

subscribe('fastify.initialization', ({ fastify }) => {
  fastify.addHook('onResponse', async (request, reply) => {
    const route = request.routeOptions.url;
    const kind = route === homeRoute && request.body?.projection === 'session_defaults' ? 'home'
      : route === privateRowsReadRoute && request.body?.key?.kind === 'project-session-defaults' ? 'privateRows'
        : projectRowsListRoute && (route === projectRowsListRoute || route === privateRowsReadRoute) ? 'projectRows' : undefined;
    if (!kind || request.method !== 'POST') return;
    appendFileSync(path, `${JSON.stringify({ kind, statusCode: reply.statusCode, accountId: request.userId,
      signInId: request.authSignInId, tokenKind: request.authTokenKind,
      authAuthority: request.authAuthority, signed: request.externalActionExecutionAuthorized === true,
      origin: projectRequestOriginForLog(request.headers[REQUEST_ORIGIN_HEADER]),
      actionId: request.externalActionRootActionId, actionRequestId: request.externalActionExecutionRequestId,
    })}\n`);
  });
});
