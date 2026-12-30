import { isPluginError } from '@happier-dev/plugin-sdk';
import type { PluginInvocationContext, PluginSecretSourceAcquisitionV1, PluginSecretSourceFailureV1, PluginSecretSourceFieldV1,
    PluginSecretSourceListRequestV1, PluginSecretSourceListResultV1, PluginSecretSourceRequestV1, PluginSecretSourceStoreRequestV1,
    PluginSecretSourceStoreResultV1, PluginSecretSourceVerifyRequestV1, PluginSecretSourceVerifyResultV1 } from '@happier-dev/plugin-sdk';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';

export const ADDRESS_SETTING = 'address';
export const CLIENT_ID_SETTING = 'client-id';
export const CLIENT_SECRET_SETTING = 'client-secret';
/** Keeps browsing many projects from opening one connection per environment at once. */
const LIST_CONCURRENCY = 6;

type Failure = PluginSecretSourceFailureV1;
/** Carries the closed failure only; what the server said never leaves this file. */
class Refusal extends Error {
    constructor(readonly code: Failure['code'], readonly repair?: Failure['repair'], readonly status?: number) { super(code); }
}
type Infisical = Readonly<{ signal: AbortSignal;
    read(path: string, query?: Readonly<Record<string, string>>): Promise<Record<string, unknown>>;
    create(path: string, body: unknown): Promise<Record<string, unknown>> }>;
/** What the App calls a vault is one environment of one project. */
type Environment = Readonly<{ projectId: string; environment: string }>;

function serverAddress(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    try {
        const url = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
        return url.username || url.password || url.search || url.hash ? undefined : url.origin + url.pathname.replace(/\/+$/, '');
    } catch { return undefined; }
}

function refusalFor(status: number, creates: boolean): Refusal {
    if (status === 401) return new Refusal('authentication_required', 'configure', status);
    if (status === 403) return new Refusal('access_denied', 'configure', status);
    if (status === 404) return new Refusal('not_found', 'configure', status);
    if (status === 429) return new Refusal('rate_limited', 'retry', status);
    // A secret behind a server error may have been created, so repeating it is not suggested.
    if (creates) return new Refusal('acquisition_failed', undefined, status);
    return status >= 500 ? new Refusal('source_unavailable', 'retry', status) : new Refusal('acquisition_failed', 'retry', status);
}

/** Why the host couldn't give a setting. Only a sign-in nobody chose is a sign-in problem; the rest is worth a retry unless the host says no. */
function settingRefusal(error: unknown): Refusal {
    if (isPluginError(error) && error.code === 'plugin_secret_missing') return new Refusal('authentication_required', 'configure');
    return new Refusal('source_unavailable', isPluginError(error) && !error.retryable ? 'configure' : 'retry');
}
/** No answer came. A redirect the host refused stays refused until the saved address changes. */
function transportRefusal(error: unknown, write: boolean): Refusal {
    if (isPluginError(error) && error.code === 'plugin_fetch_redirect_refused') return new Refusal('source_unavailable', 'configure');
    return write ? new Refusal('acquisition_failed') : new Refusal('source_unavailable', 'retry');
}

async function withInfisical<Result>(context: PluginInvocationContext, account: string, run: (infisical: Infisical) => Promise<Result>): Promise<Result | Failure> {
    const { signal, services } = context;
    try {
        const settings = services.settings.forScope({ kind: 'account' });
        const saved = (id: string) => settings.get(id, { signal }).catch((error: unknown) => { throw settingRefusal(error); });
        const address = serverAddress(await saved(ADDRESS_SETTING));
        // The sign-in goes only to the server in the person's own settings; a shared reference can't name another one.
        if (address === undefined || serverAddress(account) !== address) throw new Refusal('source_unavailable', 'configure');
        const send = async (path: string, options: Readonly<{ token?: string; body?: unknown; creates?: boolean }>) => {
            const response = await services.http.request({ url: address + path, method: options.body === undefined ? 'GET' : 'POST', redirect: 'error',
                headers: { ...(options.token === undefined ? {} : { authorization: `Bearer ${options.token}` }),
                    ...(options.body === undefined ? {} : { 'content-type': 'application/json' }) },
                ...(options.body === undefined ? {} : { body: new TextEncoder().encode(JSON.stringify(options.body)) }),
            }, { signal }).catch((error: unknown) => { throw transportRefusal(error, options.creates === true); });
            if (response.status < 200 || response.status >= 300) throw refusalFor(response.status, options.creates === true);
            return record(JSON.parse(new TextDecoder().decode(response.body)));
        };
        const clientId = await saved(CLIENT_ID_SETTING);
        const clientSecret = await services.secrets.get(CLIENT_SECRET_SETTING, { sourceKind: 'inline', signal })
            .catch((error: unknown) => { throw settingRefusal(error); });
        if (typeof clientId !== 'string' || !clientId.trim()) throw new Refusal('authentication_required', 'configure');
        const token = text((await send('/api/v1/auth/universal-auth/login', { body: { clientId: clientId.trim(), clientSecret: clientSecret.trim() } })).accessToken);
        return await run({ signal,
            read: (path, query) => send(query ? `${path}?${new URLSearchParams(query)}` : path, { token }),
            create: (path, body) => send(path, { token, body, creates: true }) });
    } catch (error) {
        if (signal.aborted) return { ok: false, code: 'cancelled' };
        if (!(error instanceof Refusal)) return { ok: false, code: 'acquisition_failed' };
        return { ok: false, code: error.code, ...(error.repair ? { repair: error.repair } : {}) };
    }
}

function record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Refusal('acquisition_failed');
    return value as Record<string, unknown>;
}
function records(value: unknown): readonly Record<string, unknown>[] {
    if (!Array.isArray(value)) throw new Refusal('acquisition_failed');
    return value.map(record);
}
function text(value: unknown): string {
    if (typeof value !== 'string') throw new Refusal('acquisition_failed');
    return value;
}

/** A reference is `<project id>/<environment>/<folder…>/<name>`, percent-encoded where a name holds a special character. */
function parseSegments(value: string): readonly string[] {
    let segments: readonly string[];
    try { segments = value.split('/').map(decodeURIComponent); }
    catch { throw new Refusal('not_found', 'configure'); }
    // Dot segments would reach another endpoint of the server.
    if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) throw new Refusal('not_found', 'configure');
    return segments;
}
function parseEnvironment(value: string): Environment & Readonly<{ rest: readonly string[] }> {
    const [projectId, environment, ...rest] = parseSegments(value);
    if (!projectId || !environment) throw new Refusal('not_found', 'configure');
    return { projectId, environment, rest };
}
const formatSegments = (segments: readonly string[]) => segments.map(encodeURIComponent).join('/');

/** Names only: the server is asked to withhold every value. */
function readSecretNames(infisical: Infisical, { projectId, environment }: Environment, recursive: boolean) {
    return infisical.read('/api/v4/secrets', { projectId, environment, secretPath: '/', recursive: String(recursive),
        viewSecretValue: 'false', includeImports: 'false' });
}

export function acquireInfisicalSecret(input: PluginSecretSourceRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceAcquisitionV1> {
    return withInfisical(context, input.account, async infisical => {
        const { projectId, environment, rest } = parseEnvironment(input.reference);
        const name = rest.at(-1);
        if (name === undefined) throw new Refusal('not_found', 'configure');
        const secret = record((await infisical.read(`/api/v4/secrets/${encodeURIComponent(name)}`,
            { projectId, environment, secretPath: `/${rest.slice(0, -1).join('/')}` })).secret);
        // An identity that may only see names gets a placeholder text in place of the value.
        if (secret.secretValueHidden === true) throw new Refusal('access_denied', 'configure');
        return { ok: true, value: text(secret.secretValue) };
    });
}

export function listInfisicalSecrets(input: PluginSecretSourceListRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceListResultV1> {
    return withInfisical(context, input.account, async infisical => {
        const environments = records((await infisical.read('/api/v1/projects')).projects).flatMap(project =>
            records(project.environments).map(environment => {
                const [projectId, slug] = [text(project.id), text(environment.slug)];
                return { projectId, environment: slug, vault: { id: formatSegments([projectId, slug]), name: `${text(project.name)} / ${text(environment.name)}` } };
            })).filter(({ vault }) => !input.vaultId || vault.id === input.vaultId);
        const vaults = environments.map(({ vault }) => vault);
        if (input.vaultsOnly) return { ok: true, vaults, fields: [] };
        const denied: Refusal[] = [];
        const fields = (await mapWithConcurrency(environments, LIST_CONCURRENCY, async (environment): Promise<PluginSecretSourceFieldV1[]> => {
            let secrets: readonly Record<string, unknown>[];
            try { secrets = records((await readSecretNames(infisical, environment, true)).secrets); }
            catch (error) {
                // What the identity may not see is left out of a listing.
                if (!(error instanceof Refusal && error.code === 'access_denied')) throw error;
                denied.push(error);
                return [];
            }
            return secrets.map(secret => {
                const segments = [...text(secret.secretPath).split('/').filter(Boolean), text(secret.secretKey)];
                const item = segments.join('/');
                return { account: input.account, reference: `${environment.vault.id}/${formatSegments(segments)}`, vault: environment.vault,
                    item: { id: item, title: item }, field: { id: 'value', title: item, kind: 'secret' } };
            }).filter(({ item }) => !input.itemId || item.id === input.itemId);
        }, { signal: infisical.signal })).flat();
        // Nothing readable at all is missing access, not an empty vault.
        if (fields.length === 0 && denied[0]) throw denied[0];
        return { ok: true, vaults, fields };
    });
}

export function storeInfisicalSecret(input: PluginSecretSourceStoreRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceStoreResultV1> {
    return withInfisical(context, input.account, async infisical => {
        const { projectId, environment } = parseEnvironment(input.vaultId);
        // Infisical refuses slashes and colons in a name.
        const title = input.title.trim().replace(/[/:]|^\.{1,2}$/g, '-') || 'secret';
        for (const name of [title, `${title}-${crypto.randomUUID().slice(0, 8)}`]) {
            try {
                // Without `secret` the project keeps the change for somebody's approval, so there is nothing to link yet.
                record((await infisical.create(`/api/v4/secrets/${encodeURIComponent(name)}`,
                    { projectId, environment, secretPath: '/', secretValue: input.value })).secret);
                return { ok: true, account: input.account, reference: formatSegments([projectId, environment, name]) };
            } catch (error) {
                // Infisical answers 400 for a name that is taken; it never replaces that secret.
                if (!(error instanceof Refusal && error.status === 400) || name !== title) throw error;
            }
        }
        throw new Refusal('acquisition_failed');
    });
}

/** Signing in proves the account; listing names proves the environment. No secret is read. */
export function verifyInfisicalConnection(input: PluginSecretSourceVerifyRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceVerifyResultV1> {
    return withInfisical(context, input.account, async infisical => {
        const target = input.reference ?? input.vaultId;
        if (target !== undefined) await readSecretNames(infisical, parseEnvironment(target), false);
        return { ok: true, scope: target === undefined ? 'account' : 'vault' };
    });
}
