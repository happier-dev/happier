import { BrokerPressV1Schema, BrokerScopedAddressV1Schema } from '../../broker/brokerJobV1.js';
import { BrokerPermissionRefV1Schema } from '../../broker/brokerPermissionV1.js';
import { createCanonicalJsonSigningInput } from '../../crypto/canonicalJson.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { formatQualifiedPluginActionId } from '../../plugins/actions/qualifiedActionId.js';

export const WORKOS_BROKER_PLUGIN_ID = 'happier.workos';
const qualify = (localId: string) => formatQualifiedPluginActionId({ pluginId: WORKOS_BROKER_PLUGIN_ID, localId });

export const WORKOS_BROKER_SERVICE_ID = 'workos';
export const WORKOS_BROKER_KEY_MODE = 'token';
export const WORKOS_BROKER_TEAM_MODE = 'organization-link';
export const WORKOS_BROKER_SIGN_IN_MODE = 'sign-in-link';
export const WORKOS_BROKER_PLATFORM_ACCOUNT_ID = 'platform';
export const WORKOS_PORTAL_ANSWER = 'workos-admin-portal-url';

const administration = {
    connectPlatform: qualify('connect-platform'),
    listDirectories: qualify('list-organization-directories'),
    setupHome: qualify('setup-home-organization'),
    createTeamOrganization: qualify('create-team-organization'),
    createOrganizationPortal: qualify('create-organization-portal'),
    readHomeDomains: qualify('read-home-organization-domains'),
    bindDirectory: qualify('bind-directory'),
    listConnections: qualify('list-organization-connections'),
    bindConnection: qualify('bind-organization-connection'),
    deleteConnection: qualify('delete-organization-connection'),
} as const;

export const WORKOS_BROKER_ACTIONS = { ...administration, readDirectory: qualify('read-directory'), signIn: qualify('sign-in') } as const;

const administrationActions = new Set<string>(Object.values(administration));

export function isWorkosBrokerAdministrationAction(actionId: string): boolean {
    return administrationActions.has(actionId);
}

export const WORKOS_BROKER_TEAM_PERMISSION_ACTIONS = Object.freeze([
    WORKOS_BROKER_ACTIONS.createTeamOrganization, WORKOS_BROKER_ACTIONS.listConnections,
    WORKOS_BROKER_ACTIONS.listDirectories, WORKOS_BROKER_ACTIONS.readDirectory,
].sort());
export const WORKOS_BROKER_HOME_PERMISSION_ACTIONS = Object.freeze([
    ...WORKOS_BROKER_TEAM_PERMISSION_ACTIONS, WORKOS_BROKER_ACTIONS.connectPlatform,
    WORKOS_BROKER_ACTIONS.readHomeDomains, WORKOS_BROKER_ACTIONS.createOrganizationPortal,
    WORKOS_BROKER_ACTIONS.bindDirectory, WORKOS_BROKER_ACTIONS.bindConnection, WORKOS_BROKER_ACTIONS.deleteConnection,
    WORKOS_BROKER_ACTIONS.signIn,
].sort());

export const WorkosBrokerPlatformConnectInputV1Schema = lazyZodSchema(() => z.strictObject({
    owner: z.strictObject({ kind: z.literal('home') }),
    ...BrokerPermissionRefV1Schema.shape,
    replaces: z.optional(BrokerPressV1Schema.shape.inputDigest),
}));

export const WorkosBrokerPlatformBindingV1Schema = lazyZodSchema(() => z.strictObject({
    ...BrokerPermissionRefV1Schema.shape,
    homeId: BrokerScopedAddressV1Schema.shape.homeId,
    brokerId: BrokerScopedAddressV1Schema.shape.brokerId,
    entryDigest: BrokerPressV1Schema.shape.inputDigest,
    clientId: z.string().check(z.minLength(1)),
}));
export type WorkosBrokerPlatformBindingV1 = z.infer<typeof WorkosBrokerPlatformBindingV1Schema>;

export const WorkosBrokerOrganizationLinkV1Schema = lazyZodSchema(() => z.strictObject({
    setupOperationId: z.uuid(),
    organizationId: z.string().check(z.minLength(1)),
}));
export const WorkosBrokerSignInBindingV1Schema = lazyZodSchema(() => z.safeExtend(WorkosBrokerOrganizationLinkV1Schema, {
    bindOperationId: z.uuid(),
    operatorEntryDigest: BrokerPressV1Schema.shape.inputDigest,
    connectionId: z.string().check(z.minLength(1)),
}));
export const WorkosBrokerSignInLinkV1Schema = lazyZodSchema(() => z.strictObject({
    ...BrokerPermissionRefV1Schema.shape,
    entryDigest: BrokerPressV1Schema.shape.inputDigest,
    binding: WorkosBrokerSignInBindingV1Schema,
}));
export type WorkosBrokerSignInLinkV1 = z.infer<typeof WorkosBrokerSignInLinkV1Schema>;

export const WorkosBrokerConnectionV1Schema = lazyZodSchema(() => z.strictObject({
    platform: WorkosBrokerPlatformBindingV1Schema,
    owner: BrokerScopedAddressV1Schema.shape.owner,
    organization: z.nullable(WorkosBrokerOrganizationLinkV1Schema),
    entryDigest: z.optional(BrokerPressV1Schema.shape.inputDigest),
    operatorEntryDigest: z.optional(BrokerPressV1Schema.shape.inputDigest),
    webappBaseUrl: z.url(),
    signInReturnUrl: z.optional(z.url({ protocol: /^https$/ })),
}));
export type WorkosBrokerConnectionV1 = z.infer<typeof WorkosBrokerConnectionV1Schema>;

export function createWorkosPortalOperandContext(operationId: string, keyId: string): Uint8Array {
    return new TextEncoder().encode(createCanonicalJsonSigningInput({
        domain: 'happier:workos:portal-operand:v1', operationId, keyId,
    }));
}

type WorkosConnectionReturnRoute = Readonly<{
    homeServerIdentityId: string;
    teamId: string | null;
    connectionId: string;
    directory?: Readonly<{ sourceId?: string }>;
}>;

export function resolveWorkosConnectionReturnPath(input: WorkosConnectionReturnRoute): string {
    const home = encodeURIComponent(input.homeServerIdentityId);
    if (input.teamId === null) {
        return `/settings/home/${home}/sign-in-providers/connections/${encodeURIComponent(input.connectionId)}`;
    }
    const authentication = `/settings/teams/${home}/${encodeURIComponent(input.teamId)}/authentication`;
    const sourceId = input.directory?.sourceId;
    return input.directory
        ? `${authentication}/directory${sourceId === undefined ? "" : `/${encodeURIComponent(sourceId)}`}`
        : `${authentication}/${encodeURIComponent(input.connectionId)}`;
}

export function resolveWorkosAdminPortalReturnUrl(input: WorkosConnectionReturnRoute & Readonly<{
    webappBaseUrl: string;
    purpose?: 'workos_admin_portal';
}>): string | null {
    const url = new URL(input.webappBaseUrl);
    if (url.protocol !== "https:") return null;
    const prefix = url.pathname.replace(/\/+$/, "");
    url.pathname = `${prefix}${resolveWorkosConnectionReturnPath(input)}`;
    url.search = "";
    if (input.purpose) url.searchParams.set('purpose', input.purpose);
    url.hash = "";
    return url.toString();
}
