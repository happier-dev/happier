import type { DeploymentTargetOwnedVariableV1, DeploymentTargetVariablesSyncInputV1, DeploymentTargetVariablesSyncResultV1,
    DeploymentTargetVariableMetadataV1 } from '@happier-dev/plugin-sdk/deployment-targets';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { encodeTelemetryAuthorizationHeaderV1 } from './telemetry.js';

type SyncInput = Pick<DeploymentTargetVariablesSyncInputV1, 'owned' | 'desiredRevision' | 'set' | 'remove' | 'keepTheirs' | 'useOurs'>;
type SyncResult = DeploymentTargetVariablesSyncResultV1;
type FailureCode = SyncResult['failures'][number]['code'];
type Binding = SyncInput['set'][number];
type VariableWrite = { key: string; value: string; secret: boolean };
type ReviewedBinding =
    | { kind: 'write'; entry: VariableWrite }
    | { kind: 'unsupported_source'; key: string }
    | { kind: 'invalid' | 'custody_refused'; key: string; code: FailureCode };

type VariableMaterializationContext = Readonly<{
    signal: AbortSignal;
    services: Readonly<{
        secrets?: Readonly<{
            readSavedSecret(ref: string, options: { resourceRevision?: number; signal: AbortSignal }): Promise<string>;
        }>;
    }>;
}>;

export type DeploymentTargetObservedVariableV1 = Readonly<Pick<DeploymentTargetVariableMetadataV1,
    'key' | 'providerId' | 'providerRevision' | 'secret'>>;

type VariableObservation<T> = Readonly<{
    snapshot: T;
    variables: readonly DeploymentTargetObservedVariableV1[];
    opaqueKeys?: ReadonlySet<string>;
}>;

function groupObservations(observed: readonly DeploymentTargetObservedVariableV1[]) {
    const byKey = new Map<string, DeploymentTargetObservedVariableV1[]>();
    for (const row of observed) {
        const matches = byKey.get(row.key);
        if (matches) matches.push(row);
        else byKey.set(row.key, [row]);
    }
    return byKey;
}

function variableDrift(row: DeploymentTargetObservedVariableV1, retained: DeploymentTargetOwnedVariableV1 | undefined) {
    if (retained?.providerId !== row.providerId || retained.providerRevision === undefined || row.providerRevision === undefined) return 'unknown';
    return row.providerRevision === retained.providerRevision ? 'current' : 'changed';
}

function presentVariable(row: DeploymentTargetObservedVariableV1, retained: DeploymentTargetOwnedVariableV1 | undefined):
    DeploymentTargetVariableMetadataV1 {
    const { key, providerId, providerRevision, secret } = row;
    return { key, providerId, secret, ...(providerRevision === undefined ? {} : { providerRevision }),
        present: true, owned: retained?.providerId === providerId, drift: variableDrift(row, retained) };
}

function missingVariable({ key, providerId }: DeploymentTargetOwnedVariableV1): DeploymentTargetVariableMetadataV1 {
    return { key, providerId, present: false, secret: true, owned: true, drift: 'changed' };
}

function projectVariables(observed: ReadonlyMap<string, readonly DeploymentTargetObservedVariableV1[]>,
    owned: ReadonlyMap<string, DeploymentTargetOwnedVariableV1>): DeploymentTargetVariableMetadataV1[] {
    const variables: DeploymentTargetVariableMetadataV1[] = [];
    for (const [key, [row]] of observed) {
        if (!row) continue;
        variables.push(presentVariable(row, owned.get(key)));
    }
    for (const [key, retained] of owned) {
        if (observed.has(key)) continue;
        variables.push(missingVariable(retained));
    }
    return variables;
}

export function projectDeploymentTargetVariablesV1(observed: readonly DeploymentTargetObservedVariableV1[],
    retained: readonly DeploymentTargetOwnedVariableV1[], { distinctRows = false } = {}): DeploymentTargetVariableMetadataV1[] {
    const rows = groupObservations(observed);
    const owned = new Map(retained.map(value => [value.key, value]));
    if (!distinctRows) return projectVariables(rows, owned);
    // Vercel can list several independently scoped native rows with the same name.
    return [...observed.map(row => presentVariable(row, owned.get(row.key))),
        ...retained.filter(row => !rows.get(row.key)?.some(observed => observed.providerId === row.providerId)).map(missingVariable)];
}

function sameDelivery(left: Binding, right: Binding) {
    if (left.valueFormat !== right.valueFormat) return false;
    const a = left.source;
    const b = right.source;
    if (a.kind === 'value' && b.kind === 'value') return a.value === b.value;
    if (a.kind === 'secret' && b.kind === 'secret') return a.ref === b.ref && a.resourceRevision === b.resourceRevision;
    return JSON.stringify(a) === JSON.stringify(b);
}

export function isDeploymentVariableCustodyRefusalV1(code: string): code is
    'secret_use_client_required' | 'secret_missing' | 'plugin_secret_custody_unavailable' {
    return code === 'secret_use_client_required' || code === 'secret_missing' || code === 'plugin_secret_custody_unavailable';
}

export async function openDeploymentVariableSecretV1(source: Extract<Binding['source'], { kind: 'secret' }>,
    context: VariableMaterializationContext) {
    if (!context.services.secrets) return { ok: false as const, code: 'secret_use_client_required' as const };
    try {
        // The invocation service records redaction before supplying the exact Saved Secret revision.
        const value = await context.services.secrets.readSavedSecret(source.ref,
            { resourceRevision: source.resourceRevision, signal: context.signal });
        return { ok: true as const, value };
    } catch (error) {
        if (context.signal.aborted) throw error;
        const code = isPluginError(error) && isDeploymentVariableCustodyRefusalV1(error.code)
            ? error.code : 'plugin_secret_custody_unavailable';
        return { ok: false as const, code };
    }
}

export function retainDeploymentVariableOwnershipV1(input: Pick<SyncInput, 'owned' | 'keepTheirs'>) {
    const keep = new Set(input.keepTheirs);
    return input.owned.filter(row => !keep.has(row.key));
}

async function materializeBinding(binding: Binding, context: VariableMaterializationContext): Promise<ReviewedBinding> {
    const { name: key, source } = binding;
    let value: string;
    if (source.kind === 'value') value = source.value;
    else if (source.kind === 'secret') {
        const opened = await openDeploymentVariableSecretV1(source, context);
        if (!opened.ok) return { kind: 'custody_refused', key, code: opened.code };
        value = opened.value;
    } else return { kind: 'unsupported_source', key };
    return { kind: 'write', entry: { key, secret: source.kind === 'secret',
        value: binding.valueFormat === 'otelAuthorizationHeader' ? encodeTelemetryAuthorizationHeaderV1(value) : value } };
}

/** Resolve custody before observing provider state. Only acknowledged effects update retained ownership. */
export async function createDeploymentTargetVariableSyncV1<T>(
    input: SyncInput,
    context: VariableMaterializationContext,
    observe: () => Promise<VariableObservation<T>>,
    { unsupportedSetKeys }: { unsupportedSetKeys?: ReadonlySet<string> } = {},
) {
    const keep = new Set(input.keepTheirs);
    const owned = new Map(retainDeploymentVariableOwnershipV1(input).map(row => [row.key, row]));
    const desired = new Map<string, Binding>();
    const conflicts = new Set<string>();
    for (const binding of input.set) {
        const previous = desired.get(binding.name);
        if (previous && !sameDelivery(previous, binding)) conflicts.add(binding.name);
        desired.set(binding.name, binding);
    }

    const reviewed = await Promise.all([...desired].filter(([key]) => !keep.has(key))
        .map(async ([key, binding]): Promise<ReviewedBinding> => {
            if (conflicts.has(key)) return { kind: 'invalid', key, code: 'deployment_conflict' };
            if (unsupportedSetKeys?.has(key)) return { kind: 'invalid', key, code: 'deployment_content_unavailable' };
            return materializeBinding(binding, context);
        }));
    const custodyFailures = reviewed.flatMap(binding => binding.kind === 'custody_refused'
        ? [{ key: binding.key, code: binding.code }] : []);
    if (custodyFailures.length) {
        const result: SyncResult = { v: 1, owned: [...owned.values()], variables: [], failures: custodyFailures };
        return { kind: 'custody_refused' as const, result };
    }

    const { snapshot, variables, opaqueKeys } = await observe();
    const rows = groupObservations(variables);
    const overwrite = new Set(input.useOurs);
    const failures: SyncResult['failures'] = [];
    function fail(key: string, code: FailureCode) { failures.push({ key, code }); }

    const set: VariableWrite[] = [];
    for (const binding of reviewed) {
        const key = binding.kind === 'write' ? binding.entry.key : binding.key;
        if (binding.kind === 'invalid' || binding.kind === 'custody_refused') {
            fail(key, binding.code);
            continue;
        }
        const current = rows.get(key)?.[0];
        const retained = owned.get(key);
        if ((!current && opaqueKeys?.has(key)) || (current && !overwrite.has(key)
            && (current.providerId !== retained?.providerId || variableDrift(current, retained) === 'changed'))) {
            fail(key, 'deployment_conflict');
        } else if (binding.kind === 'write') set.push(binding.entry);
        else fail(key, 'deployment_content_unavailable');
    }

    const remove: DeploymentTargetObservedVariableV1[] = [];
    for (const key of new Set(input.remove)) {
        const retained = owned.get(key);
        if (!retained || desired.has(key)) continue;
        const current = rows.get(key)?.find(row => row.providerId === retained.providerId);
        if (!current) owned.delete(key);
        else if (variableDrift(current, retained) === 'changed' && !overwrite.has(key)) fail(key, 'deployment_conflict');
        else remove.push(current);
    }

    function acknowledgeSet(row: DeploymentTargetObservedVariableV1) {
        const { key, providerId, providerRevision } = row;
        owned.set(key, { key, providerId, desiredRevision: input.desiredRevision,
            ...(providerRevision === undefined ? {} : { providerRevision }) });
        rows.set(key, [row, ...(rows.get(key) ?? []).filter(other => other.providerId !== providerId)]);
    }

    function acknowledgeRemove(key: string) {
        const retained = owned.get(key);
        if (!retained) return;
        owned.delete(key);
        const remaining = rows.get(key)?.filter(row => row.providerId !== retained.providerId);
        if (remaining?.length) rows.set(key, remaining);
        else rows.delete(key);
    }

    function result(latest?: readonly DeploymentTargetObservedVariableV1[]): SyncResult {
        return { v: 1, variables: projectVariables(latest ? groupObservations(latest) : rows, owned),
            owned: [...owned.values()], failures };
    }
    return { kind: 'ready' as const, snapshot, set, remove, acknowledgeSet, acknowledgeRemove, fail, result };
}
