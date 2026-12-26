export interface ProvidersParallelRunArgs {
  presetId: string | null;
  tier: string | null;
  maxParallelRaw?: string;
  retrySerial: boolean;
  updateBaselines: boolean;
  strictKeys: boolean;
  flakeRetry: boolean;
}

export interface ProvidersParallelSummaryEntry {
  providerId: string;
  modelId: string | null;
  entries: number;
  tokens: Record<string, number>;
}

export interface ProvidersParallelSummaryByProviderEntry {
  providerId: string;
  entries: number;
  tokens: Record<string, number>;
}

export interface ProvidersParallelMergedTokenLedgers {
  entries: Array<Record<string, unknown>>;
  summary: ProvidersParallelSummaryEntry[];
  summaryByProvider: ProvidersParallelSummaryByProviderEntry[];
  totals: {
    entries: number;
    tokens: Record<string, number>;
  };
}

export function parseArgs(argv: string[]): ProvidersParallelRunArgs;
export function filterProviderIdsByScenarioRegistry(input: {
  providerIds: string[];
  tier: 'smoke' | 'extended';
  scenarioSelectionRaw: string;
}): Promise<string[]>;
export function buildProviderChildEnv(input: {
  baseEnv: Readonly<Record<string, string | undefined>>;
  tokenLedgerPath: string | null;
}): NodeJS.ProcessEnv;
export function mergeTokenLedgersFromPaths(input: { paths: string[] }): Promise<ProvidersParallelMergedTokenLedgers>;
export function main(argv?: string[]): Promise<number>;
