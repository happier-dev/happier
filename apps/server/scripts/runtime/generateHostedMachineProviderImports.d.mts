export type ServerPluginManifest = Readonly<{ name: string } & Record<string, unknown>>;

export function readServerPluginManifests(options?: Readonly<{ root?: string; serverPackage?: string | URL }>): ServerPluginManifest[];
export function renderHostedMachineProviderImports(manifests?: readonly ServerPluginManifest[]): string;
export function renderHostedBrokerPluginDeclarations(packages?: readonly ServerPluginManifest[]): string;
export function renderHostedBrokerPluginImports(packages?: readonly ServerPluginManifest[], declarationsImport?: string): string;
export function checkHostedMachineProviderImports(): void;
