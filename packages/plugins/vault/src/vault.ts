import { isPluginError } from '@happier-dev/plugin-sdk';
import type { PluginInvocationContext, PluginSecretSourceAcquisitionV1, PluginSecretSourceFailureV1, PluginSecretSourceFieldV1,
    PluginSecretSourceListRequestV1, PluginSecretSourceListResultV1, PluginSecretSourceRequestV1, PluginSecretSourceStoreRequestV1,
    PluginSecretSourceStoreResultV1, PluginSecretSourceVerifyRequestV1, PluginSecretSourceVerifyResultV1 } from '@happier-dev/plugin-sdk';
import { mapWithConcurrency } from '@happier-dev/plugin-sdk/async';

export const ADDRESS_SETTING = 'address';
export const NAMESPACE_SETTING = 'namespace';
export const TOKEN_SETTING = 'token';
/** Keeps browsing a large server from opening one connection per secret. */
const LIST_CONCURRENCY = 6;
/** The field a stored secret gets; Vault keeps named fields rather than one value. */
const STORED_FIELD = 'value';

type Failure = PluginSecretSourceFailureV1;
/** Carries the closed failure only; what the server said never leaves this file. */
class Refusal extends Error {
    constructor(readonly code: Failure['code'], readonly repair?: Failure['repair'], readonly status?: number) { super(code); }
}
type Vault = Readonly<{ signal: AbortSignal; namespace: string; send(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Record<string, unknown>> }>;
type Mount = Readonly<{ path: string; versioned: boolean }>;

function serverAddress(value: unknown): string | undefined {
    if (typeof value !== 'string' || !value.trim()) return undefined;
    try {
        const url = new URL(/^https?:\/\//i.test(value.trim()) ? value.trim() : `https://${value.trim()}`);
        return url.username || url.password || url.search || url.hash ? undefined : url.origin + url.pathname.replace(/\/+$/, '');
    } catch { return undefined; }
}

function refusalFor(status: number, body: string, write: boolean): Refusal {
    // Vault answers 403 both for a dead token and for a missing permission.
    if (status === 401 || (status === 403 && body.includes('invalid token'))) return new Refusal('authentication_required', 'configure', status);
    if (status === 403) return new Refusal('access_denied', 'configure', status);
    if (status === 404) return new Refusal('not_found', 'configure', status);
    if (status === 429) return new Refusal('rate_limited', 'retry', status);
    // A write behind a server error may have happened, so repeating it is not suggested.
    if (write) return new Refusal('acquisition_failed', undefined, status);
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

async function withVault<Result>(context: PluginInvocationContext, account: string, run: (vault: Vault) => Promise<Result>): Promise<Result | Failure> {
    const { signal, services } = context;
    try {
        const settings = services.settings.forScope({ kind: 'account' });
        const saved = (id: string) => settings.get(id, { signal }).catch((error: unknown) => { throw settingRefusal(error); });
        const address = serverAddress(await saved(ADDRESS_SETTING));
        // The token goes only to the server in the person's own settings; a shared reference can't name another one.
        if (address === undefined || serverAddress(account) !== address) throw new Refusal('source_unavailable', 'configure');
        const savedNamespace = await saved(NAMESPACE_SETTING);
        const namespace = typeof savedNamespace === 'string' ? savedNamespace.trim().replace(/^\/+|\/+$/g, '') : '';
        const token = await services.secrets.get(TOKEN_SETTING, { sourceKind: 'inline', signal })
            .catch((error: unknown) => { throw settingRefusal(error); });
        const headers = { 'x-vault-token': token.trim(),
            ...(namespace ? { 'x-vault-namespace': namespace } : {}) };
        return await run({ signal, namespace, async send(method, path, body) {
            const write = method === 'POST';
            const response = await services.http.request({ url: `${address}/v1/${path}`, method, redirect: 'error',
                headers: { ...headers, ...(write ? { 'content-type': 'application/json' } : {}) },
                ...(write ? { body: new TextEncoder().encode(JSON.stringify(body)) } : {}),
            }, { signal }).catch((error: unknown) => { throw transportRefusal(error, write); });
            const text = new TextDecoder().decode(response.body);
            if (response.status < 200 || response.status >= 300) throw refusalFor(response.status, text, write);
            return write ? {} : record(record(JSON.parse(text)).data);
        } });
    } catch (error) {
        if (signal.aborted) return { ok: false, code: 'cancelled' };
        if (!(error instanceof Refusal)) return { ok: false, code: 'acquisition_failed' };
        return { ok: false, code: error.code, ...(error.repair ? { repair: error.repair } : {}) };
    }
}

function record(value: unknown): Record<string, unknown> {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Refusal('acquisition_failed', 'retry');
    return value as Record<string, unknown>;
}

/** A path inside the server. Dot segments would reach another endpoint, such as the one that returns the token itself. */
function encodePath(path: string): string {
    const segments = path.split('/');
    if (segments.some(segment => segment === '' || segment === '.' || segment === '..')) throw new Refusal('not_found', 'configure');
    return segments.map(encodeURIComponent).join('/');
}

/**
 * A reference is `<mount>/<path>#<field>#<namespace>`, percent-encoded where a name holds a special character;
 * the namespace is empty for the server's own.
 */
function formatReference(vault: Vault, path: string, field: string): string {
    return `${encodePath(path)}#${encodeURIComponent(field)}#${encodeURIComponent(vault.namespace)}`;
}
/** The same path in another namespace is another secret, so a reference is read only in its own. One that names none can't be placed. */
function parseReference(vault: Vault, reference: string): Readonly<{ path: string; field: string }> {
    try {
        const [path, field, namespace, ...rest] = reference.split('#').map(decodeURIComponent);
        if (path && field && namespace === vault.namespace && rest.length === 0) return { path, field };
    } catch { /* Malformed encoding is a reference that names nothing. */ }
    throw new Refusal('not_found', 'configure');
}

function toMount(path: string, details: Record<string, unknown>): Mount {
    return { path: path.replace(/\/$/, ''), versioned: details.options !== null && details.options !== undefined && record(details.options).version === '2' };
}
/** Vault says which mount holds a path and whether it keeps versions; its own client asks the same way. */
async function findMount(vault: Vault, path: string): Promise<Mount> {
    const details = await vault.send('GET', `sys/internal/ui/mounts/${encodePath(path)}`);
    if (details.type !== 'kv' || typeof details.path !== 'string') throw new Refusal('not_found', 'configure');
    return toMount(details.path, details);
}
function kvPath(mount: Mount, area: 'data' | 'metadata', path: string): string {
    return [encodePath(mount.path), ...(mount.versioned ? [area] : []), path && encodePath(path)].join('/');
}
async function readFields(vault: Vault, mount: Mount, item: string): Promise<Record<string, unknown>> {
    const data = await vault.send('GET', kvPath(mount, 'data', item));
    return mount.versioned ? record(data.data) : data;
}

/** What the token may not see is left out of a listing and remembered in `denied`. Vault answers 404 for an empty folder. */
async function visible<Value>(read: Promise<Value>, otherwise: Value, denied: Refusal[]): Promise<Value> {
    try { return await read; }
    catch (error) {
        if (!(error instanceof Refusal) || (error.code !== 'access_denied' && error.code !== 'not_found')) throw error;
        if (error.code === 'access_denied') denied.push(error);
        return otherwise;
    }
}

async function listItems(vault: Vault, mount: Mount, denied: Refusal[]): Promise<readonly string[]> {
    const items: string[] = [];
    for (let folders = ['']; folders.length > 0;) {
        const paths = (await mapWithConcurrency(folders, LIST_CONCURRENCY, async folder => {
            const listed = await visible(vault.send('GET', `${kvPath(mount, 'metadata', folder.replace(/\/$/, ''))}?list=true`), { keys: [] }, denied);
            return Array.isArray(listed.keys) ? listed.keys.map(key => `${folder}${String(key)}`) : [];
        }, { signal: vault.signal })).flat();
        items.push(...paths.filter(path => !path.endsWith('/')));
        folders = paths.filter(path => path.endsWith('/'));
    }
    return items;
}

export function acquireVaultField(input: PluginSecretSourceRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceAcquisitionV1> {
    return withVault(context, input.account, async vault => {
        const { path, field } = parseReference(vault, input.reference);
        const mount = await findMount(vault, path);
        if (!path.startsWith(`${mount.path}/`)) throw new Refusal('not_found', 'configure');
        const fields = await readFields(vault, mount, path.slice(mount.path.length + 1));
        const value = Object.hasOwn(fields, field) ? fields[field] : undefined;
        if (value === undefined || value === null) throw new Refusal('not_found', 'configure');
        return { ok: true, value: typeof value === 'string' ? value : JSON.stringify(value) };
    });
}

/**
 * Reads each secret to learn its field names; only the names leave this function. KV version 2 also has a names-only
 * endpoint (`subkeys`), but it needs a permission of its own that ordinary read policies don't grant, and version 1 has none.
 */
export function listVaultFields(input: PluginSecretSourceListRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceListResultV1> {
    return withVault(context, input.account, async vault => {
        const mounts = Object.entries(record((await vault.send('GET', 'sys/internal/ui/mounts')).secret))
            .map(([path, details]) => ({ path, details: record(details) })).filter(({ details }) => details.type === 'kv')
            .map(({ path, details }) => toMount(path, details)).filter(mount => !input.vaultId || mount.path === input.vaultId);
        const vaults = mounts.map(mount => ({ id: mount.path, name: mount.path }));
        if (input.vaultsOnly) return { ok: true, vaults, fields: [] };
        const fields: PluginSecretSourceFieldV1[] = [];
        const denied: Refusal[] = [];
        for (const mount of mounts) {
            const items = input.itemId ? [input.itemId] : await listItems(vault, mount, denied);
            fields.push(...(await mapWithConcurrency(items, LIST_CONCURRENCY, async item => {
                // A field without a name or a value can't be linked, and must not cost the others their place in the list.
                const names = Object.entries(await visible(readFields(vault, mount, item), {}, denied))
                    .flatMap(([name, value]) => name && value !== null ? [name] : []);
                return names.map(name => ({ account: input.account, reference: formatReference(vault, `${mount.path}/${item}`, name),
                    vault: { id: mount.path, name: mount.path }, item: { id: item, title: item }, field: { id: name, title: name, kind: 'secret' } }));
            }, { signal: vault.signal })).flat());
        }
        // Nothing readable at all is missing access, not an empty vault.
        if (fields.length === 0 && denied[0]) throw denied[0];
        return { ok: true, vaults, fields };
    });
}

export function storeVaultField(input: PluginSecretSourceStoreRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceStoreResultV1> {
    return withVault(context, input.account, async vault => {
        const mount = await findMount(vault, input.vaultId);
        const name = input.title.trim().replace(/\/|^\.{1,2}$/g, '-') || STORED_FIELD;
        const store = async (item: string): Promise<boolean> => {
            const fields = { [STORED_FIELD]: input.value };
            // Without versions Vault replaces silently, so look first; with versions it refuses an existing name itself.
            // The look also refuses a token that could write here but never read the secret back.
            if (!mount.versioned) {
                try { await readFields(vault, mount, item); return false; }
                catch (error) { if (!(error instanceof Refusal && error.code === 'not_found')) throw error; }
            }
            try { await vault.send('POST', kvPath(mount, 'data', item), mount.versioned ? { options: { cas: 0 }, data: fields } : fields); }
            catch (error) {
                if (mount.versioned && error instanceof Refusal && error.status === 400) return false;
                throw error;
            }
            return true;
        };
        const ownName = `${name}-${crypto.randomUUID().slice(0, 8)}`;
        // Without versions two people can look at the same free name at once, so a new secret there always gets a name of its own.
        for (const item of mount.versioned ? [name, ownName] : [ownName]) {
            if (await store(item)) return { ok: true, account: input.account, reference: formatReference(vault, `${mount.path}/${item}`, STORED_FIELD) };
        }
        throw new Refusal('acquisition_failed');
    });
}

/** One metadata request; no secret is read. */
export function verifyVaultConnection(input: PluginSecretSourceVerifyRequestV1, context: PluginInvocationContext): Promise<PluginSecretSourceVerifyResultV1> {
    return withVault(context, input.account, async vault => {
        const path = input.reference === undefined ? input.vaultId : parseReference(vault, input.reference).path;
        if (path === undefined) await vault.send('GET', 'auth/token/lookup-self');
        else await findMount(vault, path);
        return { ok: true, scope: path === undefined ? 'account' : 'vault' };
    });
}
