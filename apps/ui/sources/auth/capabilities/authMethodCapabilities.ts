import type { AuthEntryActionV1, AuthEntryProjectionV1} from '@happier-dev/protocol/auth/entry';
import type { FeaturesResponse } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import {
    projectAuthenticationMethodCatalog,
    projectAuthenticationMethodCatalogFromAuthEntry,
} from '@happier-dev/cli-common/authentication/authMethodCatalog';
import type { ProjectedAuthenticationCatalog } from '@happier-dev/cli-common/authentication/authMethodCatalog';
import type { ProjectedAuthenticationAction, ProjectedAuthenticationMethod } from '@happier-dev/cli-common/authentication/authMethodCatalog';

/**
 * The email/password destination is exhaustive by action: `login`, `provision`
 * and `connect` each have their own controller. Dropping an action here would
 * silently strand it in the generic external-execution tail (L02-R28).
 */
export type EmailPasswordEntryAction = 'login' | 'provision' | 'connect';

export type HomeAuthenticationExecution =
    | Readonly<{ kind: 'generated_key' }>
    | Readonly<{ kind: 'key_entry' }>
    | Readonly<{
        kind: 'mtls';
        action?: 'login' | 'provision' | 'connect';
        mode?: 'keyed' | 'keyless' | 'either';
        recommendedProvisionMode?: 'plain' | 'e2ee';
    }>
    | Readonly<{
        kind: 'email_password';
        action: EmailPasswordEntryAction;
        mode: 'keyed' | 'keyless' | 'either';
        /**
         * The Home's recommended protection for a new Account, resolved by the
         * Home's effective-method owner and carried on its `provision` action.
         */
        recommendedProvisionMode?: 'plain' | 'e2ee';
        /**
         * Carried on `login` only when the Home can mail a reset link now. Absent
         * means "Forgot password" could never arrive, so it is not offered.
         */
        passwordReset?: 'email';
    }>
    | Readonly<{ kind: 'oauth'; providerId: string; mode: 'keyed' | 'keyless' }>;

function isEmailPasswordEntryAction(value: string): value is EmailPasswordEntryAction {
    return value === 'login' || value === 'provision' || value === 'connect';
}

export function isNativeAuthenticationMethodId(id: string): id is 'key_challenge' | 'email_password' | 'mtls' {
    return id === 'key_challenge' || id === 'email_password' || id === 'mtls';
}

/**
 * Account modes a Home admits for a new email/password Account. The entry
 * projection carries Home policy in the action mode: `keyed` means E2EE only,
 * `keyless` means Plain only, and `either` leaves the protection choice to the
 * person creating the Account.
 */
export function resolveEmailPasswordProvisionModes(
    mode: 'keyed' | 'keyless' | 'either',
): readonly ('plain' | 'e2ee')[] {
    if (mode === 'keyed') return ['e2ee'];
    if (mode === 'keyless') return ['plain'];
    return ['plain', 'e2ee'];
}

/**
 * The protection a new email/password Account starts with: the Home's
 * recommendation when it is one of the permitted modes, otherwise the first
 * permitted mode. The person may still choose the other permitted mode.
 */
export function resolveEmailPasswordProvisionDefault(
    mode: 'keyed' | 'keyless' | 'either',
    recommended?: 'plain' | 'e2ee' | null,
): 'plain' | 'e2ee' {
    const permitted = resolveEmailPasswordProvisionModes(mode);
    return recommended && permitted.includes(recommended) ? recommended : permitted[0]!;
}

/**
 * Certificate sign-in creates the Account when there is none, so a Home's unencrypted
 * certificate sign-up is that same way in and no list of ways offers both.
 */
export function omitRepeatedCertificateSignUp<Row>(
    rows: readonly Row[],
    read: (row: Row) => Readonly<{ methodId: string; actionId: string; mode: string }> | null,
): readonly Row[] {
    const isCertificate = (row: Row, actionId: string) => {
        const action = read(row);
        return action?.methodId === 'mtls' && action.actionId === actionId ? action : null;
    };
    if (!rows.some((row) => isCertificate(row, 'login'))) return rows;
    return rows.filter((row) => isCertificate(row, 'provision')?.mode !== 'keyless');
}

/**
 * A Home's ways in for a person outside any Team. With both kinds of Account on offer, certificate sign-in asks a new
 * person which one to make, so the certificate is listed once.
 */
export function omitChosenCertificateSignUp<Row>(
    rows: readonly Row[],
    read: (row: Row) => Readonly<{ methodId: string; actionId: string; mode: 'keyed' | 'keyless' | 'either' }> | null,
): readonly Row[] {
    const isCertificate = (row: Row, actionId: string) => {
        const action = read(row);
        return action?.methodId === 'mtls' && action.actionId === actionId;
    };
    const signUps = rows.filter((row) => isCertificate(row, 'provision'));
    const kinds = new Set(signUps.flatMap((row) => resolveEmailPasswordProvisionModes(read(row)?.mode ?? 'either')));
    return kinds.size > 1 && rows.some((row) => isCertificate(row, 'login'))
        ? rows.filter((row) => !signUps.includes(row))
        : omitRepeatedCertificateSignUp(rows, read);
}

/**
 * One provider browser start per authority. A keyless proof can return to an
 * existing Account or let a new person choose an allowed protection mode.
 */
export function selectOAuthEntryActions<Row extends Readonly<{
    action: ProjectedAuthenticationAction;
    execution: Extract<HomeAuthenticationExecution, { kind: 'oauth' }>
        | Readonly<{ kind: Exclude<HomeAuthenticationExecution['kind'], 'oauth'> }>;
}>>(rows: readonly Row[]): readonly Row[] {
    const result: Row[] = [];
    const selected = new Map<string, Readonly<{ index: number; priority: number }>>();
    for (const row of rows) {
        const execution = row.execution;
        if (execution.kind !== 'oauth' || (row.action.id !== 'login' && row.action.id !== 'provision')) {
            result.push(row);
            continue;
        }
        const { providerId, mode } = execution;
        const priority = (mode === 'keyless' ? 2 : 0) + (row.action.id === 'login' ? 1 : 0);
        const previous = selected.get(providerId);
        if (!previous || priority > previous.priority) {
            const index = previous?.index ?? result.length;
            result[index] = row;
            selected.set(providerId, { index, priority });
        }
    }
    return result;
}

/**
 * An Account Service's ways in. Its certificate sign-in answers whether there is an Account and
 * leads to creating one, so a certificate is listed once.
 */
export function selectAccountServiceEntryActions<Row extends Parameters<typeof selectOAuthEntryActions>[0][number]>(
    rows: readonly Row[],
): readonly Row[] {
    const listed = selectOAuthEntryActions(rows);
    const certificates = listed.filter(({ action, execution }) => execution.kind === 'mtls' && action.id !== 'connect');
    const certificate = certificates.find(({ action }) => action.id === 'login') ?? certificates[0];
    return listed.filter((row) => row === certificate || !certificates.includes(row));
}

export type HomeAuthenticationAction = Readonly<{
    method: ProjectedAuthenticationMethod;
    action: ProjectedAuthenticationAction;
    execution: HomeAuthenticationExecution;
}>;

type AuthEntryAuthenticationAction = Extract<AuthEntryActionV1, { kind: 'authenticate' }>;

function authenticationActionsFrom(
    actions: readonly AuthEntryActionV1[],
): readonly AuthEntryAuthenticationAction[] {
    return actions.filter((action): action is AuthEntryAuthenticationAction => action.kind === 'authenticate');
}

/**
 * The feature catalog and auth-entry route are distinct acquisition boundaries,
 * but an advertised method/action pair has one execution meaning after either
 * boundary has normalized it.
 */
function projectAuthenticationExecution(
    method: ProjectedAuthenticationMethod,
    action: ProjectedAuthenticationAction,
): HomeAuthenticationExecution | null {
    const methodId = normalizeAuthenticationProviderId(method.id);
    if (methodId === 'key_challenge') {
        if (action.mode !== 'keyed' && action.mode !== 'either') return null;
        if (action.id === 'provision') return { kind: 'generated_key' };
        if (action.id === 'login') return { kind: 'key_entry' };
        return null;
    }
    if (methodId === 'mtls') {
        // A keyed login names a returning encrypted Account and continues in Restore.
        if (action.id === 'login') return { kind: 'mtls' };
        if (action.id === 'provision' || action.id === 'connect') {
            return { kind: 'mtls', action: action.id, mode: action.mode };
        }
        return null;
    }
    if (methodId === 'email_password') {
        return isEmailPasswordEntryAction(action.id)
            ? { kind: 'email_password', action: action.id, mode: action.mode }
            : null;
    }
    if (action.id !== 'login' && action.id !== 'provision' && action.id !== 'connect') return null;
    const mode = action.mode === 'either'
        ? action.id === 'login' ? 'keyless' : 'keyed'
        : action.mode;
    return { kind: 'oauth', providerId: methodId, mode };
}

export type AuthenticationMethodCapabilities = Readonly<{
    catalog: ProjectedAuthenticationCatalog;
    usesStructuredMethods: boolean;
    legacyEnabledSignupMethodIds: readonly string[];
    legacyEnabledLoginMethodIds: readonly string[];
    keyedProvisionProviderIds: readonly string[];
    configuredKeyedProvisionProviderIds: readonly string[];
    keylessLoginMethodIds: readonly string[];
    configuredKeylessProviderIds: readonly string[];
    authenticationActions: readonly HomeAuthenticationAction[];
    automaticAuthenticationAction?: HomeAuthenticationAction;
}>;

export function normalizeAuthenticationProviderId(value: unknown): string {
    return String(value ?? '').trim().toLowerCase();
}

function uniqueProviderIds(values: readonly unknown[]): readonly string[] {
    return [...new Set(values.map(normalizeAuthenticationProviderId).filter(Boolean))];
}

export function projectAuthEntryMethodCapabilities(
    projection: Extract<AuthEntryProjectionV1, { state: 'ready' | 'admission_required' }>,
): AuthenticationMethodCapabilities {
    const catalog = projectAuthenticationMethodCatalogFromAuthEntry(projection);
    const methods = new Map(catalog.methods.map((method) => [method.id, method]));
    const authenticationActions = authenticationActionsFrom(projection.actions).flatMap((row): HomeAuthenticationAction[] => {
        const method = methods.get(normalizeAuthenticationProviderId(row.methodId));
        if (!method) return [];
        const action: ProjectedAuthenticationAction = { id: row.action, mode: row.mode };
        const execution = projectAuthenticationExecution(method, action);
        if (!execution) return [];
        // The auth-entry row is the only carrier of the Home's recommendation;
        // keep it with the native provision execution instead of dropping it.
        return [{
            method,
            action,
            execution: execution.kind === 'email_password'
                ? {
                    ...execution,
                    ...(row.recommendedProvisionMode ? { recommendedProvisionMode: row.recommendedProvisionMode } : {}),
                    ...(row.passwordReset ? { passwordReset: row.passwordReset } : {}),
                }
                : execution.kind === 'mtls' && row.recommendedProvisionMode
                    ? { ...execution, recommendedProvisionMode: row.recommendedProvisionMode }
                    : execution,
        }];
    });
    const keyedProvisionProviderIds = uniqueProviderIds(authenticationActions.flatMap(({ method, action }) => (
        !isNativeAuthenticationMethodId(method.id)
        && action.id === 'provision' && (action.mode === 'keyed' || action.mode === 'either')
            ? [method.id]
            : []
    )));
    const keylessLoginMethodIds = uniqueProviderIds(authenticationActions.flatMap(({ method, action }) => (
        (!isNativeAuthenticationMethodId(method.id) || method.id === 'mtls')
        && action.id === 'login' && (action.mode === 'keyless' || action.mode === 'either')
            ? [method.id]
            : []
    )));
    const automatic = projection.scope.kind === 'home' && projection.state === 'ready'
        ? projection.autoRedirect : null;
    const automaticAuthenticationAction = automatic ? authenticationActions.find(({ method, action }) =>
        method.id === automatic.methodId && action.id === automatic.action && action.mode === automatic.mode) : undefined;
    return {
        catalog,
        usesStructuredMethods: true,
        legacyEnabledSignupMethodIds: [],
        legacyEnabledLoginMethodIds: [],
        keyedProvisionProviderIds,
        configuredKeyedProvisionProviderIds: keyedProvisionProviderIds,
        keylessLoginMethodIds,
        configuredKeylessProviderIds: keylessLoginMethodIds.filter((id) => id !== 'mtls'),
        authenticationActions,
        ...(automaticAuthenticationAction ? { automaticAuthenticationAction } : {}),
    };
}

/**
 * Pure projection of the server's authentication-method capability. Ordinary Home consumers
 * retain the released signup/login fallback while stricter explicit-endpoint consumers can use
 * the configured/enabled structured projections without reinterpreting the wire payload.
 */
export function projectAuthenticationMethodCapabilities(
    features: FeaturesResponse | null,
): AuthenticationMethodCapabilities {
    const catalog = projectAuthenticationMethodCatalog(features ?? {});
    const usesStructuredMethods = catalog.provenance !== 'legacy';
    const legacyEnabledSignupMethodIds = uniqueProviderIds(
        (features?.capabilities?.auth?.signup?.methods ?? [])
            .filter((method) => method.enabled === true)
            .map((method) => method.id),
    );
    const legacyEnabledLoginMethodIds = uniqueProviderIds(
        (features?.capabilities?.auth?.login?.methods ?? [])
            .filter((method) => method.enabled === true)
            .map((method) => method.id),
    );

    const keyedProvisionProviderIds = usesStructuredMethods
        ? uniqueProviderIds(catalog.methods
            .filter((method) => !isNativeAuthenticationMethodId(method.id)
                && method.enabledActions.some((action) => action.id === 'provision' && (action.mode === 'keyed' || action.mode === 'either')))
            .map((method) => method.id))
        : legacyEnabledSignupMethodIds.filter((id) => id !== 'anonymous');

    const keylessLoginMethodIds = usesStructuredMethods
        ? uniqueProviderIds(catalog.methods
            .filter((method) => (!isNativeAuthenticationMethodId(method.id) || method.id === 'mtls')
                && method.enabledActions.some((action) => action.id === 'login' && (action.mode === 'keyless' || action.mode === 'either')))
            .map((method) => method.id))
        : legacyEnabledLoginMethodIds.filter((id) => id !== 'key_challenge');

    const oauthProviders = features?.capabilities?.oauth?.providers ?? {};
    const configuredKeyedProvisionProviderIds = usesStructuredMethods
        ? keyedProvisionProviderIds
        : keyedProvisionProviderIds.filter((id) => oauthProviders[id]?.configured === true);
    const configuredKeylessProviderIds = usesStructuredMethods
        ? keylessLoginMethodIds.filter((id) => id !== 'mtls')
        : keylessLoginMethodIds.filter((id) => id !== 'mtls' && oauthProviders[id]?.configured === true);
    const authenticationActions = catalog.methods.flatMap((method): HomeAuthenticationAction[] => {
        const methodId = normalizeAuthenticationProviderId(method.id);
        if (!usesStructuredMethods && !isNativeAuthenticationMethodId(methodId) && oauthProviders[methodId]?.configured !== true) return [];
        return method.enabledActions.flatMap((action): HomeAuthenticationAction[] => {
            const execution = projectAuthenticationExecution(method, action);
            return execution ? [{ method, action, execution }] : [];
        });
    });

    return {
        catalog,
        usesStructuredMethods,
        legacyEnabledSignupMethodIds,
        legacyEnabledLoginMethodIds,
        keyedProvisionProviderIds,
        configuredKeyedProvisionProviderIds,
        keylessLoginMethodIds,
        configuredKeylessProviderIds,
        authenticationActions,
    };
}
