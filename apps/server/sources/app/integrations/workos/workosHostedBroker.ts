import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod/mini';

import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import type { HttpService } from '@happier-dev/cli-common/plugins/http';
import { BrokerPressV1Schema, BrokerScopedOwnerV1Schema, BrokerSealedSecretV1Schema, readBrokerOwnerV1, sameBrokerOwnerV1, type BrokerScopedOwnerV1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerPermissionRefV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';

import { defineBrokerHostedOperation, defineBrokerHostedStandingRead, type HostedBrokerContribution } from '@/app/deployments/privateBroker/privateBrokerJobs';
import type { HostedBrokerCredentialLifecycle } from '@/app/deployments/privateBroker/privateBrokerEntryRenewal';
import type { HostedBrokerSignIn } from '@/app/deployments/privateBroker/privateBrokerOAuth';
import { createWorkosOAuthAdapter } from '@/app/auth/providers/workos/workosOAuthAdapter';
import { createWorkosAdministrationAdapter } from './workosAdministrationAdapter';
import {
    createWorkosPortalOperandContext, WORKOS_PORTAL_ANSWER, WORKOS_BROKER_ACTIONS, WORKOS_BROKER_PLUGIN_ID,
    WORKOS_BROKER_SERVICE_ID as serviceId, WORKOS_BROKER_KEY_MODE as keyMode, WORKOS_BROKER_TEAM_MODE as teamMode,
    WORKOS_BROKER_SIGN_IN_MODE as signInMode, TeamIdentityWorkosConnectionCandidateV1Schema,
    WorkosBrokerPlatformBindingV1Schema, WorkosBrokerPlatformConnectInputV1Schema, WorkosBrokerSignInBindingV1Schema, WorkosBrokerSignInLinkV1Schema,
} from '@happier-dev/protocol/teams';
import { organizationOwnsWorkosDirectory, readWorkosDirectoryPage, WorkosDirectoryBrokerBindingSchema, WorkosDirectoryPageRequestSchema } from './workosDirectoryAdapter';
import { resolveWorkosPlatformConfig, resolveWorkosPlatformRequestPolicy, type WorkosPlatformConfigResolution } from './workosPlatform';

const operatorModes = { [serviceId]: [keyMode] };
const administrationModes = { [serviceId]: [keyMode, teamMode] };
const linkRequired = () => new PluginError({ code: 'workos_organization_link_required' });
const platformUnavailable = () => new PluginError({ code: 'workos_platform_unavailable' });

const portalOperand = z.strictObject({
    answerKey: z.string(),
    returnUrl: z.url({ protocol: /^https$/ }),
});
const organizationId = z.string().check(z.minLength(1));
const directoryId = z.string().check(z.minLength(1));
const connectionId = z.string().check(z.minLength(1));
const organizationName = z.string().check(z.trim(), z.minLength(1), z.maxLength(256));
const portalInput = { intent: z.enum(['sso', 'dsync']), operand: BrokerSealedSecretV1Schema };
const linkReference = { setupOperationId: z.uuid(), organizationId };
const linkedOrganization = {
    entryDigest: BrokerPressV1Schema.shape.inputDigest,
    organizationId,
};
const homeLink = z.strictObject({
    ...linkedOrganization,
    kind: z.literal('workos-home-organization'),
    portal: z.string(),
});
const teamLink = z.strictObject({
    ...linkedOrganization, kind: z.literal('workos-team-organization'),
    operatorEntryDigest: BrokerPressV1Schema.shape.inputDigest,
    portal: z.optional(z.string()),
    permission: z.optional(BrokerPermissionRefV1Schema),
});
const directoryLink = z.strictObject({ ...linkedOrganization, kind: z.literal('workos-directory'), directoryId });
const directoryRequest = z.strictObject({ link: WorkosDirectoryBrokerBindingSchema.shape.link, page: WorkosDirectoryPageRequestSchema });
const teamSettings = z.strictObject({
    operator: z.extend(BrokerPermissionRefV1Schema, { entryDigest: BrokerPressV1Schema.shape.inputDigest }),
});
const entrySettings = z.strictObject({ clientId: z.string().check(z.minLength(1)) });
const operatorReference = teamSettings.shape.operator;
const signInSettings = z.strictObject({
    operator: operatorReference,
    signIn: z.record(z.string(), z.unknown()),
});
const selectedConnection = z.strictObject({
    kind: z.literal('workos-sso-connection'),
    ...linkedOrganization, connectionId, candidate: TeamIdentityWorkosConnectionCandidateV1Schema,
    signIn: z.optional(WorkosBrokerSignInLinkV1Schema),
});

type WorkosHttp = Pick<HttpService, 'request'>;

function createWorkosFetch(http: WorkosHttp): typeof fetch {
    return async (input, init) => {
        const request = new Request(input, init);
        const { method, url, headers, signal } = request;
        if (method !== 'GET' && method !== 'POST' && method !== 'DELETE') throw platformUnavailable();
        const response = await http.request({
            method, url, headers: Object.fromEntries(headers),
            ...(request.body ? { body: new Uint8Array(await request.arrayBuffer()) } : {}),
            redirect: 'error',
        }, { signal });
        return new Response(response.status === 204 ? null : Buffer.from(response.body), {
            status: response.status, headers: response.headers,
        });
    };
}

function platformFor(apiKey: string, settings: unknown, http: WorkosHttp, signal: AbortSignal): Extract<WorkosPlatformConfigResolution, { available: true }> {
    const parsed = entrySettings.safeParse(settings);
    if (!parsed.success) throw platformUnavailable();
    const config = resolveWorkosPlatformConfig({ WORKOS_API_KEY: apiKey, WORKOS_CLIENT_ID: parsed.data.clientId },
        { fetchFn: createWorkosFetch(http) }, resolveWorkosPlatformRequestPolicy({ signal }));
    if (!config.available) throw platformUnavailable();
    return config;
}

function clientFor(apiKey: string, settings: unknown, http: WorkosHttp, signal: AbortSignal) {
    return platformFor(apiKey, settings, http, signal).client;
}

function createPressReceipt(apiKey: string, signedDigest: string): string {
    return createHmac('sha256', apiKey).update(createCanonicalJsonSigningInput({
        domain: 'happier:workos:organization-create:v1', signedDigest,
    })).digest('base64url');
}

type Invocation = Parameters<NonNullable<ReturnType<HostedBrokerContribution['operations'][number]['prepare']>>>[0];
type WorkosCredential = Invocation['credentials'][number];

function onlyCredential(credentials: Invocation['credentials'], owner: BrokerScopedOwnerV1): WorkosCredential {
    const [credential] = credentials;
    if (credentials.length !== 1 || !credential || !sameBrokerOwnerV1(readBrokerOwnerV1(credential.scope), owner)) {
        throw linkRequired();
    }
    return credential;
}

async function useOperator(credential: WorkosCredential, open: Invocation['openScopedCredential']) {
    if (credential.scope.authenticationModeId !== teamMode) throw linkRequired();
    const settings = teamSettings.safeParse(credential.scope.settings);
    if (!settings.success) throw linkRequired();
    const operator = await open({ ...settings.data.operator, owner: { kind: 'home' } });
    if (operator.scope.authenticationModeId !== keyMode) throw linkRequired();
    return operator;
}

async function readLinkedOrganization(
    credential: WorkosCredential, input: z.output<typeof linkReferenceSchema>,
    readRetainedResult: Invocation['readRetainedResult'],
): Promise<string> {
    const owner = readBrokerOwnerV1(credential.scope);
    if (owner.kind === 'account') throw linkRequired();
    const link = (owner.kind === 'home' ? homeLink : teamLink).safeParse(await readRetainedResult(input.setupOperationId));
    if (!link.success || link.data.entryDigest !== credential.entryDigest
        || link.data.organizationId !== input.organizationId) throw linkRequired();
    return link.data.organizationId;
}

const linkReferenceSchema = z.strictObject(linkReference);
const administrationInput = { owner: BrokerScopedOwnerV1Schema, ...linkReference };

async function openLinkedAdministration(invocation: Invocation, input: z.output<typeof linkReferenceSchema> & { owner: BrokerScopedOwnerV1 }) {
    const credential = onlyCredential(invocation.credentials, input.owner);
    const organizationId = await readLinkedOrganization(credential, input, invocation.readRetainedResult);
    const operator = input.owner.kind === 'home' ? credential : await useOperator(credential, invocation.openScopedCredential);
    const administration = createWorkosAdministrationAdapter(clientFor(operator.grant, operator.scope.settings, invocation.http, invocation.signal));
    return { administration, organizationId, entryDigest: credential.entryDigest, operatorEntryDigest: operator.entryDigest };
}

async function readVerifiedHomeDomains(
    invocation: Pick<Invocation, 'credentials' | 'readRetainedResult' | 'http' | 'signal'>,
    input: z.output<typeof linkReferenceSchema>,
) {
    const credential = onlyCredential(invocation.credentials, { kind: 'home' });
    const organizationId = await readLinkedOrganization(credential, input, invocation.readRetainedResult);
    const administration = createWorkosAdministrationAdapter(clientFor(credential.grant,
        credential.scope.settings, invocation.http, invocation.signal));
    return { domains: await administration.getVerifiedOrganizationDomains(organizationId) };
}

async function withPortalAnswer(
    invocation: Pick<Invocation, 'operationId' | 'openSealedInput'>,
    input: z.output<typeof BrokerSealedSecretV1Schema>,
    create: (returnUrl: string, seal: (url: string) => string) => Promise<unknown>,
) {
    const { operationId, openSealedInput } = invocation;
    const operand = await openSealedInput(input, createWorkosPortalOperandContext(operationId, input.keyId), portalOperand);
    const answerKey = operand && decodeCanonicalBase64UrlFixedLength(operand.answerKey, 32);
    if (!operand || !answerKey) throw platformUnavailable();
    try {
        return await create(operand.returnUrl, url => sealBrokerAnswerV1(
            answerKey, operationId, WORKOS_PORTAL_ANSWER, { url }, randomBytes,
        ));
    } finally {
        answerKey.fill(0);
    }
}

async function workosSignInAdapter(input: Parameters<HostedBrokerSignIn['begin']>[0] | Parameters<HostedBrokerSignIn['complete']>[0]) {
    const binding = WorkosBrokerSignInBindingV1Schema.safeParse(input.binding);
    const settings = signInSettings.safeParse(input.configurationValues);
    if (!binding.success || !settings.success || settings.data.operator.entryDigest !== binding.data.operatorEntryDigest) throw linkRequired();
    const selection = selectedConnection.safeParse(await input.readRetainedResult(binding.data.bindOperationId));
    if (!selection.success || selection.data.signIn?.entryDigest !== input.entryDigest
        || !sameStrictJsonValue(selection.data.signIn.binding, binding.data)) throw linkRequired();
    if (!input.homeEntryDigest) throw platformUnavailable();
    const operator = await input.openHomeCredential({ ...settings.data.operator, entryDigest: input.homeEntryDigest });
    if (operator?.authenticationModeId !== keyMode || !operator.credentialValues.apiKey) throw platformUnavailable();
    return createWorkosOAuthAdapter({
        providerInstanceId: serviceId,
        enabled: true,
        redirectUrl: input.callbackUrl,
        externalReference: { v: 1, kind: 'workos_sso', organizationId: binding.data.organizationId, connectionId: binding.data.connectionId },
        platform: platformFor(operator.credentialValues.apiKey, operator.settings, input.http, input.signal),
    });
}

const workosSignIn: HostedBrokerSignIn = {
    actionId: WORKOS_BROKER_ACTIONS.signIn,
    authenticationModeIds: { [serviceId]: [signInMode] },
    async begin(input) {
        const adapter = await workosSignInAdapter(input);
        return {
            authorizationUrl: await adapter.resolveAuthorizeUrl({
                state: input.state, codeChallenge: input.pkce.challenge, codeChallengeMethod: input.pkce.method,
            }),
            attemptCredentials: {},
        };
    },
    async complete(input) {
        const adapter = await workosSignInAdapter(input);
        try {
            const { profile } = await adapter.exchangeCodeForProfile({ code: input.code, pkceCodeVerifier: input.pkceVerifier });
            return {
                membership: 'allowed',
                identity: {
                    issuer: 'https://api.workos.com', subject: profile.id, login: profile.email, email: profile.email,
                    ...(profile.name ? { displayName: profile.name } : {}),
                    organizationId: profile.organizationId, connectionId: profile.connectionId, idpId: profile.idpId,
                },
            };
        } catch (error) {
            if (error instanceof Error && (error.message === 'workos_organization_mismatch'
                || error.message === 'workos_connection_mismatch' || error.message === 'invalid_profile')) {
                throw new PluginError({ code: error.message });
            }
            throw error;
        }
    },
};

export function createWorkosHostedBrokerContribution(): HostedBrokerContribution {
    const validateReplacement: NonNullable<HostedBrokerCredentialLifecycle['validateReplacement']> =
        async ({ credentialValues, settings, http, signal }) => {
            const { apiKey } = credentialValues;
            if (!apiKey) throw platformUnavailable();
            const client = clientFor(apiKey, settings, http, signal);
            try {
                await client.organizations.listOrganizations({ limit: 1 });
            } catch {
                throw platformUnavailable();
            }
        };
    return {
        pluginId: WORKOS_BROKER_PLUGIN_ID,
        signIn: [workosSignIn],
        readCredentialLifecycle(service, mode) {
            if (service !== serviceId || (mode !== keyMode && mode !== teamMode)) return;
            return {
                async materialize({ credentialValues }) {
                    if (mode === teamMode) return '';
                    if (!credentialValues.apiKey) throw platformUnavailable();
                    return credentialValues.apiKey;
                },
                ...(mode === keyMode ? { validateReplacement } : {}),
                async refresh() { throw platformUnavailable(); },
            };
        },
        operations: [
            defineBrokerHostedOperation({
                id: 'connect-platform', actionId: WORKOS_BROKER_ACTIONS.connectPlatform,
                allowsScopedOwner: true, effect: 'read', authenticationModeIds: operatorModes,
                inputSchema: WorkosBrokerPlatformConnectInputV1Schema,
                async run({ credentials, input, openScopedCredential }) {
                    const { owner, permissionId, permissionDigest } = input;
                    const entry = onlyCredential(credentials, owner);
                    await openScopedCredential({ owner, entryDigest: entry.entryDigest, permissionId, permissionDigest });
                    const { clientId } = entrySettings.parse(entry.scope.settings);
                    return WorkosBrokerPlatformBindingV1Schema.parse({
                        homeId: entry.scope.homeId, brokerId: entry.scope.brokerId, entryDigest: entry.entryDigest,
                        permissionId, permissionDigest, clientId,
                    });
                },
            }),
            defineBrokerHostedOperation({
                id: 'setup-home-organization', actionId: WORKOS_BROKER_ACTIONS.setupHome,
                allowsScopedOwner: true, effect: 'write', resumeUnsettled: true, authenticationModeIds: operatorModes,
                inputSchema: z.strictObject({ owner: z.strictObject({ kind: z.literal('home') }), name: organizationName, ...portalInput }),
                async run({ credentials, input, http, signal, operationId, signedDigest, openSealedInput }) {
                    const credential = onlyCredential(credentials, input.owner);
                    return withPortalAnswer({ operationId, openSealedInput }, input.operand, async (returnUrl, seal) => {
                        const administration = createWorkosAdministrationAdapter(clientFor(credential.grant, credential.scope.settings, http, signal));
                        const created = await administration.createOrganizationForSignedPress({
                            homeServerIdentityId: credential.scope.homeId, teamId: null, teamName: input.name,
                        }, createPressReceipt(credential.grant, signedDigest));
                        if (!created.ok) throw new PluginError({ code: created.code });
                        const url = await administration.createAdminPortalLink({
                            organizationId: created.organization.id, intent: input.intent, returnUrl,
                        });
                        return {
                            kind: 'workos-home-organization', entryDigest: credential.entryDigest,
                            organizationId: created.organization.id, portal: seal(url),
                        };
                    });
                },
            }),
            defineBrokerHostedOperation({
                id: 'create-team-organization', actionId: WORKOS_BROKER_ACTIONS.createTeamOrganization,
                allowsScopedOwner: true, effect: 'write', resumeUnsettled: true, authenticationModeIds: administrationModes,
                inputSchema: z.strictObject({
                    owner: BrokerScopedOwnerV1Schema, name: organizationName,
                    intent: z.optional(portalInput.intent), operand: z.optional(portalInput.operand),
                    permissionId: z.optional(BrokerPermissionRefV1Schema.shape.permissionId),
                    permissionDigest: z.optional(BrokerPermissionRefV1Schema.shape.permissionDigest),
                }).check(z.refine(input => Boolean(input.intent) === Boolean(input.operand)
                    && (!input.intent || Boolean(input.permissionId && input.permissionDigest)))),
                async run({ credentials, input, signedDigest, openScopedCredential, http, signal, operationId, openSealedInput }) {
                    const credential = onlyCredential(credentials, input.owner);
                    const owner = input.owner;
                    if (owner.kind !== 'team') throw linkRequired();
                    const operator = await useOperator(credential, openScopedCredential);
                    const administration = createWorkosAdministrationAdapter(clientFor(operator.grant, operator.scope.settings, http, signal));
                    const createOrganization = async () => {
                        const created = await administration.createOrganizationForSignedPress({
                            homeServerIdentityId: credential.scope.homeId, teamId: owner.teamId, teamName: input.name,
                        }, createPressReceipt(operator.grant, signedDigest));
                        if (!created.ok) throw new PluginError({ code: created.code });
                        return {
                            kind: 'workos-team-organization', entryDigest: credential.entryDigest,
                            organizationId: created.organization.id, operatorEntryDigest: operator.entryDigest,
                        };
                    };
                    const { intent, operand, permissionId, permissionDigest } = input;
                    if (!intent || !operand || !permissionId || !permissionDigest) return createOrganization();
                    const permission = { permissionId, permissionDigest };
                    await openScopedCredential({ ...permission, owner, entryDigest: credential.entryDigest });
                    return withPortalAnswer({ operationId, openSealedInput }, operand, async (returnUrl, seal) => {
                        const linked = await createOrganization();
                        const url = await administration.createAdminPortalLink({ organizationId: linked.organizationId, intent, returnUrl });
                        return { ...linked, permission, portal: seal(url) };
                    });
                },
            }),
            defineBrokerHostedOperation({
                id: 'create-organization-portal', actionId: WORKOS_BROKER_ACTIONS.createOrganizationPortal,
                allowsScopedOwner: true, effect: 'write', authenticationModeIds: administrationModes,
                inputSchema: z.strictObject({ owner: BrokerScopedOwnerV1Schema, ...linkReference, ...portalInput }),
                async run({ credentials, input, operationId, openSealedInput, openScopedCredential, readRetainedResult, http, signal }) {
                    const credential = onlyCredential(credentials, input.owner);
                    const organizationId = await readLinkedOrganization(credential, input, readRetainedResult);
                    return withPortalAnswer({ operationId, openSealedInput }, input.operand, async (returnUrl, seal) => {
                        const operator = input.owner.kind === 'home'
                            ? credential : await useOperator(credential, openScopedCredential);
                        const administration = createWorkosAdministrationAdapter(clientFor(operator.grant, operator.scope.settings, http, signal));
                        const url = await administration.createAdminPortalLink({ organizationId, intent: input.intent, returnUrl });
                        return { portal: seal(url) };
                    });
                },
            }),
            {
                ...defineBrokerHostedOperation({
                    id: 'list-organization-connections', actionId: WORKOS_BROKER_ACTIONS.listConnections,
                    allowsScopedOwner: true, effect: 'read', authenticationModeIds: administrationModes,
                    inputSchema: z.strictObject(administrationInput),
                    async run(invocation) {
                        const { administration, organizationId } = await openLinkedAdministration(invocation, invocation.input);
                        return { connections: await administration.listSsoConnections(organizationId) };
                    },
                }),
                prepareStandingRead: defineBrokerHostedStandingRead({
                    id: 'list-organization-connections', actionId: WORKOS_BROKER_ACTIONS.listConnections, authenticationModeIds: administrationModes,
                    inputSchema: linkReferenceSchema,
                    async run({ credentials: [credential], input, readRetainedResult, openScopedCredential, http, signal }) {
                        if (!credential) throw linkRequired();
                        const owner = readBrokerOwnerV1(credential.scope);
                        const organizationId = await readLinkedOrganization(credential, input, readRetainedResult);
                        const operator = owner.kind === 'home' ? credential : await useOperator(credential, openScopedCredential);
                        const administration = createWorkosAdministrationAdapter(clientFor(operator.grant, operator.scope.settings, http, signal));
                        return { connections: z.array(TeamIdentityWorkosConnectionCandidateV1Schema).parse(await administration.listSsoConnections(organizationId)) };
                    },
                }).prepareStandingRead,
            },
            defineBrokerHostedStandingRead({
                id: 'list-organization-directories', actionId: WORKOS_BROKER_ACTIONS.listDirectories, authenticationModeIds: administrationModes,
                inputSchema: z.strictObject({
                    ...linkReference, limit: z.number().check(z.int(), z.positive()), after: z.optional(z.string()),
                }),
                async run({ credentials: [credential], input, readRetainedResult, openScopedCredential, http, signal }) {
                    if (!credential) throw linkRequired();
                    const owner = readBrokerOwnerV1(credential.scope);
                    const organizationId = await readLinkedOrganization(credential, input, readRetainedResult);
                    const operator = owner.kind === 'home' ? credential : await useOperator(credential, openScopedCredential);
                    const page = await clientFor(operator.grant, operator.scope.settings, http, signal).directorySync.listDirectories({
                        organizationId, limit: input.limit, after: input.after,
                    });
                    return {
                        data: page.data.filter(directory => directory.organizationId === organizationId).map(directory => ({
                            id: directory.id, organizationId, name: directory.name, state: directory.state,
                        })),
                        listMetadata: { after: page.listMetadata.after ?? null },
                    };
                },
            }),
            defineBrokerHostedOperation({
                id: 'bind-organization-connection', actionId: WORKOS_BROKER_ACTIONS.bindConnection,
                allowsScopedOwner: true, effect: 'write', authenticationModeIds: administrationModes,
                inputSchema: z.strictObject({ ...administrationInput, connectionId, signIn: z.optional(WorkosBrokerSignInLinkV1Schema) }),
                async run(invocation) {
                    const { administration, organizationId, entryDigest, operatorEntryDigest } = await openLinkedAdministration(invocation, invocation.input);
                    const { signIn } = invocation.input;
                    if (signIn && !sameStrictJsonValue(signIn.binding, {
                        setupOperationId: invocation.input.setupOperationId, bindOperationId: invocation.operationId,
                        operatorEntryDigest, organizationId, connectionId: invocation.input.connectionId,
                    })) throw linkRequired();
                    const candidate = (await administration.listSsoConnections(organizationId)).find(connection =>
                        connection.connectionId === invocation.input.connectionId && connection.status.toLowerCase() === 'active');
                    if (!candidate) throw new PluginError({ code: 'workos_connection_link_required' });
                    return { kind: 'workos-sso-connection', entryDigest, organizationId, connectionId: candidate.connectionId, candidate, ...(signIn ? { signIn } : {}) };
                },
            }),
            defineBrokerHostedOperation({
                id: 'delete-organization-connection', actionId: WORKOS_BROKER_ACTIONS.deleteConnection,
                allowsScopedOwner: true, effect: 'write', authenticationModeIds: administrationModes,
                inputSchema: z.strictObject({ ...administrationInput, connectionId }),
                async run(invocation) {
                    const { administration, organizationId } = await openLinkedAdministration(invocation, invocation.input);
                    return { status: await administration.deleteLinkedSsoConnection(organizationId, invocation.input.connectionId) };
                },
            }),
            defineBrokerHostedOperation({
                id: 'bind-directory', actionId: WORKOS_BROKER_ACTIONS.bindDirectory,
                allowsScopedOwner: true, effect: 'write', authenticationModeIds: administrationModes,
                inputSchema: z.strictObject({ owner: BrokerScopedOwnerV1Schema, ...linkReference, directoryId }),
                async run({ credentials, input, readRetainedResult, openScopedCredential, http, signal }) {
                    const credential = onlyCredential(credentials, input.owner);
                    const organizationId = await readLinkedOrganization(credential, input, readRetainedResult);
                    const operator = input.owner.kind === 'home' ? credential : await useOperator(credential, openScopedCredential);
                    const client = clientFor(operator.grant, operator.scope.settings, http, signal);
                    if (!await organizationOwnsWorkosDirectory(client, organizationId, input.directoryId)) throw linkRequired();
                    return { kind: 'workos-directory', entryDigest: credential.entryDigest, organizationId, directoryId: input.directoryId };
                },
            }),
            defineBrokerHostedStandingRead({
                id: 'read-directory', actionId: WORKOS_BROKER_ACTIONS.readDirectory, authenticationModeIds: administrationModes,
                inputSchema: directoryRequest,
                async run({ credentials: [credential], input, readRetainedResult, openScopedCredential, http, signal }) {
                    const { link, page } = input;
                    if (!credential) throw linkRequired();
                    const owner = readBrokerOwnerV1(credential.scope);
                    if (owner.kind === 'account') throw linkRequired();
                    const binding = directoryLink.safeParse(await readRetainedResult(link.bindOperationId));
                    if (!binding.success || binding.data.entryDigest !== credential.entryDigest
                        || binding.data.organizationId !== link.organizationId
                        || binding.data.directoryId !== link.directoryId) throw linkRequired();
                    const operator = owner.kind === 'home' ? credential : await useOperator(credential, openScopedCredential);
                    return readWorkosDirectoryPage(clientFor(operator.grant, operator.scope.settings, http, signal), binding.data, page);
                },
            }),
            {
                ...defineBrokerHostedOperation({
                    id: 'read-home-organization-domains', actionId: WORKOS_BROKER_ACTIONS.readHomeDomains,
                    allowsScopedOwner: true, effect: 'read', authenticationModeIds: operatorModes,
                    inputSchema: z.strictObject({ owner: z.strictObject({ kind: z.literal('home') }), ...linkReference }),
                    run: invocation => readVerifiedHomeDomains(invocation, invocation.input),
                }),
                prepareStandingRead: defineBrokerHostedStandingRead({
                    id: 'read-home-organization-domains', actionId: WORKOS_BROKER_ACTIONS.readHomeDomains,
                    authenticationModeIds: operatorModes, inputSchema: linkReferenceSchema,
                    run: invocation => readVerifiedHomeDomains(invocation, invocation.input),
                }).prepareStandingRead,
            },
        ],
    };
}
