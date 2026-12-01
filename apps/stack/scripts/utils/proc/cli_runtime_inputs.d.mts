export type HappyCliRuntimeInputFreshness = Readonly<{
  fingerprint: string;
  newestMtimeNs: bigint | null;
}>;

export type HappyCliRuntimeInputGroup = {
  id: string;
  target: 'daemon' | 'shared';
  paths: string[];
};

export type HappyCliRuntimeInputOptions = Readonly<{
  cliDir: string;
  includeShippedFiles?: boolean;
  excludeGeneratedPluginArtifacts?: boolean;
}>;

export function createHappyCliRuntimeInputIgnorePath(
  options: HappyCliRuntimeInputOptions,
): (path: string) => boolean;

export function collectHappyCliRuntimePackageDirs(
  options: Readonly<{ cliDir: string; repoRoot?: string }>,
): Array<{ id: string; dir: string }>;

export function resolveHappyCliRuntimeInputGroups(
  options?: HappyCliRuntimeInputOptions & Readonly<{ existsSyncImpl?: (path: string) => boolean }>,
): HappyCliRuntimeInputGroup[];

export function resolveHappyCliRuntimeInputPaths(
  options: HappyCliRuntimeInputOptions & Readonly<{ existsSyncImpl?: (path: string) => boolean }>,
): string[];

export function readHappyCliRuntimeInputFreshness(
  cliDir: string,
  options?: Readonly<{
    identityRepoDir?: string;
    includeShippedFiles?: boolean;
    excludeGeneratedPluginArtifacts?: boolean;
    inputEntries?: Record<string, string>;
  }>,
): Promise<HappyCliRuntimeInputFreshness | null>;

export function happyCliRuntimeInputFreshnessEqual(
  left: HappyCliRuntimeInputFreshness | null | undefined,
  right: HappyCliRuntimeInputFreshness | null | undefined,
): boolean;
