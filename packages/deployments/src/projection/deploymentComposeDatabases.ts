import type { DeploymentEnvironmentContentV1 } from '@happier-dev/deployments/contracts/v1';
import { parseDeploymentComposeSourceV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';

type TemplateDatabase = NonNullable<NonNullable<DeploymentEnvironmentContentV1['template']>['data']>[number];
type StoredDefinition = Extract<DeploymentEnvironmentContentV1['definition'], { kind: 'stored' }>;
type ComposeDatabase = Readonly<Pick<TemplateDatabase, 'service' | 'engine'>>;

const enginesByImageName: ReadonlyMap<string, TemplateDatabase['engine']> = new Map([
    ['postgres', 'postgres'], ['postgresql', 'postgres'], ['postgis', 'postgres'], ['pgvector', 'postgres'],
    ['timescaledb', 'postgres'], ['mysql', 'mysql'], ['mariadb', 'mariadb'], ['mongo', 'mongo'],
    ['mongodb', 'mongo'], ['redis', 'redis'],
]);

/** The engine an image names. Registry, namespace, tag and digest don't identify it. */
export function readImageDatabaseEngine(image: string): TemplateDatabase['engine'] | null {
    const name = image.split('@')[0]!.split('/').pop()!.split(':')[0]!;
    return enginesByImageName.get(name) ?? null;
}

export function projectComposeDatabases(
    images: Iterable<readonly [service: string, image: string]>,
    services: readonly string[],
): readonly ComposeDatabase[] {
    const selected = new Set(services);
    const databases = new Map<string, ComposeDatabase>();
    for (const [service, image] of images) {
        const engine = readImageDatabaseEngine(image);
        if (engine && (!selected.size || selected.has(service))) databases.set(service, { service, engine });
    }
    return [...databases.values()];
}

/** Read the databases declared in an authored Compose file, including before its first deploy. */
export async function readStoredComposeDatabases(definition: StoredDefinition): Promise<readonly ComposeDatabase[]> {
    const source = await parseDeploymentComposeSourceV1(definition.document).catch(() => null);
    const services = source?.services;
    if (!services || typeof services !== 'object' || Array.isArray(services)) return [];
    const images = new Map<string, string>();
    for (const [service, body] of Object.entries(services)) {
        if (body && typeof body === 'object' && 'image' in body && typeof body.image === 'string') {
            images.set(service, body.image);
        }
    }
    return projectComposeDatabases(images, definition.services);
}

export type DeploymentDatabaseDeclarationV1 = Readonly<
    (TemplateDatabase & { source: 'template' }) | (ComposeDatabase & { source: 'compose'; version?: never })
>;

/** A template's connection metadata takes precedence when both sources name the same service. */
export function projectDeploymentDatabaseDeclarations(
    content: DeploymentEnvironmentContentV1 | null,
    compose: readonly ComposeDatabase[],
): readonly DeploymentDatabaseDeclarationV1[] {
    const declarations = new Map<string, DeploymentDatabaseDeclarationV1>();
    for (const database of content?.template?.data ?? []) {
        declarations.set(database.service, { ...database, source: 'template' });
    }
    for (const database of compose) {
        if (!declarations.has(database.service)) declarations.set(database.service, { ...database, source: 'compose' });
    }
    return [...declarations.values()];
}
