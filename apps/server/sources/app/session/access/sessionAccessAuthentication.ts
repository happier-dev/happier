import type { AuthTokenAuthenticationEvidenceV1 } from '@happier-dev/protocol/auth/authToken';
import type { EmbedConfigV1 } from '@happier-dev/protocol/embed';
import { evaluateApiTokenGrantV1, type ApiTokenGrantV1, type CallerInputConstraintsV1 } from "@happier-dev/protocol/auth/apiTokenGrant";
import { CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 } from "@happier-dev/protocol/connect/configurationActionIdsV1";
import type { ExternalActionExecutionAuthorizationBindingV1, ExternalActionServerPrincipalV1 } from '@happier-dev/protocol/actions/externalActionApi';

import {
    qualifyTeamAuthenticationsInTx,
    type TeamAuthenticationQualificationV1,
} from "@/app/auth/entry/qualifyTeamAuthentication";
import { resolveTeamAuthenticationPolicy } from "@/app/auth/entry/resolveTeamAuthenticationPolicy";
import { resolveAuthMethodRegistry } from "@/app/auth/methods/registry";
import type { Tx } from "@/storage/inTx";
import type { RestrictedMachineSessionAdmission } from "@/app/api/utils/apiTokenRouteAdmission";
import { portableQueryChunks } from "@/storage/portableQueryChunks";
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from "@/app/teams/memberships/effectiveMembership";
import { normalizeAuthMethodId } from '@happier-dev/protocol/auth/providers';
import { isVerifiedPresentPersonRequest } from "@/app/api/utils/requirePresentUser";
import type { Socket } from "socket.io";
import type { VerifiedEphemeralSessionRunnerPrincipal } from "@happier-dev/protocol/ephemeralRunner/principal";
import type { TeamOperationAuthenticationContext } from "@/app/teams/actorContext";

/** The standing of an API token that decides whose request its message is. */
type ApiTokenSender = Readonly<{ grant: ApiTokenGrantV1; parentTokenId: string | null; embedConfig: EmbedConfigV1 | null; credentialId?: string }>;

/** An Embed's visitor. Its owner may let visitors start a stopped cloud computer; without that choice they don't. */
export type EmbedVisitorSender = Readonly<{ sentByEmbedVisitor: true; embedVisitorMayStartComputer?: 'own' }>;

/**
 * An Embed's page gives each visitor a child of its token. Every other token is its Account's own.
 * The config always comes from the Embed's own key: a visitor's token stores none.
 */
export function readEmbedVisitorSender(token: Readonly<{ parentTokenId: string | null; embedConfig: unknown }> | undefined): EmbedVisitorSender | undefined {
    if (!token?.parentTokenId || !token.embedConfig) return undefined;
    const allowed = (token.embedConfig as Pick<EmbedConfigV1, 'visitorsMayStartComputer'>).visitorsMayStartComputer === true;
    return { sentByEmbedVisitor: true, ...(allowed ? { embedVisitorMayStartComputer: 'own' as const } : {}) };
}

export type SessionAccessAuthentication = Readonly<{
    env: NodeJS.ProcessEnv;
    authority: "present_user" | "account_automation";
    /** Positive credential provenance for a fresh Account bearer at the HTTP ingress. */
    verifiedPresentAccountCredential?: true;
    authenticationEvidence: readonly AuthTokenAuthenticationEvidenceV1[] | undefined;
    tokenEpoch?: number;
    sessionRuntimePrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    /** The one Session of this Account that a computer proves with its signed start, and whether that start brought the Account's sign-in. */
    signedSession?: Readonly<{ accountId: string; sessionId: string; machineId: string; broughtSignIn: boolean }>;
    /** Verified executable destination, not an additional source-access grant. */
    contentDisclosureSessionId?: string;
    /** The turn that asks is this Account's own, not another person's. */
    contentDisclosureForOwnAccount?: true;
    /** PAT ceiling retained until signed admission proves every Session operand's captured resource scope. */
    apiTokenGrant?: ApiTokenGrantV1;
    /** Signed Session admission settles Session access only. Other disclosures still use the token grant. */
    admittedApiTokenGrant?: ApiTokenGrantV1;
    /** An Embed's visitor uses this Account's token: another person, without an Account of their own. */
    sentByEmbedVisitor?: EmbedVisitorSender;
    /** Verified child credential distinguishing visitors that share the Embed owner Account. */
    embedVisitorCredentialId?: string;
    /** Verified caller constraints also survive signed Action-effect admission. */
    callerInputConstraints?: CallerInputConstraintsV1;
    /** Home-signed scope of the installed decision's non-publishing reply settlement. */
    approvalDecisionAdmission?: ExternalActionExecutionAuthorizationBindingV1['approvalDecisionAdmission'];
    /**
     * Asks only whether this Account may be told that something happened: an active place in the
     * Team counts, its accepted sign-in does not. Never set it where the answer lets somebody read.
     */
    teamReachOnly?: true;
    /** Verified external signature, including generic roots without decision admission. */
    externalActionExecutionAuthorized?: true;
}>;

/** Whether this credential may also read connected accounts outside the admitted Session. */
export function canReadSessionConnectedAccountReferences(authentication: SessionAccessAuthentication): boolean {
    const grant = authentication.apiTokenGrant ?? authentication.admittedApiTokenGrant;
    return !grant || evaluateApiTokenGrantV1({ grant, actionId: CONNECTED_SERVICES_ACCOUNTS_LIST_ACTION_ID_V1 }).ok;
}

/** Whether an Embed's visitor, or a token with its own models or permission modes, asks through this Account. Their messages carry the same mark. */
export function asksWithLimitedAccess({ sentByEmbedVisitor, apiTokenGrant, callerInputConstraints }:
    Pick<SessionAccessAuthentication, 'sentByEmbedVisitor' | 'apiTokenGrant' | 'callerInputConstraints'>): boolean {
    const rules = callerInputConstraints ?? apiTokenGrant;
    return sentByEmbedVisitor !== undefined || (rules?.models ?? null) !== null || (rules?.permissionModes ?? null) !== null;
}

/**
 * Whether the signed Session request comes from a turn of its own Account. The host decided whose turn it is
 * (`createTurnRequester`). Without an attribution it is the Account's own; one that names nobody, or another person, isn't.
 */
function isFromOwnAccountTurn(binding: Partial<Pick<ExternalActionExecutionAuthorizationBindingV1,
    'sessionActionOrigin' | 'accountId'>> | undefined): boolean {
    if (!binding?.sessionActionOrigin || !binding.accountId) return false;
    const asked = binding.sessionActionOrigin.actionRequestAttributionV1;
    return !asked || !asked.fromAnotherPerson && asked.requester?.accountId === binding.accountId;
}

/** Exact request credential context stamped by the central authentication decorator. */
export function readSessionAccessAuthenticationFromRequest(request: Readonly<{
    authAuthority?: "present_user" | "account_automation";
    authTokenAuthenticationEvidence?: readonly AuthTokenAuthenticationEvidenceV1[];
    authTokenKind?: string;
    authTokenLegacy?: boolean;
    authTokenEpoch?: number;
    sessionRuntimePrincipal?: VerifiedEphemeralSessionRunnerPrincipal;
    apiTokenPrincipal?: ApiTokenSender;
    externalActionExecutionAuthorized?: boolean;
    externalActionSessionAccessAdmitted?: boolean;
    externalActionInputConstraints?: CallerInputConstraintsV1;
    externalActionExecutionAuthorizationBinding?: Pick<ExternalActionExecutionAuthorizationBindingV1, 'sessionActionOrigin'>
        & Partial<Pick<ExternalActionExecutionAuthorizationBindingV1, 'actionId' | 'approvalDecisionAdmission' | 'accountId'>>;
}>, admittedExternalCaller?: ExternalActionServerPrincipalV1): SessionAccessAuthentication {
    const authority = admittedExternalCaller?.authority ?? request.authAuthority;
    if (!authority) {
        throw new Error("Verified request authentication authority is unavailable");
    }
    if (request.externalActionExecutionAuthorized === true && !request.externalActionInputConstraints) {
        throw new Error("Verified Action input constraints are unavailable");
    }
    const installedOrigin = admittedExternalCaller && 'sessionActionOrigin' in admittedExternalCaller
        ? admittedExternalCaller.sessionActionOrigin : undefined;
    const signedAuthentication = admittedExternalCaller && 'authentication' in admittedExternalCaller
        ? admittedExternalCaller.authentication : undefined;
    const contentDisclosureSessionId = request.sessionRuntimePrincipal?.sessionId
        ?? installedOrigin?.caller.sessionId
        ?? (request.externalActionExecutionAuthorized === true
            ? request.externalActionExecutionAuthorizationBinding?.sessionActionOrigin?.caller.sessionId : undefined);
    const tokenEpoch = signedAuthentication?.tokenEpoch ?? request.authTokenEpoch;
    const embedVisitor = readEmbedVisitorSender(request.apiTokenPrincipal);
    return {
        env: process.env,
        authority,
        ...(authority === "present_user" && isVerifiedPresentPersonRequest(request)
            ? { verifiedPresentAccountCredential: true } : {}),
        authenticationEvidence: signedAuthentication
            ? signedAuthentication.evidence : request.authTokenAuthenticationEvidence,
        ...(request.externalActionExecutionAuthorized === true
            && request.externalActionExecutionAuthorizationBinding?.actionId === 'approval.request.decide'
            ? { approvalDecisionAdmission: request.externalActionExecutionAuthorizationBinding.approvalDecisionAdmission } : {}),
        ...(contentDisclosureSessionId ? { contentDisclosureSessionId } : {}),
        ...(request.externalActionExecutionAuthorized === true && isFromOwnAccountTurn(request.externalActionExecutionAuthorizationBinding)
            ? { contentDisclosureForOwnAccount: true } : {}),
        ...(request.externalActionExecutionAuthorized === true ? {
            externalActionExecutionAuthorized: true,
            callerInputConstraints: request.externalActionInputConstraints,
        } : request.apiTokenPrincipal ? {
            callerInputConstraints: {
                models: request.apiTokenPrincipal.grant.models,
                permissionModes: request.apiTokenPrincipal.grant.permissionModes,
            },
        } : {}),
        ...(request.apiTokenPrincipal
            ? request.externalActionExecutionAuthorized === true && request.externalActionSessionAccessAdmitted === true
                ? { admittedApiTokenGrant: request.apiTokenPrincipal.grant }
                : { apiTokenGrant: request.apiTokenPrincipal.grant }
            : {}),
        ...(embedVisitor ? { sentByEmbedVisitor: embedVisitor, embedVisitorCredentialId: request.apiTokenPrincipal?.credentialId } : {}),
        ...(tokenEpoch !== undefined ? { tokenEpoch } : {}),
        ...(request.sessionRuntimePrincipal
            ? { sessionRuntimePrincipal: request.sessionRuntimePrincipal }
            : {}),
    };
}

/** A computer asks for one Session it proved: the request reaches what that Session does, and what it reads goes into it. */
export function readSignedSessionAuthenticationFromRequest(request: Parameters<typeof readSessionAccessAuthenticationFromRequest>[0]
    & Readonly<{ restrictedMachineSessionAdmission?: RestrictedMachineSessionAdmission }>): SessionAccessAuthentication | null {
    const admission = request.restrictedMachineSessionAdmission;
    if (admission?.kind !== "runtime-call") return null;
    const { accountId, sessionId, machineId } = admission;
    return { ...readSessionAccessAuthenticationFromRequest(request), contentDisclosureSessionId: sessionId,
        signedSession: { accountId, sessionId, machineId, broughtSignIn: false } };
}

/** The sign-in of the request a Team operation carries, for the resource reads it makes. Without one there is none. */
export function sessionAccessAuthenticationFromTeamOperation(authentication: TeamOperationAuthenticationContext): SessionAccessAuthentication;
export function sessionAccessAuthenticationFromTeamOperation(authentication: Partial<TeamOperationAuthenticationContext> | undefined): SessionAccessAuthentication | undefined;
export function sessionAccessAuthenticationFromTeamOperation(authentication: Partial<TeamOperationAuthenticationContext> | undefined): SessionAccessAuthentication | undefined {
    return authentication?.authenticationAuthority && { env: authentication.env ?? process.env,
        authority: authentication.authenticationAuthority, authenticationEvidence: authentication.authenticationEvidence };
}

/** Preserve the caller credential when a resource read delegates to a Team operation. */
export function teamOperationAuthenticationFromSessionAccess(authentication: SessionAccessAuthentication | undefined): TeamOperationAuthenticationContext | undefined {
    if (!authentication) return undefined;
    return {
        env: authentication.env,
        authenticationAuthority: authentication.authority,
        authenticationEvidence: authentication.authenticationEvidence,
        ...(authentication.tokenEpoch === undefined ? {} : { authenticatedTokenEpoch: authentication.tokenEpoch }),
    };
}

/** Exact credential facts captured at this socket's latest authenticated admission. */
export function readSessionAccessAuthenticationFromSocket(socket: Pick<Socket, "data">): SessionAccessAuthentication {
    if (!socket.data.authAuthority) {
        throw new Error("Verified socket authentication authority is unavailable");
    }
    const admission = (socket.data as Readonly<{
        ephemeralRunnerAdmission?: Readonly<{ kind?: string; principal?: VerifiedEphemeralSessionRunnerPrincipal;
            sessionId?: string; scope?: Readonly<{ accountId: string; machineId: string }>;
            binding?: Pick<ExternalActionExecutionAuthorizationBindingV1, 'sealsRequesterSignIn'> }>;
        apiTokenPrincipal?: ApiTokenSender;
    }>).ephemeralRunnerAdmission;
    const runtimePrincipal = admission?.kind === "session-runtime" || admission?.kind === "machine-runtime"
        ? admission.principal : undefined;
    const signedSession = admission?.kind === "restricted-session" && admission.sessionId && admission.scope
        ? { accountId: admission.scope.accountId, sessionId: admission.sessionId, machineId: admission.scope.machineId,
            broughtSignIn: admission.binding?.sealsRequesterSignIn === true } : undefined;
    const apiTokenPrincipal = socket.data.apiTokenPrincipal as ApiTokenSender | undefined;
    const embedVisitor = readEmbedVisitorSender(apiTokenPrincipal);
    return {
        env: process.env,
        authority: runtimePrincipal ? "account_automation" : socket.data.authAuthority,
        authenticationEvidence: socket.data.authTokenAuthenticationEvidence,
        ...(runtimePrincipal ? { sessionRuntimePrincipal: runtimePrincipal, contentDisclosureSessionId: runtimePrincipal.sessionId } : {}),
        ...(signedSession ? { signedSession } : {}),
        ...(apiTokenPrincipal ? { apiTokenGrant: apiTokenPrincipal.grant,
            callerInputConstraints: { models: apiTokenPrincipal.grant.models, permissionModes: apiTokenPrincipal.grant.permissionModes },
        } : {}),
        ...(embedVisitor ? { sentByEmbedVisitor: embedVisitor, embedVisitorCredentialId: apiTokenPrincipal?.credentialId } : {}),
    };
}

/**
 * The credential context of server-side work that acts for an Account without a request.
 *
 * There is no verified credential evidence to carry, so a restricted Team
 * qualifies only when it does so with no evidence. Work that can give out
 * content uses this; telling somebody that something happened uses
 * `teamReachAuthentication`.
 *
 * `account_automation` is the honest authority for a server-side leg acting on
 * an Account's behalf: qualification is decided by the presented evidence, and
 * this leg presents none.
 */
export function backgroundDeliveryAuthentication(): SessionAccessAuthentication {
    return {
        env: process.env,
        authority: "account_automation",
        authenticationEvidence: undefined,
    };
}

/**
 * Who may be mentioned, and whose phone and badge follow a Session, Discussion or Task.
 *
 * An active member with access may receive a notification sender and title, whatever
 * sign-in the Team accepts. Opening the Session still requires the Team’s sign-in.
 * A native Pending claim uses this to check whether the message sender still has access.
 */
export function teamReachAuthentication(): SessionAccessAuthentication {
    return { ...backgroundDeliveryAuthentication(), teamReachOnly: true };
}

export async function qualifySessionTeamAuthenticationInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string;
        team: Readonly<{ id: string; authenticationPolicy: unknown }>;
        authentication: SessionAccessAuthentication;
    }>,
): Promise<TeamAuthenticationQualificationV1> {
    const qualifications = await qualifySessionTeamAuthenticationsInTx(tx, { ...input, teams: [input.team] });
    return qualifications.get(input.team.id) ?? { status: 'unavailable' };
}

/** One credential's current qualifications for transaction-loaded Session grant rows. */
export async function qualifySessionTeamAuthenticationsInTx(tx: Tx, input: Readonly<{
    accountId: string;
    teams: readonly Readonly<{ id: string; authenticationPolicy: unknown }>[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, TeamAuthenticationQualificationV1>> {
    const authentication = input.authentication;
    // The caller's rows already hold only active memberships.
    if (authentication.teamReachOnly) {
        const refused = (await readTeamsWhoseSignInRefusesAccountsInTx(tx, { ...input, accountIds: [input.accountId] })).get(input.accountId);
        return new Map(input.teams.map(team => [team.id, refused?.has(team.id)
            ? { status: "unavailable" } as const : { status: "satisfied", matched: null } as const]));
    }
    return qualifyTeamAuthenticationsInTx(tx, {
        env: authentication.env,
        teams: input.teams,
        accountId: input.accountId,
        verifiedCredentialEvidence: authentication.authenticationEvidence,
        operationContext: { kind: authentication.authority },
    });
}

/** What keeps a credential out of a Team: its sign-in, or no usable way to sign in. */
export type TeamCredentialRefusal = 'authentication_required' | 'unavailable';

/** Which of these Teams refuse this credential. What such a Team shares opens nothing to the caller. */
export async function readRefusedTeamCredentialsInTx(tx: Tx, input: Parameters<typeof qualifySessionTeamAuthenticationsInTx>[1],
): Promise<ReadonlyMap<string, TeamCredentialRefusal>> {
    const teams = [...new Map(input.teams.flatMap(team => team.authenticationPolicy == null ? [] : [[team.id, team] as const])).values()];
    if (teams.length === 0) return new Map();
    return new Map([...await qualifySessionTeamAuthenticationsInTx(tx, { ...input, teams })]
        .flatMap(([teamId, { status }]) => status === 'satisfied' ? [] : [[teamId, status] as const]));
}

/** The caller's Teams that refuse this credential, known before a page is read, so nothing they share takes a place in it. */
export async function readRefusedMemberTeamsInTx(tx: Tx, input: Omit<Parameters<typeof readRefusedTeamCredentialsInTx>[1], 'teams'>,
): Promise<ReadonlyMap<string, TeamCredentialRefusal>> {
    const memberships = await tx.teamMembership.findMany({ where: { ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE, accountId: input.accountId },
        select: { team: { select: { id: true, authenticationPolicy: true } } } });
    return readRefusedTeamCredentialsInTx(tx, { ...input, teams: memberships.map(({ team }) => team) });
}

/** The caller's own Team that opens the resource once they use its sign-in; `opens` decides access under the remaining refusals. */
export function findSignInTeamId(refused: ReadonlyMap<string, TeamCredentialRefusal> | undefined,
    opens: (refused: ReadonlyMap<string, TeamCredentialRefusal>) => unknown): string | undefined {
    return refused && [...refused].find(([teamId, refusal]) => refusal === 'authentication_required'
        && opens(new Map([...refused].filter(([id]) => id !== teamId))))?.[0];
}

/**
 * Teams whose required company sign-in last answered that this Account may not come in, and that
 * accept nothing else the Account has. Only such a Team stops reaching the person; what they have
 * outside it, and Teams that accept another of their sign-ins, are not affected.
 */
async function readTeamsWhoseSignInRefusesAccountsInTx(tx: Tx, input: Readonly<{
    accountIds: readonly string[];
    teams: readonly Readonly<{ id: string; authenticationPolicy: unknown }>[];
    authentication: SessionAccessAuthentication;
}>): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const result = new Map<string, Set<string>>();
    const nativeMethods = new Map(resolveAuthMethodRegistry(input.authentication.env).map(method => [normalizeAuthMethodId(method.id), method]));
    const restricted = [...new Map(input.teams.map(team => [team.id, team])).values()].flatMap(team => {
        const policy = resolveTeamAuthenticationPolicy({ policy: team.authenticationPolicy, homeMethods: [], teamConnections: [] });
        if (policy.status !== "restricted") return [];
        const methodIds = policy.choices.flatMap(({ reference }) => reference.kind === "home_method" ? [normalizeAuthMethodId(reference.methodId)] : []);
        // A method without an identity of its own (the account key) can't have been refused by a company.
        if (methodIds.some(id => nativeMethods.has(id) && !nativeMethods.get(id)!.accountIdentityProviderId)) return [];
        return [{ id: team.id, providers: methodIds.map(id => nativeMethods.get(id)?.accountIdentityProviderId ?? id),
            connectionIds: policy.choices.flatMap(({ reference }) => reference.kind === "team_connection" ? [reference.connectionId] : []) }];
    });
    if (restricted.length === 0) return result;
    const refusedAccountIds: string[] = [];
    for (const ids of portableQueryChunks({ values: input.accountIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        refusedAccountIds.push(...(await tx.accountIdentity.findMany({
            where: { accountId: { in: [...ids] }, eligibilityStatus: "ineligible" }, select: { accountId: true }, distinct: ["accountId"],
        })).map(row => row.accountId));
    }
    if (refusedAccountIds.length === 0) return result;
    const identities = [];
    for (const ids of portableQueryChunks({ values: refusedAccountIds, bindingsPerValue: 1 })) {
        identities.push(...await tx.accountIdentity.findMany({ where: { accountId: { in: [...ids] } },
            select: { accountId: true, provider: true, eligibilityStatus: true } }));
    }
    const connections = [];
    for (const ids of portableQueryChunks({ values: restricted.flatMap(team => team.connectionIds), bindingsPerValue: 1 })) {
        connections.push(...await tx.teamIdentityConnection.findMany({ where: { id: { in: [...ids] } }, select: { id: true, providerInstanceId: true } }));
    }
    const providerByConnection = new Map(connections.map(row => [row.id, normalizeAuthMethodId(row.providerInstanceId)]));
    for (const accountId of refusedAccountIds) {
        const own = identities.filter(row => row.accountId === accountId);
        for (const team of restricted) {
            const accepted = new Set([...team.providers, ...team.connectionIds.flatMap(id => providerByConnection.get(id) ?? [])]);
            const held = own.filter(row => accepted.has(normalizeAuthMethodId(row.provider)));
            if (held.length === 0 || held.some(row => row.eligibilityStatus !== "ineligible")) continue;
            const teams = result.get(accountId) ?? new Set<string>();
            result.set(accountId, teams.add(team.id));
        }
    }
    return result;
}

/** The set reader below, for callers whose Accounts may differ: a company sign-in can have refused one of them. */
export async function resolveQualifiedSessionTeamIdsByAccountInTx(tx: Tx, input: Parameters<typeof resolveQualifiedSessionTeamIdsInTx>[1],
): Promise<(accountId: string) => ReadonlySet<string>> {
    if (!input.authentication.teamReachOnly) {
        const shared = await resolveQualifiedSessionTeamIdsInTx(tx, input);
        return () => shared;
    }
    const all = new Set(input.teams.map(team => team.id));
    const refused = await readTeamsWhoseSignInRefusesAccountsInTx(tx, { ...input, accountIds: [...new Set(input.accountIds)] });
    const reachedByAccount = new Map([...refused].map(([accountId, teams]) =>
        [accountId, new Set([...all].filter(id => !teams.has(id)))]));
    return accountId => reachedByAccount.get(accountId) ?? all;
}

/**
 * The Team ids that currently qualify for one credential context, for a
 * set-oriented reader that answers many Accounts from one read.
 *
 * Qualification depends on an Account only through the evidence that Account's
 * credential presented, so a set of Accounts shares one answer exactly while no
 * evidence is presented — background delivery, where a Team qualifies only by
 * inheriting the Home's methods. A credential belongs to exactly one Account,
 * so a presented one resolves exactly one Account here and a mistaken batch
 * fails closed rather than answering one recipient with another's credential.
 * The decision itself stays the canonical qualifier's.
 */
export async function resolveQualifiedSessionTeamIdsInTx(
    tx: Tx,
    input: Readonly<{
        accountIds: readonly string[];
        teams: readonly Readonly<{ id: string; authenticationPolicy: unknown }>[];
        authentication: SessionAccessAuthentication;
    }>,
): Promise<ReadonlySet<string>> {
    const authentication = input.authentication;
    const accountIds = [...new Set(input.accountIds)];
    if ((authentication.teamReachOnly || (authentication.authenticationEvidence?.length ?? 0) > 0) && accountIds.length > 1) {
        throw new Error("This credential context qualifies Teams for exactly one Account");
    }
    const qualified = new Set<string>();
    if (accountIds.length === 0 || input.teams.length === 0) return qualified;
    // A batch of more than one presents no evidence by the invariant above, and
    // evidence is the only way an Account reaches this decision, so the Account
    // named here is the exact one whenever it matters.
    const qualifications = await qualifySessionTeamAuthenticationsInTx(tx, {
        teams: input.teams,
        accountId: accountIds[0],
        authentication,
    });
    for (const [teamId, qualification] of qualifications) {
        if (qualification.status === "satisfied") qualified.add(teamId);
    }
    return qualified;
}
