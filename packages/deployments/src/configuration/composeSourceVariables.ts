import { composeInterpolationReferences } from '@happier-dev/protocol/deployments/composeInterpolationV1';
import { composeEnvironmentEntriesV1 } from '@happier-dev/protocol/deployments/composeEnvironmentV1';

export { composeInterpolationReferences };

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

export type ComposeSourceVariables = Readonly<{
    /** Names the Compose file reads or passes on; null when an env file may read others, which no model shows. */
    used: readonly string[] | null;
    /** The used names it gives no default. */
    withoutDefault: readonly string[];
}>;

/**
 * Names a Compose model takes from its environment before interpolation. Values never leave this projection.
 * Extension fragments are expanded where they are used; their unused definitions are not inputs to the launch.
 * The Machine's deploy review and the App's Variables page both read them here.
 */
export function composeSourceVariables(model: Readonly<Record<string, unknown>>): ComposeSourceVariables {
    const used = new Set<string>();
    const withoutDefault = new Set<string>();
    const visit = (entry: unknown): void => {
        if (typeof entry === 'string') {
            for (const { name, optional } of composeInterpolationReferences(entry)) {
                used.add(name);
                if (!optional) withoutDefault.add(name);
            }
        } else if (Array.isArray(entry)) {
            for (const child of entry) visit(child);
        } else if (entry && typeof entry === 'object') {
            for (const child of Object.values(entry)) visit(child);
        }
    };
    visit(Object.fromEntries(Object.entries(model).filter(([name]) => !name.startsWith('x-'))));
    let readsEnvironmentFile = false;
    for (const service of isRecord(model.services) ? Object.values(model.services) : []) {
        if (!isRecord(service)) continue;
        // Happier gives a service every bound name its environment lists, also one the file sets itself. A bare name
        // (`environment: [NAME]`) takes its value from outside.
        for (const [name, value] of composeEnvironmentEntriesV1(service.environment)) {
            used.add(name);
            if (value === null) withoutDefault.add(name);
        }
        // A bare build argument takes the bound value too; whether its Dockerfile has a default is not known here.
        for (const [name, value] of composeEnvironmentEntriesV1(isRecord(service.build) ? service.build.args : undefined)) {
            if (value === null) used.add(name);
        }
        readsEnvironmentFile ||= Array.isArray(service.env_file) ? service.env_file.length > 0 : service.env_file !== undefined;
    }
    for (const kind of [model.secrets, model.configs]) for (const source of isRecord(kind) ? Object.values(kind) : []) {
        if (!isRecord(source) || typeof source.environment !== 'string') continue;
        used.add(source.environment);
        withoutDefault.add(source.environment);
    }
    return { used: readsEnvironmentFile ? null : [...used].sort(), withoutDefault: [...withoutDefault].sort() };
}
