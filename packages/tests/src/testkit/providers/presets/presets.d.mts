// The preset ids are the engine specifications' ids, read at run time (`listProviderSpecFiles`).
export type ProviderScenarioTier = 'smoke' | 'extended';

export type ProviderRunPreset = {
  id: string;
  tier: ProviderScenarioTier;
  title: string;
  env: Record<string, string>;
};

export type ProviderSpecFile = { entryName: string; e2eDir: string; specPath: string };

export const PROVIDER_ENV_FLAG_BY_PRESET_ID: Readonly<Record<string, string>>;
export const PROVIDER_PRESET_IDS: readonly string[];
export const STUB_PROVIDER_PRESET_IDS: readonly string[];
export const ACP_PROVIDER_PRESET_IDS: readonly string[];

export function listProviderSpecFiles(rootDir?: string): ProviderSpecFile[];
export function resolveRequestedProviders(env: Record<string, string | undefined>): { providerIds: string[]; missing: string[] };
export function resolveProviderPresetIds(id: string): string[] | null;
export function parseMaxParallel(raw: unknown, fallback?: number): number | null;
export function parseScenarioSelection(raw: unknown): string[];
export function filterProviderIdsForScenarioSelection(providerIds: readonly string[], scenarioSelectionRaw: unknown): string[];
export function resolveProviderRunPreset(id: string, tier: string): ProviderRunPreset | null;
