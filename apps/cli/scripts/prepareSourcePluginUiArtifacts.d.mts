import type { BundledPluginPublicationFailure } from '../../../scripts/workspaces/bundledPluginPublicationFailure.mjs';

export declare function prepareSourceCliPluginUiArtifacts(options: Readonly<{
  repoRoot: string;
  workspaceNames?: readonly string[];
  inputCacheDir?: string;
  changedOnly?: boolean;
  pluginFailures?: readonly BundledPluginPublicationFailure[];
}>): Promise<Readonly<{
  outputPath: string;
  pluginFailures: readonly BundledPluginPublicationFailure[];
}> | null>;

export declare function sourceCliPluginUiInputsReach(repoRoot: string, changed: readonly string[]): Promise<boolean>;
