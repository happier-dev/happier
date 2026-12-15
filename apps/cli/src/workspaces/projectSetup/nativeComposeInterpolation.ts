/** Compose's escaped $$ is literal; default/required expressions still name an input. */
export function* interpolationReferences(value: string): Generator<Readonly<{ name: string; optional: boolean }>> {
    for (const token of value.matchAll(/\$\$|\$(?:\{([_a-zA-Z][_a-zA-Z0-9]*)(:?[-+])?|([_a-zA-Z][_a-zA-Z0-9]*))/gu)) {
        const name = token[1] ?? token[3];
        // `${NAME:-default}` and `${NAME:+alternative}` say what happens without a value.
        if (name) yield { name, optional: token[2] !== undefined };
    }
}

/** Inspect references, not values: a conditional or empty secret remains a secret input. */
export function nativeComposeReferencesAnyVariable(value: unknown, names: ReadonlySet<string>): boolean {
    if (typeof value !== 'string') return false;
    for (const { name } of interpolationReferences(value)) if (names.has(name)) return true;
    return false;
}

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
    value !== null && typeof value === 'object' && !Array.isArray(value);

/** Compose keeps the author's form: `["NAME", "NAME=value"]` stays a list, `{ NAME: value }` a map where null is bare. */
function environmentEntries(value: unknown): readonly Readonly<{ name: string; bare: boolean }>[] {
    if (Array.isArray(value)) return value.flatMap(entry => {
        if (typeof entry !== 'string') return [];
        const end = entry.indexOf('=');
        return [{ name: end < 0 ? entry : entry.slice(0, end), bare: end < 0 }];
    });
    return isRecord(value) ? Object.entries(value).map(([name, entry]) => ({ name, bare: entry === null })) : [];
}

export type NativeComposeSourceVariables = Readonly<{
    /** Names the Compose file reads or passes on; null when an env file may read others, which no model shows. */
    used: readonly string[] | null;
    /** The used names it gives no default. */
    withoutDefault: readonly string[];
}>;

/**
 * Names a native Compose model takes from its environment before interpolation. Values never leave this projection.
 * Native normalization expanded extension fragments; their unused definitions are not inputs to the launch.
 */
export function nativeComposeSourceVariables(model: Readonly<Record<string, unknown>>): NativeComposeSourceVariables {
    const used = new Set<string>();
    const withoutDefault = new Set<string>();
    const visit = (entry: unknown): void => {
        if (typeof entry === 'string') {
            for (const { name, optional } of interpolationReferences(entry)) {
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
        for (const { name, bare } of environmentEntries(service.environment)) {
            used.add(name);
            if (bare) withoutDefault.add(name);
        }
        // A bare build argument takes the bound value too; whether its Dockerfile has a default is not known here.
        for (const { name, bare } of environmentEntries(isRecord(service.build) ? service.build.args : undefined)) if (bare) used.add(name);
        readsEnvironmentFile ||= Array.isArray(service.env_file) ? service.env_file.length > 0 : service.env_file !== undefined;
    }
    for (const kind of [model.secrets, model.configs]) for (const source of isRecord(kind) ? Object.values(kind) : []) {
        if (!isRecord(source) || typeof source.environment !== 'string') continue;
        used.add(source.environment);
        withoutDefault.add(source.environment);
    }
    return { used: readsEnvironmentFile ? null : [...used].sort(), withoutDefault: [...withoutDefault].sort() };
}
