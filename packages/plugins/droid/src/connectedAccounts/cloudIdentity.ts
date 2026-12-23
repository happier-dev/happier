export const FACTORY_CLOUD_ORIGIN = 'https://api.factory.ai';
export const FACTORY_CLOUD_APP_URL = 'https://app.factory.ai';
export const FACTORY_CLOUD_ACCOUNT = { pluginId: 'happier.agent.droid', localId: 'factory-cloud' } as const;
export const FACTORY_CLOUD_PURPOSE = 'factory-cloud';
/** The same Factory API key signs the Droid CLI in on a computer. */
export const FACTORY_NATIVE_PURPOSE = 'factory-api-key';
export const FACTORY_CLOUD_QUALIFIED_PURPOSE = { consumer: { pluginId: FACTORY_CLOUD_ACCOUNT.pluginId, localId: 'droid' }, purpose: FACTORY_CLOUD_PURPOSE } as const;

export type FactoryWorkspaceKind = 'environment' | 'computer';

export function readFactoryWorkspace(value: unknown): Readonly<{ kind: FactoryWorkspaceKind; id: string }> | null {
  if (typeof value !== 'string') return null;
  const separator = value.indexOf(':');
  if (separator < 0) return null;
  const kind = value.slice(0, separator);
  const id = value.slice(separator + 1);
  return (kind === 'environment' || kind === 'computer') && id && id === id.trim() ? { kind, id } : null;
}
