import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentSecretBindingSourceV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { applyDeploymentServiceDefinitionEditV1, DeploymentEnvironmentContentPatchV1Schema } from '@happier-dev/protocol/deployments/deploymentEnvironmentContentPatchV1';
import type { DeploymentEnvironmentUpdateInputV1 } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { isRecord } from '@happier-dev/protocol/common/records';
import { isMap, parseDocument } from 'yaml';
import { storedComposeDocumentText } from './storedComposeDocumentText';

export type DatabaseMoveCutoverSelection = Readonly<{
    sourceService: string; destinationEnvironmentId: string; exportKey: string;
    username: string; database: string; password: DeploymentSecretBindingSourceV1;
}>;
type Unavailable = Readonly<{ kind: 'unavailable';
    reason: 'repository_definition' | 'non_machine_rewritable_dsn' | 'no_connected_services'; variable?: string }>;
type EnvironmentPatch = NonNullable<DeploymentEnvironmentUpdateInputV1['patch']>;
type CutoverBindings = NonNullable<EnvironmentPatch['bindings']>;
type CutoverPatch = Readonly<{ definition: Extract<EnvironmentPatch['definition'], { from: 'compose' }>;
    bindings: Omit<CutoverBindings, 'set'> & {
        set: Array<Extract<NonNullable<CutoverBindings['set']>[number], { purpose: 'variable' }>>;
    } }>;
export type DatabaseMoveCutoverPreparation = Unavailable | Readonly<{ kind: 'ready'; patch: CutoverPatch }>;

/** Authors the reviewed Connect patch; the Workflow gates its application on verified restore and health. */
export async function authorDatabaseMoveCutoverPatch(content: DeploymentEnvironmentContentV1,
    selection: DatabaseMoveCutoverSelection): Promise<DatabaseMoveCutoverPreparation> {
    const definition = content.definition;
    if (definition.kind !== 'stored') return { kind: 'unavailable', reason: 'repository_definition' } satisfies Unavailable;
    const unavailable = (variable: string): Unavailable => ({ kind: 'unavailable', reason: 'non_machine_rewritable_dsn', variable });
    const document = parseDocument(definition.document, { merge: true });
    const services = document.get('services', true);
    if (document.errors.length || !isMap(services) || !services.has(selection.sourceService)) return unavailable('DATABASE_URL');
    let effectiveServices: unknown;
    try {
        effectiveServices = document.toJS()?.services;
    } catch {
        return unavailable('DATABASE_URL');
    }
    if (!isRecord(effectiveServices)) return unavailable('DATABASE_URL');
    const variableNames = ['DB_MOVE_HOST', 'DB_MOVE_PORT', 'DB_MOVE_PASSWORD'] as const;
    const occupied = content.bindings.find(binding => binding.purpose === 'variable' && binding.phase === 'runtime'
        && variableNames.some(name => binding.name === name));
    if (occupied?.purpose === 'variable') return unavailable(occupied.name);
    const edits = new Map<string, Record<string, string>>();
    let refusal: Unavailable | undefined;
    const rewrite = (name: string, value: unknown): unknown => {
        let parsed: URL | undefined;
        if (typeof value === 'string') {
            try { parsed = new URL(value); } catch { /* An opaque connection variable needs a person to edit it. */ }
        }
        const local = parsed?.hostname === selection.sourceService;
        const postgres = parsed && ['postgres:', 'postgresql:'].includes(parsed.protocol);
        if (parsed && !local && !(postgres && parsed.hostname.includes('$'))) return value;
        const hostVariable = name === 'PGHOST' || name === 'HOST' || /_HOST(?:NAME)?$/u.test(name);
        const unresolvedLocalDsn = typeof value === 'string'
            && (value.includes(`@${selection.sourceService}:`) || value.includes(`@${selection.sourceService}/`));
        if (hostVariable && value === selection.sourceService || !parsed && unresolvedLocalDsn) {
            refusal = unavailable(name);
            return value;
        }
        if (!local && name !== 'DATABASE_URL' && name !== 'DIRECT_URL') return value;
        if (!local || !parsed || !postgres) {
            refusal = unavailable(name);
            return value;
        }
        return `${parsed.protocol}//${encodeURIComponent(selection.username)}:\${DB_MOVE_PASSWORD}@\${DB_MOVE_HOST}:\${DB_MOVE_PORT}/${encodeURIComponent(selection.database)}${parsed.search}${parsed.hash}`;
    };
    for (const [serviceName, effectiveService] of Object.entries(effectiveServices)) {
        if (serviceName === selection.sourceService || !isRecord(effectiveService)) continue;
        const { environment, depends_on: dependencies } = effectiveService;
        const entries: [string, unknown][] = Array.isArray(environment) ? environment.flatMap<[string, unknown]>(entry => {
            if (typeof entry !== 'string') return [];
            const separator = entry.indexOf('=');
            return [separator < 0 ? [entry, undefined] : [entry.slice(0, separator), entry.slice(separator + 1)]];
        }) : isRecord(environment) ? Object.entries(environment) : [];
        const changes = Object.fromEntries(entries.flatMap<[string, string]>(([name, value]) => {
            const next = rewrite(name, value);
            return typeof next === 'string' && next !== value ? [[name, next]] : [];
        }));
        if (refusal) return refusal;
        const remainingDependencies = Array.isArray(dependencies) && dependencies.includes(selection.sourceService)
            ? dependencies.filter(name => name !== selection.sourceService)
            : isRecord(dependencies) && Object.hasOwn(dependencies, selection.sourceService)
                ? Object.fromEntries(Object.entries(dependencies).filter(([name]) => name !== selection.sourceService))
                : null;
        const changesEnvironment = Object.keys(changes).length > 0;
        if (!changesEnvironment && !remainingDependencies) continue;
        const service = services.get(serviceName, true);
        if (!isMap(service)) return unavailable('DATABASE_URL');
        if (changesEnvironment) {
            // Give the existing service editor the inherited environment before it applies local overrides.
            if (!service.has('environment')) service.set('environment', document.createNode(environment));
            edits.set(serviceName, changes);
        }
        if (remainingDependencies) {
            // An explicit empty dependency list also masks any inherited dependency.
            service.set('depends_on', document.createNode(remainingDependencies));
        }
    }
    if (!edits.size) return { kind: 'unavailable', reason: 'no_connected_services' };
    services.delete(selection.sourceService);
    let nextDocument = storedComposeDocumentText(document);
    for (const [service, environment] of edits) {
        try {
            const edited = await applyDeploymentServiceDefinitionEditV1(nextDocument,
                { service, change: { kind: 'composeService', environment } });
            if (!edited.ok) return unavailable('DATABASE_URL');
            nextDocument = edited.document;
        } catch {
            return unavailable('DATABASE_URL');
        }
    }
    try {
        // Removing the source service or its dependency list can otherwise leave dangling aliases.
        parseDocument(nextDocument, { merge: true }).toJS();
    } catch {
        return unavailable('DATABASE_URL');
    }
    const reference = { kind: 'reference' as const, environmentId: selection.destinationEnvironmentId,
        export: selection.exportKey, via: 'auto' as const };
    const patch = {
        definition: { from: 'compose' as const, document: nextDocument, profiles: definition.profiles,
            services: definition.services.filter(service => service !== selection.sourceService),
            ...(definition.primaryService && definition.primaryService !== selection.sourceService ? { primaryService: definition.primaryService } : {}),
            ...(definition.publicFiles ? { publicFiles: definition.publicFiles } : {}) },
        bindings: { set: [
            { purpose: 'variable' as const, phase: 'runtime' as const, name: variableNames[0], source: { ...reference, component: 'host' as const } },
            { purpose: 'variable' as const, phase: 'runtime' as const, name: variableNames[1], source: { ...reference, component: 'port' as const } },
            { purpose: 'variable' as const, phase: 'runtime' as const, name: variableNames[2], source: selection.password },
        ], remove: [] },
    };
    DeploymentEnvironmentContentPatchV1Schema.parse(patch);
    return { kind: 'ready' as const, patch };
}
