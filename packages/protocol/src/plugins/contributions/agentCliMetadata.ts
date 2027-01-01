import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';
import { resolveAgentCliOverrideEnvKey } from '../../agents/cliProgram.js';
import { asProtocolZod } from '../actions/internalProtocolZodAdapter.js';
import { PluginContributionIdentityV1Schema } from '../contributionIdentity.js';

const NonEmptyStringSchema = lazyZodSchema(() => z.string().check(z.trim(), z.minLength(1)));
const UniqueNonEmptyStringsSchema = lazyZodSchema(() => z.array(NonEmptyStringSchema).check(z.minLength(1), z.refine((values) => new Set(values).size === values.length, 'Entries must be unique.')));

export const PluginAgentCliSourcePreferenceSchema = lazyZodSchema(() => z.enum(['system-first', 'managed-first']));
export type PluginAgentCliSourcePreference = z.infer<typeof PluginAgentCliSourcePreferenceSchema>;

export const PluginAgentCliExecutableMetadataSchema = lazyZodSchema(() => z.strictObject({
  binaryName: NonEmptyStringSchema,
  alternativeBinaryNames: z.optional(UniqueNonEmptyStringsSchema),
  alternativeBinaryFallbackEnabledEnvVar: z.optional(NonEmptyStringSchema),
  knownUserBinDirSuffixes: z.optional(z.nullable(UniqueNonEmptyStringsSchema)),
  knownEnvironmentBinDirs: z.optional(z.array(z.strictObject({
    envVar: NonEmptyStringSchema,
    relativeDir: NonEmptyStringSchema,
  })).check(z.minLength(1))),
  sourcePreference: PluginAgentCliSourcePreferenceSchema,
  acceptsJavaScriptFileOverride: z.optional(z.boolean()),
  /** This plugin's computer-scoped setting in which a person names the program. The host then uses that one everywhere. */
  programPathSetting: z.optional(NonEmptyStringSchema),
  systemCommandResolutionStrategy: z.optional(z.enum(['path-first', 'known-user-first-runnable'])),
}).check(z.superRefine((value, ctx) => {
  if (value.alternativeBinaryNames?.includes(value.binaryName)) {
    ctx.addIssue({
      code: "custom",
      path: ['alternativeBinaryNames'],
      message: 'Alternative binary names must not duplicate the primary binary name.',
    });
  }
})));
export type PluginAgentCliExecutableMetadata = z.infer<typeof PluginAgentCliExecutableMetadataSchema>;

export const PluginAgentCliInstallCommandSchema = lazyZodSchema(() => z.strictObject({
  cmd: NonEmptyStringSchema,
  args: z.array(z.string()),
  requiresAdmin: z.optional(z.boolean()),
  note: z.optional(z.nullable(NonEmptyStringSchema)),
}));
export type PluginAgentCliInstallCommand = z.infer<typeof PluginAgentCliInstallCommandSchema>;

export const PluginAgentCliManualInstallRecipesSchema = lazyZodSchema(() => z.strictObject({
  darwin: z.optional(z.array(PluginAgentCliInstallCommandSchema).check(z.minLength(1))),
  linux: z.optional(z.array(PluginAgentCliInstallCommandSchema).check(z.minLength(1))),
  win32: z.optional(z.array(PluginAgentCliInstallCommandSchema).check(z.minLength(1))),
}).check(z.refine((value) => value.darwin !== undefined || value.linux !== undefined || value.win32 !== undefined, 'At least one platform recipe is required.')));
export type PluginAgentCliManualInstallRecipes = z.infer<typeof PluginAgentCliManualInstallRecipesSchema>;

const MAX_PLUGIN_ARCHIVE_EXTRACTION_BYTES = 512 * 1024 * 1024;

export const PluginAgentCliArchiveExtractionLimitsSchema = lazyZodSchema(() => z.strictObject({
  maxFileBytes: z.number().check(z.int(), z.positive(), z.maximum(MAX_PLUGIN_ARCHIVE_EXTRACTION_BYTES)),
  // An omitted override keeps the release extractor's shared expansion budget.
  maxExpandedBytes: z.optional(z.number().check(z.int(), z.positive(), z.maximum(MAX_PLUGIN_ARCHIVE_EXTRACTION_BYTES))),
}).check(z.superRefine((value, ctx) => {
  if (value.maxExpandedBytes !== undefined && value.maxFileBytes > value.maxExpandedBytes) {
    ctx.addIssue({
      code: "custom",
      path: ['maxFileBytes'],
      message: 'Per-file extraction limit must not exceed the cumulative expanded-byte limit.',
    });
  }
})));
export type PluginAgentCliArchiveExtractionLimits = z.infer<typeof PluginAgentCliArchiveExtractionLimitsSchema>;

export const PluginAgentCliManagedArchiveEntrySchema = lazyZodSchema(() => z.strictObject({
  archivePath: NonEmptyStringSchema,
  destinationPath: NonEmptyStringSchema,
}));
export type PluginAgentCliManagedArchiveEntry = z.infer<typeof PluginAgentCliManagedArchiveEntrySchema>;

const PluginAgentCliAssetNameByArchSchema = lazyZodSchema(() => z.strictObject({
  arm64: NonEmptyStringSchema,
  x64: NonEmptyStringSchema,
}));

const PluginAgentCliAssetNameByPlatformSchema = lazyZodSchema(() => z.strictObject({
  darwin: PluginAgentCliAssetNameByArchSchema,
  linux: PluginAgentCliAssetNameByArchSchema,
  win32: PluginAgentCliAssetNameByArchSchema,
}));

const PluginAgentCliArchiveEntriesByPlatformSchema = lazyZodSchema(() => z.strictObject({
  darwin: z.array(PluginAgentCliManagedArchiveEntrySchema).check(z.minLength(1)),
  linux: z.array(PluginAgentCliManagedArchiveEntrySchema).check(z.minLength(1)),
  win32: z.array(PluginAgentCliManagedArchiveEntrySchema).check(z.minLength(1)),
}));

export const PluginAgentCliManagedInstallSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('github_release_binary'),
    githubRepo: NonEmptyStringSchema,
    /** Omit to track latest; a declared tag is required and never falls back to latest. */
    releaseTag: z.optional(NonEmptyStringSchema),
    binaryName: NonEmptyStringSchema,
    assetNameByPlatform: z.optional(PluginAgentCliAssetNameByPlatformSchema),
    archiveEntriesByPlatform: z.optional(PluginAgentCliArchiveEntriesByPlatformSchema),
    archiveExtractionLimits: z.optional(PluginAgentCliArchiveExtractionLimitsSchema),
  }),
  z.strictObject({
    kind: z.literal('managed_package'),
    packageName: NonEmptyStringSchema,
    binaryName: NonEmptyStringSchema,
    /** Approve this package's vendor build during managed installation. */
    allowBuild: z.optional(z.boolean()),
  }),
]));
export type PluginAgentCliManagedInstall = z.infer<typeof PluginAgentCliManagedInstallSchema>;

/**
 * The vendor's updater arguments or an explicit reuse of its installation recipe. The host only
 * updates an executable under one of `installPaths` (home-relative, `/`-separated).
 */
export const PluginAgentCliNativeUpdateSchema = lazyZodSchema(() => z.union([
  z.strictObject({ args: z.array(NonEmptyStringSchema).check(z.minLength(1)), installPaths: UniqueNonEmptyStringsSchema }),
  z.strictObject({ recipe: z.literal(true), installPaths: UniqueNonEmptyStringsSchema }),
]));
export type PluginAgentCliNativeUpdate = z.infer<typeof PluginAgentCliNativeUpdateSchema>;

export const PluginAgentCliInstallMetadataSchema = lazyZodSchema(() => z.strictObject({
  managed: z.optional(z.nullable(PluginAgentCliManagedInstallSchema)),
  /**
   * The vendor's npm package when the CLI is also published there and it is not already the
   * managed package. It attributes an npm/pnpm/bun install and names the latest-version source.
   */
  npmPackageName: z.optional(z.nullable(NonEmptyStringSchema)),
  /**
   * The vendor's GitHub repository (`owner/name`) whose latest release tag is the CLI version,
   * when neither the managed install nor an npm package names the latest-version source.
   */
  githubReleaseRepo: z.optional(z.nullable(z.string().check(z.regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u)))),
  /** Plain vendor release version, or a single version captured from the vendor's installer. */
  stableVersionEndpoint: z.optional(z.strictObject({
    url: z.url(),
    versionPattern: z.optional(NonEmptyStringSchema.check(z.refine((value) => {
      try {
        new RegExp(value, 'u');
        return true;
      } catch {
        return false;
      }
    }))),
  })),
  nativeUpdate: z.optional(z.nullable(PluginAgentCliNativeUpdateSchema)),
  manual: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('none') }),
    z.strictObject({
      kind: z.enum(['command', 'vendor_recipe']),
      recipes: z.optional(PluginAgentCliManualInstallRecipesSchema),
    }),
  ]),
  recommendationOrder: z.optional(z.number().check(z.int(), z.nonnegative(), z.maximum(1_000_000))),
  guideUrl: z.optional(z.nullable(z.url())),
  docsUrl: z.optional(z.nullable(z.url())),
}));
export type PluginAgentCliInstallMetadata = z.infer<typeof PluginAgentCliInstallMetadataSchema>;

export const PluginAgentCliLoginLaunchSchema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(['primary', 'device_code']),
  target: z.optional(z.enum(['provider_cli', 'agent_acp'])),
  args: z.array(z.string()),
  initialInput: z.optional(z.nullable(z.string())),
  /** Apply the referenced authentication mode's Machine placement to this login. */
  connectedAccountAuthentication: z.optional(z.strictObject({
    service: asProtocolZod(PluginContributionIdentityV1Schema),
    modeId: NonEmptyStringSchema,
  })),
}).check(z.superRefine((value, ctx) => {
  if (value.target === 'agent_acp' && value.args.length > 0) {
    ctx.addIssue({
      code: "custom",
      path: ['args'],
      message: 'ACP login arguments are host-owned.',
    });
  }
})));
export type PluginAgentCliLoginLaunch = z.infer<typeof PluginAgentCliLoginLaunchSchema>;

export function findPluginCliLoginLaunch<T extends Pick<PluginAgentCliLoginLaunch, 'kind'>>(
  launches: readonly T[] | undefined,
  kind: PluginAgentCliLoginLaunch['kind'] = 'primary',
): T | undefined {
  return launches?.find(launch => launch.kind === kind);
}

/**
 * Whether device-code sign-in is a choice of its own: the CLI declares that login and it runs something else than the
 * primary one. GitHub CLI's two declarations are one command, so its primary login already is the device-code login.
 */
export function offersPluginCliDeviceCodeLogin(
  launches: readonly Pick<PluginAgentCliLoginLaunch, 'kind' | 'target' | 'args' | 'initialInput'>[] | undefined,
): boolean {
  const deviceCode = findPluginCliLoginLaunch(launches, 'device_code');
  const primary = findPluginCliLoginLaunch(launches);
  return deviceCode !== undefined && !(primary !== undefined
    && (primary.target ?? 'provider_cli') === (deviceCode.target ?? 'provider_cli')
    && primary.initialInput === deviceCode.initialInput
    && primary.args.length === deviceCode.args.length && primary.args.every((arg, index) => arg === deviceCode.args[index]));
}

export const PluginAgentCliAuthMetadataSchema = lazyZodSchema(() => z.strictObject({
  support: z.enum(['login_terminal', 'status_only', 'manual_only', 'unsupported']),
  machineLoginKey: z.optional(NonEmptyStringSchema),
  /**
   * Host-owned credential presence facts. These never select an Agent parser
   * or execute a command: the host only checks declared environment keys.
   */
  environmentVariables: z.optional(UniqueNonEmptyStringsSchema),
  /** Host-owned JSON credential-file presence facts. */
  credentialPaths: z.optional(UniqueNonEmptyStringsSchema),
  /** An account list records native sign-in without containing its credentials. The host reports presence only. */
  nativeLoginRecord: z.optional(z.strictObject({
    nativeHome: z.strictObject({
      environmentKey: NonEmptyStringSchema,
      defaultRelativePath: NonEmptyStringSchema,
    }),
    filename: z.string().check(z.regex(/^[\w.-]+\.json$/u)),
    accountsField: NonEmptyStringSchema,
    loginField: NonEmptyStringSchema,
  })),
  /** The vendor CLI uses GitHub CLI on PATH if its own credentials are absent. */
  githubCliFallback: z.optional(z.strictObject({
    hostEnvironmentVariables: UniqueNonEmptyStringsSchema,
  })),
  /**
   * The declared status command is a bounded, noninteractive system-tool
   * probe. This is a scheduling fact only: the host still owns executable
   * resolution, environment, process lifetime, cancellation, and bounds.
   */
  nonInteractiveStatusProbe: z.optional(z.literal(true)),
  /**
   * Existing status-only Agents that intentionally cannot infer a signed-out
   * state retain that distinction when no declared credential is present.
   */
  missingCredentialState: z.optional(z.enum(['logged_out', 'unknown'])),
  loginLaunches: z.array(PluginAgentCliLoginLaunchSchema).check(z.maxLength(2), z.refine((launches) => new Set(launches.map((launch) => launch.kind)).size === launches.length, 'Login launch kinds must be unique.')),
}).check(z.superRefine((value, ctx) => {
  if (value.support === 'login_terminal' && !findPluginCliLoginLaunch(value.loginLaunches)) {
    ctx.addIssue({
      code: "custom",
      path: ['loginLaunches'],
      message: 'Login-terminal support requires a primary login launch.',
    });
  }
  if ((value.nativeLoginRecord || value.githubCliFallback) && (value.credentialPaths || value.nonInteractiveStatusProbe)) {
    ctx.addIssue({ code: 'custom', path: ['nativeLoginRecord'],
      message: 'Native login sources cannot be combined with a separate credential probe.' });
  }
  if (value.support !== 'login_terminal' && value.loginLaunches.length > 0) {
    ctx.addIssue({
      code: "custom",
      path: ['loginLaunches'],
      message: 'Only login-terminal support may declare login launches.',
    });
  }
})));
export type PluginAgentCliAuthMetadata = z.infer<typeof PluginAgentCliAuthMetadataSchema>;

/**
 * Background auth checks are allowed only when the manifest provides a
 * host-owned static credential fact or explicitly declares its bounded status
 * tool as noninteractive. Keeping this derivation beside the wire shape stops
 * UI scheduling and CLI projection from maintaining separate safety policies.
 */
export function isPluginAgentCliAuthBackgroundCheckSafe(
  cli: Readonly<{
    auth: Readonly<{
      environmentVariables?: readonly string[];
      credentialPaths?: readonly string[];
      nonInteractiveStatusProbe?: boolean;
      nativeLoginRecord?: PluginAgentCliAuthMetadata['nativeLoginRecord'];
      githubCliFallback?: Readonly<{ hostEnvironmentVariables: readonly string[] }>;
    }>;
  }>,
): boolean {
  const hasNonEmptyString = (value: unknown): boolean => Array.isArray(value)
    && value.length > 0
    && value.every((entry) => typeof entry === 'string' && entry.trim().length > 0);
  return hasNonEmptyString(cli.auth.environmentVariables)
    || hasNonEmptyString(cli.auth.credentialPaths)
    || cli.auth.nativeLoginRecord !== undefined
    || cli.auth.githubCliFallback !== undefined
    || cli.auth.nonInteractiveStatusProbe === true;
}

export const PluginAgentCliMetadataSchema = lazyZodSchema(() => z.strictObject({
  displayName: z.optional(NonEmptyStringSchema),
  commandPolicy: z.optional(z.strictObject({
    daemonAutostartDefault: z.optional(z.literal('preferLocalTui')),
    /** Flags typed after `happier <agent>` that the Agent's own session command reads. */
    sessionFlags: z.optional(z.array(NonEmptyStringSchema)),
  })),
  executable: PluginAgentCliExecutableMetadataSchema,
  install: PluginAgentCliInstallMetadataSchema,
  auth: PluginAgentCliAuthMetadataSchema,
}));
export type PluginAgentCliMetadata = z.infer<typeof PluginAgentCliMetadataSchema>;

/** Whether the selected launch names a program for this Agent. The native launcher validates it. */
export function hasAgentCliOverride(agentId: string, readValue: (key: string) => string | undefined): boolean {
  return Boolean(readValue(resolveAgentCliOverrideEnvKey(agentId))?.trim());
}
