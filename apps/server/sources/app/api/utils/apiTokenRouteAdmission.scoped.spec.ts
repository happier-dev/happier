import { describe, expect, it } from "vitest";
import Fastify from "fastify";

import { isRestrictedAuthTokenDeniedForRoute, readRestrictedCredentialRouteField, resolveApiTokenSessionActionForRoute, isExternalActionSessionRoutePurposeAllowed } from "./apiTokenRouteAdmission";
import { VerifiedEphemeralSessionRunnerPrincipalSchema } from '@happier-dev/protocol/ephemeralRunner/principal';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import { registerSessionFollowRoutes } from '@/app/api/routes/session/registerSessionFollowRoutes';
import type { Fastify as HappierFastify } from '@/app/api/types';
import { SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1 } from '@happier-dev/protocol/actions/externalActionApi';

const principal = {
    accountId: "account-1", principalId: "token-1", credentialId: "token-1",
    authority: "account_automation" as const, expiresAt: null, parentTokenId: null, embedConfig: null,
    grant: {
        v: 1 as const, actions: { families: [], ids: ["session.message.send"] },
        targets: { sessions: ["session-1"], machines: [] }, approve: false,
        origins: [], models: null, permissionModes: null, create: null,
    },
};

describe("scoped API-token route admission", () => {
    it("allows an enrolled Restricted computer to redeem a Handoff carrier for its exact installation", () => {
        const machineId = 'machine';
        const installationId = 'installation';
        const request = {
            authTokenKind: 'restricted_machine', authMachineId: machineId, method: 'POST',
            authRestrictedMachine: { v: 1, homeId: 'home', machineId, installationId },
            routeOptions: { url: EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HTTP_PATH_TEMPLATE_V1 },
            params: { actionId: SESSION_HANDOFF_PREPARE_TARGET_ACTION_ID_V1 },
        } as const;
        const owned = { kind: 'owned_handoff_finite_carrier', targetMachineId: machineId, targetInstallationId: installationId };
        const signed = { kind: 'handoff_finite_carrier', authorization: { binding: { machineId, installationId } } };
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, body: owned })).toBe(false);
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, body: signed })).toBe(false);
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, body: { ...owned, targetInstallationId: 'other' } })).toBe(true);
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, authMachineId: null, body: owned })).toBe(true);
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, body: { v: 1, machineId } })).toBe(true);
    });

    it("confines a pending managed enrollment to bootstrap HTTP surfaces", () => {
        const authTerminalCredential = { pendingDeploymentAppEnrollment: false,
            pendingManagedEnrollment: { homeId: 'home', managedId: 'managed', requestId: 'request',
                machineId: 'machine', installationId: 'installation' } };
        const pending = { authTokenKind: 'terminal', authTerminalCredential };
        for (const url of ['/v1/features/authenticated', '/v1/account/encryption/currentness']) {
            expect(isRestrictedAuthTokenDeniedForRoute({ ...pending, method: 'GET', routeOptions: { url } })).toBe(false);
        }
        expect(isRestrictedAuthTokenDeniedForRoute({ ...pending, method: 'POST', routeOptions: { url: '/v1/machines' } })).toBe(false);
        for (const url of ['/v1/features', '/v1/account/profile', '/v1/machines', '/v1/sessions']) {
            expect(isRestrictedAuthTokenDeniedForRoute({ ...pending, method: 'GET', routeOptions: { url } })).toBe(true);
        }
        expect(isRestrictedAuthTokenDeniedForRoute({ ...pending, method: 'POST', routeOptions: { url: '/v1/auth/response' } })).toBe(true);
        expect(isRestrictedAuthTokenDeniedForRoute({ authTokenKind: 'terminal', method: 'GET', routeOptions: { url: '/v1/sessions' } })).toBe(false);
    });

    it("keeps Account Follow route registrations outside Runner admission", async () => {
        const app = Fastify() as HappierFastify;
        app.decorate("authenticate", async () => {});
        const runner = VerifiedEphemeralSessionRunnerPrincipalSchema.parse({
            kind: 'ephemeral_session_runner', authority: 'session_runtime', accountId: 'account-1',
            activationId: '00000000-0000-4000-8000-000000000001', sessionId: 'session-1', machineId: 'machine-1',
            installationId: 'installation-1', installationPublicKey: Buffer.alloc(32, 1).toString('base64url'), creatorTokenEpoch: 0,
        });
        const accountRouteDecisions: boolean[] = [];
        app.addHook('onRoute', ({ url, config }) => {
            if (!url.startsWith('/v2/account/')) return;
            accountRouteDecisions.push(isRestrictedAuthTokenDeniedForRoute({
                authTokenKind: runner.kind,
                userId: runner.accountId,
                sessionRuntimePrincipal: runner,
                routeOptions: { config },
            }));
        });
        try {
            registerSessionFollowRoutes(app);
            expect(accountRouteDecisions).not.toHaveLength(0);
            expect(accountRouteDecisions).not.toContain(false);
        } finally {
            await app.close();
        }
    });

    it('admits reset-start effects only on their exact Pending update and withdrawal purposes', () => {
        const set = { method: 'PATCH', routeOptions: { url: '/v2/sessions/:sessionId/pending/:localId/action', config: { apiTokenSessionAction: 'session.message.send' } },
            body: { requestedAction: { v: 1, kind: 'reset_start', reset: {
                source: { ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'connected-account' }, bindingKind: 'account' },
                recordId: 'paug_v1_abcdefgh', meterId: 'weekly', witness: { id: 'history', observedAtMs: 100 },
            } } } };
        expect(isExternalActionSessionRoutePurposeAllowed(set, 'session.pending.resetStart.set')).toBe(true);
        const initial = { method: 'POST', routeOptions: { url: '/v2/sessions/:sessionId/pending', config: { apiTokenSessionAction: 'session.message.send' } },
            body: { localId: 'new-held-work', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'hold' } } },
                requestedAction: set.body.requestedAction } };
        expect(isExternalActionSessionRoutePurposeAllowed(initial, 'session.pending.resetStart.set')).toBe(true);
        expect(isExternalActionSessionRoutePurposeAllowed({ ...initial, body: { ...initial.body, resumeWhenAvailable: true } }, 'session.pending.resetStart.set')).toBe(false);
        expect(isExternalActionSessionRoutePurposeAllowed({ ...initial, body: { ...initial.body, requestedAction: { v: 1, kind: 'enqueue' } } }, 'session.pending.resetStart.set')).toBe(false);
        expect(isExternalActionSessionRoutePurposeAllowed({ ...set, body: { requestedAction: { v: 1, kind: 'send_now' } } }, 'session.pending.resetStart.set')).toBe(false);
        expect(isExternalActionSessionRoutePurposeAllowed({ ...set, routeOptions: { ...set.routeOptions, url: '/v2/sessions/:sessionId/pending' } }, 'session.pending.resetStart.set')).toBe(false);
        expect(isExternalActionSessionRoutePurposeAllowed({ ...set, routeOptions: { ...set.routeOptions, url: '/v2/sessions/:sessionId/pending/:localId' } }, 'session.pending.resetStart.set')).toBe(false);
        const cancel = { method: 'POST', body: {}, routeOptions: { url: '/v2/sessions/:sessionId/pending/:localId/withdraw', config: { apiTokenSessionAction: 'session.pending.withdraw' } } };
        expect(isExternalActionSessionRoutePurposeAllowed(cancel, 'session.pending.resetStart.cancel')).toBe(true);
        expect(isExternalActionSessionRoutePurposeAllowed({ ...cancel, method: 'DELETE' }, 'session.pending.resetStart.cancel')).toBe(false);
        expect(isExternalActionSessionRoutePurposeAllowed(cancel, 'session.pending.resetStart.set')).toBe(false);
    });
    it('selects exact withdrawal authority without broadening the legacy deletion action', () => {
        const routeOptions = { config: { apiTokenSessionAction: 'session.message.send' as const,
            apiTokenSessionActionWhen: { field: 'withdraw' as const, equals: 'true' as const, actionId: 'session.pending.withdraw' as const } } };
        expect(resolveApiTokenSessionActionForRoute({ routeOptions, query: {} })).toBe('session.message.send');
        expect(resolveApiTokenSessionActionForRoute({ routeOptions, query: { withdraw: 'true' } })).toBe('session.pending.withdraw');
        expect(resolveApiTokenSessionActionForRoute({ routeOptions, query: { withdraw: ['true', 'false'] } })).toBeUndefined();
        expect(resolveApiTokenSessionActionForRoute({ routeOptions, query: { withdraw: 'yes' } })).toBeUndefined();
    });
    it("binds exactly one Session query selector and refuses combined or absent selectors", () => {
        const selector = ["query.sessionId", "query.sessionAccessSessionId"] as const;
        expect(readRestrictedCredentialRouteField({ query: { sessionId: "session-1" } }, selector)).toBe("session-1");
        expect(readRestrictedCredentialRouteField({ query: { sessionAccessSessionId: "session-2" } }, selector)).toBe("session-2");
        expect(readRestrictedCredentialRouteField({ query: { sessionId: "session-1", sessionAccessSessionId: "session-2" } }, selector)).toBeUndefined();
        expect(readRestrictedCredentialRouteField({ query: {} }, selector)).toBeUndefined();
    });
    it("refuses a restricted token on an ordinary API-token opt-in", () => {
        const request = { authTokenKind: "api_token", apiTokenPrincipal: principal,
            routeOptions: { config: { allowApiToken: true } } };
        expect(isRestrictedAuthTokenDeniedForRoute(request)).toBe(true);
    });

    it("admits explicit scoped surfaces and Session-action surfaces", () => {
        const scopedRequest = { authTokenKind: "api_token", apiTokenPrincipal: principal,
            routeOptions: { config: { allowApiToken: true, allowScopedApiToken: true } } };
        expect(isRestrictedAuthTokenDeniedForRoute(scopedRequest)).toBe(false);
        const sessionRequest = { authTokenKind: "api_token", apiTokenPrincipal: principal,
            params: { sessionId: "session-1" }, routeOptions: { config: {
                apiTokenSessionAction: "session.message.send",
                restrictedCredentialBinding: { scope: "session" as const, session: "params.sessionId" as const },
            } } };
        expect(isRestrictedAuthTokenDeniedForRoute(sessionRequest)).toBe(false);
    });

    it("retains the existing unrestricted bearer opt-in", () => {
        const unrestricted = { ...principal, grant: { ...principal.grant, actions: null, targets: null } };
        const request = { authTokenKind: "api_token", apiTokenPrincipal: unrestricted,
            routeOptions: { config: { allowApiToken: true } } };
        expect(isRestrictedAuthTokenDeniedForRoute(request)).toBe(false);
    });

    it('keeps every declared Session operand inside a Runner principal', () => {
        const runner = VerifiedEphemeralSessionRunnerPrincipalSchema.parse({
            kind: 'ephemeral_session_runner', authority: 'session_runtime', accountId: 'account-1',
            activationId: '00000000-0000-4000-8000-000000000001', sessionId: 'session-1', machineId: 'machine-1',
            installationId: 'installation-1', installationPublicKey: Buffer.alloc(32, 1).toString('base64url'), creatorTokenEpoch: 0,
        });
        const request = { authTokenKind: 'ephemeral_session_runner', userId: runner.accountId, sessionRuntimePrincipal: runner,
            params: { destinationSessionId: runner.sessionId, sourceSessionId: 'session-2' },
            routeOptions: { config: { restrictedCredentialBinding: { scope: 'session', session: 'params.destinationSessionId',
                additionalSessions: ['params.sourceSessionId'] } } } } as const;
        expect(isRestrictedAuthTokenDeniedForRoute(request)).toBe(true);
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, params: {
            destinationSessionId: runner.sessionId, sourceSessionId: runner.sessionId,
        } })).toBe(false);
        for (const [operand, field] of [
            ['managerSessionId', 'body.managerSessionId'], ['expectedManagerSessionId', 'body.expectedManagerSessionId'],
        ] as const) {
            const nullableRequest = { ...request, body: { [operand]: null }, routeOptions: { config: {
                restrictedCredentialBinding: { scope: 'session', session: 'params.destinationSessionId',
                    additionalSessions: [{ field, nullable: true }] },
            } } } as const;
            expect(isRestrictedAuthTokenDeniedForRoute(nullableRequest)).toBe(false);
            expect(isRestrictedAuthTokenDeniedForRoute({ ...nullableRequest, body: { [operand]: runner.sessionId } })).toBe(false);
            expect(isRestrictedAuthTokenDeniedForRoute({ ...nullableRequest, body: { [operand]: 'session-2' } })).toBe(true);
            expect(isRestrictedAuthTokenDeniedForRoute({ ...nullableRequest, body: {} })).toBe(true);
        }
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, params: { destinationSessionId: runner.sessionId } })).toBe(true);
        expect(isRestrictedAuthTokenDeniedForRoute({ ...request, params: {
            destinationSessionId: runner.sessionId, sourceSessionId: runner.sessionId,
        }, routeOptions: { config: { restrictedCredentialBinding: {
            ...request.routeOptions.config.restrictedCredentialBinding, allowSessionRuntime: false,
        } } } })).toBe(true);
    });

    it('retains the captured PAT ceiling until signed Session resource admission is proved', () => {
        const request = { authAuthority: 'account_automation' as const, apiTokenPrincipal: principal,
            externalActionExecutionAuthorized: true, externalActionInputConstraints: {
                models: principal.grant.models, permissionModes: principal.grant.permissionModes,
            } };
        expect(readSessionAccessAuthenticationFromRequest(request).apiTokenGrant).toEqual(principal.grant);
        const admitted = { ...request, externalActionSessionAccessAdmitted: true };
        expect(readSessionAccessAuthenticationFromRequest(admitted).apiTokenGrant).toBeUndefined();
        expect(readSessionAccessAuthenticationFromRequest(admitted).callerInputConstraints).toEqual(request.externalActionInputConstraints);
    });
});
