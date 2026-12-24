import type { CatalogAgentId } from '@/agent/catalog/ids';

type Materialization = Readonly<{
  activeServerDir: string;
  /** The home store; another person's homes on this Machine have their own. */
  materializationBaseDir: string;
  agentId: CatalogAgentId;
  /** The one home this start prepared. */
  homeDirectory: string;
}>;
type Listener = (materialization: Materialization) => Promise<void>;

const listeners = new Set<Listener>();

/** A completed home refresh can supersede a captured Account settings snapshot. */
export async function notifyProviderAccountSettingsMaterialization(materialization: Materialization): Promise<void> {
  await Promise.all([...listeners].map(listener => listener(materialization)));
}

export function subscribeProviderAccountSettingsMaterializations(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
