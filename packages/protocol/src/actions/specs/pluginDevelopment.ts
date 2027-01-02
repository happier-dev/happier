import { PLUGIN_DEVELOPMENT_INPUT_FIELDS } from './pluginDevelopmentInputHints.js';
import type { ApprovalPresentationContext, PreNormalizedActionSpec } from './definition.js';
import { phrase } from './approvalPhrase.js';
import { readRecord } from '../../inputs/inputRecords.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { PluginUpdatePolicyV1Schema } from '../../marketplace/pluginUpdatePolicyV1.js';
import { PluginGitCommitV1Schema, PluginGitInstallSourceSchema, PluginGitSourceV1Schema } from '../../plugins/sourceSpecV1.js';
import { RegistryItemSummaryV1Schema } from '../../registries/registryItemsV1.js';
import { ManagedResourceDispositionV1Schema } from '../../machines/managed/managedDependencyV1.js';
import { PluginInvocationLogReadQueryV1Schema } from '../../daemon/pluginInvocationLogs.js';
import { z } from '../../zodRuntimePolicy.js';
import { ThemeProfileV1Schema } from '../../account/settings/themeProfiles.js';
import { type ActionCliBindContext } from '../actionCliProjection.js';
import { type PluginDevLoopActionIdV1 } from '../actionIds.js';
import { PluginPublishInspectActionInputSchema, PluginPublishPrepareActionInputSchema, PluginPublishActionInputSchema,
  PluginPublishStatusActionInputSchema, PluginPublicationActionOutputSchemas, pluginPublicationReviewedChildren } from './pluginPublication.js';


/**
 * The single vocabulary for the plugin scaffold's UI mode. Every surface that
 * accepts `--ui` (CLI parser, `plugins.scaffold` action input, scaffold engine,
 * and the Settings Create form) resolves the mode through this schema; no
 * consumer may enumerate a second mode list.
 *
 * `declarative` is first because it is the default a scaffold receives when the
 * author expresses no preference: a declarative surface is projected from the
 * manifest, so it needs no bundler, no UI dependency tree and no build step,
 * and a fresh plugin therefore renders its first surface on every platform
 * immediately. The executable arms are opt-in.
 */
export const PluginScaffoldUiModeSchema = lazyZodSchema(() => z.enum(['declarative', 'hostedWeb', 'reactNative']));
export type PluginScaffoldUiMode = z.infer<typeof PluginScaffoldUiModeSchema>;

/**
 * The mode a scaffold receives when the author expresses no preference. The
 * scaffold engine applies it and the Settings Create form preselects it, so the
 * command line and the app cannot start a plugin from different shapes.
 */
export const DEFAULT_PLUGIN_SCAFFOLD_UI_MODE: PluginScaffoldUiMode = 'declarative';

/** Optional first-party starting shape; omission retains the generic scaffold. */
export const PluginScaffoldTemplateSchema = lazyZodSchema(() => z.enum(['session-agent', 'themes']));
export type PluginScaffoldTemplate = z.infer<typeof PluginScaffoldTemplateSchema>;

export const PluginScaffoldActionInputSchema = lazyZodSchema(() => z.strictObject({
  targetDir: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  id: z.string().check(z.trim(), z.minLength(1)),
  name: z.string().check(z.trim(), z.minLength(1)),
  ui: z.optional(PluginScaffoldUiModeSchema),
  template: z.optional(PluginScaffoldTemplateSchema),
  themes: z.optional(z.array(ThemeProfileV1Schema)),
}).check(z.refine((input) => input.template === 'themes'
  ? input.themes !== undefined && input.themes.length > 0 && input.ui === undefined
  : input.themes === undefined)));

export const PluginLocalInstallActionInputSchema = lazyZodSchema(() => z.strictObject({
  path: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  kind: z.optional(z.enum(['path', 'archive', 'npm'])),
  selector: z.optional(z.string().check(z.trim(), z.minLength(1))),
  integrity: z.optional(z.string().check(z.trim(), z.minLength(1))),
  sdkRegistryOrigin: z.optional(z.string().check(z.trim(), z.minLength(1))),
  dev: z.optional(z.boolean()),
  dryRun: z.optional(z.boolean()),
  force: z.optional(z.boolean()),
}));

export const PluginMarketplaceInstallActionInputSchema = lazyZodSchema(() => z.strictObject({
  source: z.strictObject({
    kind: z.literal('marketplace'),
    sourceId: z.string().check(z.trim(), z.minLength(1)),
    pluginId: z.string().check(z.trim(), z.minLength(1)),
    version: z.string().check(z.trim(), z.minLength(1)),
    packageName: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));

export const PluginInstallActionInputSchema = lazyZodSchema(() => z.union([
  PluginLocalInstallActionInputSchema,
  PluginMarketplaceInstallActionInputSchema,
  z.strictObject({ source: PluginGitInstallSourceSchema, machineId: z.string().check(z.trim(), z.minLength(1)) }),
  z.strictObject({
    source: z.strictObject({ kind: z.literal('installed'), pluginId: z.string().check(z.trim(), z.minLength(1)) }),
    machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  }),
]));

export const PluginInstallCliInputSchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.partial(PluginLocalInstallActionInputSchema), {
  sourceId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  pluginId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  version: z.optional(z.string().check(z.trim(), z.minLength(1))),
  packageName: z.optional(z.string().check(z.trim(), z.minLength(1))),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
})));

export const PluginGitPreviewActionInputSchema = lazyZodSchema(() => z.strictObject({
  machineId: PluginMarketplaceInstallActionInputSchema.shape.machineId,
  source: PluginGitSourceV1Schema,
}));

export const PluginGitPreviewActionOutputSchema = lazyZodSchema(() => z.strictObject({
  ok: z.literal(true),
  source: PluginGitSourceV1Schema,
  resolvedCommit: PluginGitCommitV1Schema,
  release: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('stableRelease'), tag: z.string().check(z.minLength(1)) }),
    z.strictObject({ kind: z.literal('defaultBranch') }),
  ]),
  summary: RegistryItemSummaryV1Schema,
}));

export const PluginUninstallActionInputSchema = lazyZodSchema(() => z.strictObject({
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  managedResourceDispositions: z.optional(z.array(ManagedResourceDispositionV1Schema)),
  deleteData: z.optional(z.boolean()),
}));

export const PluginLifecycleActionInputSchema = lazyZodSchema(() => z.strictObject({
  pluginId: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));
export const PluginEnableActionInputSchema = lazyZodSchema(() => z.strictObject({
  ...PluginLifecycleActionInputSchema.shape,
  scope: z.optional(z.enum(['account', 'machine'])),
}));
export const PluginDisableActionInputSchema = lazyZodSchema(() => z.strictObject({
  ...PluginEnableActionInputSchema.shape,
  managedResourceDispositions: z.optional(z.array(ManagedResourceDispositionV1Schema)),
}));
export const PluginUpdatePolicyActionInputSchema = lazyZodSchema(() => z.strictObject({
  ...PluginLifecycleActionInputSchema.shape,
  policy: PluginUpdatePolicyV1Schema,
}));

export const PluginReloadActionInputSchema = lazyZodSchema(() => z.strictObject({
  pluginId: z.string().check(z.trim(), z.minLength(1)),
}));

export const PluginDevActionInputSchema = lazyZodSchema(() => z.strictObject({
  projectRoot: z.string().check(z.trim(), z.minLength(1)),
  sdkRegistryOrigin: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

export const PluginAuthorActionInputSchema = lazyZodSchema(() => z.strictObject({
  projectRoot: z.string().check(z.trim(), z.minLength(1)),
  sdkRegistryOrigin: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

export const PluginDoctorActionInputSchema = lazyZodSchema(() => z.strictObject({
  locator: z.string().check(z.trim(), z.minLength(1)),
}));

export const PluginPackActionInputSchema = lazyZodSchema(() => z.strictObject({
  locator: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
  outPath: z.optional(z.string().check(z.trim(), z.minLength(1))),
  sdkRegistryOrigin: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

/**
 * `projection: 'summary'` answers each installed plugin without its per-contribution introspection
 * (`contributions`), for surfaces that list plugins. Omitting it keeps the full entry.
 */
export const PluginListActionInputSchema = lazyZodSchema(() => z.strictObject({
  projection: z.optional(z.enum(['summary'])),
}));

export const PluginChangeStatusActionInputSchema = lazyZodSchema(() => z.strictObject({
  pendingChangeId: z.string().check(z.trim(), z.minLength(1)),
}));

/** The person's "no" to one daemon-issued review; it can only release that prepared change. */
export const PluginChangeDeclineActionInputSchema = lazyZodSchema(() => z.strictObject({
  pendingChangeId: z.string().check(z.trim(), z.minLength(1)),
  machineId: z.optional(z.string().check(z.trim(), z.minLength(1))),
}));

/**
 * One bounded page of one plugin's structured invocation records on one exact
 * Machine. The query is the daemon log reader's own query; `cursor`/`logId`
 * from a previous page continue it. There is no follow mode: the Action reads
 * once and returns.
 */
export const PluginLogsReadActionInputSchema = lazyZodSchema(() => z.strictObject({
  ...PluginInvocationLogReadQueryV1Schema.shape,
  machineId: z.string().check(z.trim(), z.minLength(1)),
}));

export const PluginDevLoopActionInputSchemas = {
  'plugins.scaffold': PluginScaffoldActionInputSchema,
  'plugins.install': PluginInstallActionInputSchema,
  'plugins.git.preview': PluginGitPreviewActionInputSchema,
  'plugins.uninstall': PluginUninstallActionInputSchema,
  'plugins.enable': PluginEnableActionInputSchema,
  'plugins.disable': PluginDisableActionInputSchema,
  'plugins.rollback': PluginLifecycleActionInputSchema,
  'plugins.trust.forget': PluginLifecycleActionInputSchema,
  'plugins.update_policy.set': PluginUpdatePolicyActionInputSchema,
  'plugins.dev.submit': PluginDevActionInputSchema,
  'plugins.dev.unregister': lazyZodSchema(() => z.omit(PluginDevActionInputSchema, { sdkRegistryOrigin: true })),
  'plugins.dev.install': PluginAuthorActionInputSchema,
  'plugins.dev.typecheck': PluginAuthorActionInputSchema,
  'plugins.dev.build': PluginAuthorActionInputSchema,
  'plugins.dev.test': PluginAuthorActionInputSchema,
  'plugins.dev.publication.inspect': PluginPublishInspectActionInputSchema,
  'plugins.dev.publication.prepare': PluginPublishPrepareActionInputSchema,
  'plugins.dev.publish': PluginPublishActionInputSchema,
  'plugins.dev.publication.status': PluginPublishStatusActionInputSchema,
  'plugins.doctor': PluginDoctorActionInputSchema,
  'plugins.pack': PluginPackActionInputSchema,
  'plugins.reload': PluginReloadActionInputSchema,
  'plugins.list': PluginListActionInputSchema,
  'plugins.change.status': PluginChangeStatusActionInputSchema,
  'plugins.change.decline': PluginChangeDeclineActionInputSchema,
  'plugins.logs.read': PluginLogsReadActionInputSchema,
} as const satisfies Readonly<Record<PluginDevLoopActionIdV1, z.ZodMiniType>>;

export const PluginDevLoopActionResultKindSchema = lazyZodSchema(() => z.enum([
  'plugins_scaffold',
  'plugins_install',
  'plugins_uninstall',
  'plugins_enable',
  'plugins_disable',
  'plugins_rollback',
  'plugins_trust_forget',
  'plugins_update_policy_set',
  'plugins_dev_submit',
  'plugins_dev_unregister',
  'plugins_dev_install',
  'plugins_dev_typecheck',
  'plugins_dev_build',
  'plugins_dev_test',
  'plugins_doctor',
  'plugins_pack',
  'plugins_reload',
  'plugins_list',
  'plugins_change_status',
  'plugins_change_decline',
  'plugins_logs_read',
]));

export const PluginDevLoopPendingReviewSchema = lazyZodSchema(() => z.looseObject({
  kind: z.literal('reviewRequired'),
  reviewKind: z.enum(['projectTrust', 'installation']),
  pendingChangeId: z.string().check(z.trim(), z.minLength(1)),
  // The daemon/CLI change owner retains the review payload contract. Action
  // consumers receive it only as an opaque, nested projection.
  review: z.looseObject({}),
}));

export const PluginDevLoopReviewRequiredActionOutputSchema = lazyZodSchema(() => z.looseObject({
  ok: z.literal(false),
  kind: z.enum(['plugins_install', 'plugins_dev_submit', 'plugins_reload']),
  outcome: z.literal('reviewRequired'),
  // Public/headless callers receive the daemon candidate as one nested value.
  // A human UI host may retain the invocation through its existing private
  // review boundary; neither public input nor this envelope supplies consent.
  pendingReview: PluginDevLoopPendingReviewSchema,
  pendingChangeId: z.optional(z.never()),
  review: z.optional(z.never()),
}));

export const PluginDevLoopChangeStatusActionOutputSchema = lazyZodSchema(() => z.looseObject({
  ok: z.literal(true),
  kind: z.literal('plugins_change_status'),
  // Status is daemon-lifetime state owned by the CLI change client. Keep its
  // state/result payload opaque here instead of introducing a second owner.
  status: z.looseObject({}),
}));

export const PluginDevLoopOrdinaryActionOutputSchema = lazyZodSchema(() => z.looseObject({
  ok: z.boolean(),
  kind: z.enum(PluginDevLoopActionResultKindSchema.options.filter((value): value is Exclude<(typeof PluginDevLoopActionResultKindSchema.options)[number], 'plugins_change_status'> => !(['plugins_change_status'] as readonly string[]).includes(value))),
  // Only install currently emits an ordinary outcome. Keeping this bounded
  // prevents a review-required result from bypassing its typed envelope.
  outcome: z.optional(z.enum(['applied', 'failed'])),
  pendingReview: z.optional(z.never()),
  pendingChangeId: z.optional(z.never()),
  review: z.optional(z.never()),
}));

export const PluginDevLoopActionOutputSchema = lazyZodSchema(() => z.union([
  PluginDevLoopReviewRequiredActionOutputSchema,
  PluginDevLoopChangeStatusActionOutputSchema,
  PluginDevLoopOrdinaryActionOutputSchema,
]));

// Keep the schema projection statically discoverable by the public SDK owner.
export const PluginDevLoopActionOutputSchemas = {
  'plugins.scaffold': PluginDevLoopActionOutputSchema,
  'plugins.install': PluginDevLoopActionOutputSchema,
  'plugins.git.preview': PluginGitPreviewActionOutputSchema,
  'plugins.uninstall': PluginDevLoopActionOutputSchema,
  'plugins.enable': PluginDevLoopActionOutputSchema,
  'plugins.disable': PluginDevLoopActionOutputSchema,
  'plugins.rollback': PluginDevLoopActionOutputSchema,
  'plugins.trust.forget': PluginDevLoopActionOutputSchema,
  'plugins.update_policy.set': PluginDevLoopActionOutputSchema,
  'plugins.dev.submit': PluginDevLoopActionOutputSchema,
  'plugins.dev.unregister': PluginDevLoopActionOutputSchema,
  'plugins.dev.install': PluginDevLoopActionOutputSchema,
  'plugins.dev.typecheck': PluginDevLoopActionOutputSchema,
  'plugins.dev.build': PluginDevLoopActionOutputSchema,
  'plugins.dev.test': PluginDevLoopActionOutputSchema,
  ...PluginPublicationActionOutputSchemas,
  'plugins.doctor': PluginDevLoopActionOutputSchema,
  'plugins.pack': PluginDevLoopActionOutputSchema,
  'plugins.reload': PluginDevLoopActionOutputSchema,
  'plugins.list': PluginDevLoopActionOutputSchema,
  'plugins.change.status': PluginDevLoopActionOutputSchema,
  'plugins.change.decline': PluginDevLoopActionOutputSchema,
  'plugins.logs.read': PluginDevLoopActionOutputSchema,
} as const satisfies Readonly<Record<PluginDevLoopActionIdV1, z.ZodMiniType>>;

const PLUGIN_DEV_LOOP_ACTION_PRESENTATION: Readonly<Record<PluginDevLoopActionIdV1, Readonly<{ title: string; titleKey?: string }>>> = Object.freeze({
  'plugins.scaffold': { title: 'Scaffold plugin' },
  'plugins.install': { title: 'Install plugin' },
  'plugins.git.preview': { title: 'Preview a Git plugin' },
  'plugins.uninstall': { title: 'Uninstall plugin' },
  'plugins.enable': { title: 'Enable plugin' },
  'plugins.disable': { title: 'Disable plugin' },
  'plugins.rollback': { title: 'Roll back plugin' },
  'plugins.trust.forget': { title: 'Forget plugin trust' },
  'plugins.update_policy.set': { title: 'Set plugin update policy' },
  'plugins.dev.submit': { title: 'Start plugin development' },
  'plugins.dev.unregister': { title: 'Stop plugin development' },
  'plugins.dev.install': { title: 'Install plugin dependencies' },
  'plugins.dev.typecheck': { title: 'Typecheck plugin' },
  'plugins.dev.build': { title: 'Build plugin' },
  'plugins.dev.test': { title: 'Test plugin', titleKey: 'settingsPlugins.developmentTest' },
  'plugins.dev.publication.inspect': { title: 'Inspect plugin publication' },
  'plugins.dev.publication.prepare': { title: 'Prepare plugin publication' },
  'plugins.dev.publish': { title: 'Publish plugin' },
  'plugins.dev.publication.status': { title: 'Check plugin publication' },
  'plugins.doctor': { title: 'Diagnose plugin' },
  'plugins.pack': { title: 'Pack plugin', titleKey: 'settingsPlugins.developmentPack' },
  'plugins.reload': { title: 'Reload plugin' },
  'plugins.list': { title: 'List plugins' },
  'plugins.change.status': { title: 'Get plugin change status' },
  'plugins.change.decline': { title: 'Decline plugin change' },
  'plugins.logs.read': { title: 'Read plugin logs' },
});

export const PLUGIN_DEV_LOOP_ACTION_DESCRIPTIONS: Readonly<Record<PluginDevLoopActionIdV1, string>> = Object.freeze({
  'plugins.scaffold': 'Create a local plugin scaffold from the first-party template.',
  'plugins.install': 'Install or update an exact marketplace or local plugin and report what it adds, asks for and may install.',
  'plugins.git.preview': 'Read the resolved Git revision and plugin content on the selected Machine before install review.',
  'plugins.uninstall': 'Remove a plugin installed from a local folder on a machine.',
  'plugins.enable': 'Enable a plugin for the Account or this Machine. Machine scope is the default.',
  'plugins.disable': 'Disable a plugin for the Account or this Machine, preserving retained data and resource review. Machine scope is the default.',
  'plugins.rollback': 'Restore the previous installed plugin version through its machine lifecycle owner.',
  'plugins.trust.forget': 'Remove the machine’s retained trust for an installed plugin.',
  'plugins.update_policy.set': 'Change whether an installed plugin admits explicit updates.',
  'plugins.dev.submit': 'Register a local plugin source with the daemon-owned development cycle, which watches and applies source changes.',
  'plugins.dev.unregister': 'Unregister an exact explicit source root from the daemon-owned development cycle.',
  'plugins.dev.install': 'Prepare external plugin-author dependencies through the managed runtime.',
  'plugins.dev.typecheck': 'Run the managed TypeScript check for an external plugin-author source.',
  'plugins.dev.build': 'Build an external plugin-author source through the managed runtime.',
  'plugins.dev.test': 'Run the external plugin-author test command through the managed runtime.',
  'plugins.dev.publication.inspect': 'Read the selected project, public registry profiles and published version history.',
  'plugins.dev.publication.prepare': 'Prepare the reviewed plugin metadata and archive for publication.',
  'plugins.dev.publish': 'Publish a reviewed plugin archive publicly to npm and perform explicitly selected GitHub effects.',
  'plugins.dev.publication.status': 'Check one exact package version and archive integrity without uploading or retrying.',
  'plugins.doctor': 'Evaluate and diagnose an external plugin-author source.',
  'plugins.pack': 'Validate and package a local plugin into an installable archive.',
  'plugins.reload': 'Load a plugin you are developing again, so your latest changes take effect.',
  'plugins.list': 'List installed plugins plus daemon-owned pending changes with the issued ids needed to rejoin them. Pass projection "summary" to omit each plugin\'s per-contribution detail.',
  'plugins.change.status': 'Read one daemon-issued pending plugin change without creating or deciding it.',
  'plugins.change.decline': 'Answer no to one daemon-issued plugin review, releasing its prepared change without applying it.',
  'plugins.logs.read': 'Read one page of a plugin\'s structured invocation logs on one Machine, optionally narrowed to one invocation or correlation id. Pass the returned cursor and logId to read the next page.',
});

/**
 * What a present user is confirming, named by the exact source or plugin it acts on. Without it the
 * confirmation fell back to the Action title and asked "Submit plugin development snapshot." about
 * a folder it never named.
 */
export const PLUGIN_DEV_LOOP_APPROVAL_SUMMARIES: Readonly<Partial<Record<PluginDevLoopActionIdV1,
  (subject: string, input: unknown, context?: ApprovalPresentationContext) => string>>> = Object.freeze({
  'plugins.scaffold': (subject, _input, context) => phrase(context, 'Create a new plugin in {subject}', { subject }),
  'plugins.uninstall': (subject, input) => (input as Readonly<{ deleteData?: unknown }>).deleteData === true
    ? `Remove ${subject} and delete its data on this machine. This can't be undone`
    : `Remove ${subject} from this machine. Its data and connections are kept`,
  'plugins.trust.forget': (subject, _input, context) => phrase(context, 'Forget this machine’s trust for {subject}', { subject }),
  'plugins.dev.submit': (subject, _input, context) => phrase(context, 'Build and run the plugin in {subject}, and reload it whenever its files change', { subject }),
  'plugins.dev.unregister': (subject, _input, context) => phrase(context, 'Stop developing the plugin in {subject}', { subject }),
  'plugins.dev.install': (subject, _input, context) => phrase(context, 'Install the dependencies of the plugin in {subject}', { subject }),
  'plugins.dev.typecheck': (subject, _input, context) => phrase(context, 'Typecheck the plugin in {subject}', { subject }),
  'plugins.dev.build': (subject, _input, context) => phrase(context, 'Build the plugin in {subject}', { subject }),
  'plugins.dev.test': (subject, _input, context) => phrase(context, 'Run the tests of the plugin in {subject}', { subject }),
  'plugins.dev.publish': (subject, _input, context) => phrase(context, 'Publish the reviewed plugin in {subject} publicly to npm and perform the selected GitHub effects', { subject }),
  'plugins.doctor': (subject, _input, context) => phrase(context, 'Diagnose the plugin in {subject}', { subject }),
  'plugins.pack': (subject, _input, context) => phrase(context, 'Package the plugin in {subject} into an installable archive', { subject }),
  'plugins.reload': (subject, _input, context) => phrase(context, 'Reload {subject} so its latest changes take effect', { subject }),
});

export function readPluginDevLoopApprovalSubject(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const value = input as Record<string, unknown>;
  for (const key of ['projectRoot', 'locator', 'targetDir', 'pluginId'] as const) {
    const candidate = value[key];
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return null;
}

const personDescriptions: Partial<Record<PluginDevLoopActionIdV1, string>> = {
  'plugins.change.status': 'Check the current state of a pending plugin change.',
  'plugins.change.decline': 'Turn down a plugin install or update you were asked to review.',
  'plugins.dev.build': 'Build the selected plugin’s source into its development output.',
  'plugins.dev.publication.inspect': 'See the plugin project’s registry choices and published version history.',
  'plugins.dev.publication.prepare': 'Prepare the reviewed plugin archive and its metadata for publishing.',
  'plugins.dev.publication.status': 'Check whether the selected version was published and whether its archive matches.',
  'plugins.dev.publish': 'Publish the reviewed plugin archive publicly to npm and apply any selected GitHub changes.',
  'plugins.dev.test': 'Run the selected plugin author’s test command.',
  'plugins.dev.typecheck': 'Check the selected plugin source for TypeScript errors.',
  'plugins.disable': 'Disable the installed plugin for your Account or selected Machine while keeping its data.',
  'plugins.doctor': 'Check the plugin source and report problems that affect development.',
  'plugins.enable': 'Enable the installed plugin for your Account or the selected Machine.',
  'plugins.git.preview': 'See the exact Git revision and plugin contents on the selected Machine before installing.',
  'plugins.install': 'Review and request installation of the selected marketplace or local plugin.',
  'plugins.list': 'See installed plugins and any pending changes on the selected Machine.',
  'plugins.logs.read': 'Read the selected Machine’s plugin logs, optionally for a specific invocation.',
  'plugins.pack': 'Validate a local plugin and create an installable archive.',
  'plugins.reload': 'Reload the development plugin to use its latest available code.',
  'plugins.rollback': 'Restore the previous installed version of the selected plugin.',
  'plugins.scaffold': 'Create starter files for a plugin on the selected Machine.',
  'plugins.trust.forget': 'Remove this Machine’s saved trust decision for the selected plugin.',
  'plugins.update_policy.set': 'Change whether the installed plugin can receive explicit updates.',
};

function isPluginInstallPreview(input: unknown): boolean {
  return typeof input === 'object' && input !== null && 'dryRun' in input && input.dryRun === true;
}

export function isInstalledPluginUpdate(input: unknown): boolean {
  if (typeof input !== 'object' || input === null || !('source' in input)) return false;
  const source = input.source;
  return typeof source === 'object' && source !== null && 'kind' in source && source.kind === 'installed';
}

export const PLUGIN_CHANGE_DECLINE_SURFACE = { id: 'plugins.change.decline', surfaces: { api: false } } as const;

export function createPluginDevLoopActionSpec(actionId: PluginDevLoopActionIdV1): PreNormalizedActionSpec {
  const describeApproval = PLUGIN_DEV_LOOP_APPROVAL_SUMMARIES[actionId];
  const isRead = actionId === 'plugins.list' || actionId === 'plugins.change.status' || actionId === 'plugins.logs.read' || actionId === 'plugins.git.preview'
    || actionId === 'plugins.dev.publication.inspect' || actionId === 'plugins.dev.publication.status';
  const isPublication = actionId === 'plugins.dev.publish' || actionId.startsWith('plugins.dev.publication.');
  const isPreparation = actionId === 'plugins.dev.publication.prepare';
  // Only the App that showed a review answers it: no Agent, MCP, CLI or API caller decides for the person.
  const isDecline = actionId === PLUGIN_CHANGE_DECLINE_SURFACE.id;
  const isLifecycle = actionId === 'plugins.enable' || actionId === 'plugins.disable' || actionId === 'plugins.rollback'
    || actionId === 'plugins.trust.forget' || actionId === 'plugins.update_policy.set';
  const isInspectorUiAction = actionId === 'plugins.list'
    || actionId === 'plugins.scaffold'
    || actionId === 'plugins.uninstall'
    || isLifecycle
    || actionId === 'plugins.install'
    || actionId === 'plugins.git.preview'
    || actionId === 'plugins.reload'
    || actionId === 'plugins.change.status'
    || isDecline
    || actionId === 'plugins.dev.submit'
    || actionId === 'plugins.dev.unregister'
    || actionId === 'plugins.dev.test'
    || actionId === 'plugins.pack'
    || isPublication;
  const inputSchema = PluginDevLoopActionInputSchemas[actionId];

  return {
    id: actionId, executionPlacement: 'machine',
    ...(actionId === 'plugins.enable' || actionId === 'plugins.disable' ? {
      executionPlacementForInput: (input: unknown) => (actionId === 'plugins.disable'
        ? PluginDisableActionInputSchema.parse(input) : PluginEnableActionInputSchema.parse(input)).scope === 'account'
        ? 'account' as const : 'machine' as const,
    } : {}),
    originalExecution: { daemonIngressSurfaces: ['cli', 'ui'] },
    approval: isRead
      ? { result: 'required' }
      : { result: 'optional', flow: 'deferred' },
    ...PLUGIN_DEV_LOOP_ACTION_PRESENTATION[actionId],
    ...(actionId === 'plugins.uninstall' ? { confirmVerb: { key: 'settingsPlugins.uninstall', fallback: 'Uninstall' } }
      : actionId === 'plugins.trust.forget' ? { confirmVerb: { key: 'settingsPlugins.forgetTrust', fallback: 'Forget trust' }, irreversible: true as const }
        : actionId === 'plugins.install' ? { confirmVerb: { key: 'common.install', fallback: 'Install' },
          // A finished request still names the source and Machine the person reviewed.
          approvalPresentation: { retainInputOnSettlement: true as const } } : {}),
    description: PLUGIN_DEV_LOOP_ACTION_DESCRIPTIONS[actionId],
    ...(describeApproval ? { approvalPresentation: { summary: (input: unknown, context) => {
      const subject = readPluginDevLoopApprovalSubject(input);
      return subject ? describeApproval(subject, input, context) : null;
    } } } : {}),
    safety: isRead || isPreparation || isDecline ? 'safe' : 'danger',
    placements: [],
    bindings: {
      mcpToolName: actionId.replaceAll('.', '_'),
    },
    surfaces: {
      ui: isInspectorUiAction,
      voice: false,
      agent: !isDecline,
      mcp: !isDecline,
      cli: !isDecline,
      rpc: false,
      ...(isDecline ? PLUGIN_CHANGE_DECLINE_SURFACE.surfaces : {}),
    },
    returnsContent: actionId === 'plugins.dev.publication.inspect' ? 'files' : 'none',
    sideEffectClass: actionId === 'plugins.uninstall' || actionId === 'plugins.trust.forget' ? 'danger' : isRead ? 'read' : 'write',
    // Working on a plugin's own source folder keeps nothing for the Account; installing, trusting and publishing do.
    changesAccount: !isRead && !isPreparation && !['plugins.scaffold', 'plugins.doctor', 'plugins.pack',
      'plugins.dev.typecheck', 'plugins.dev.build', 'plugins.dev.test'].includes(actionId),
    ...(isPreparation || isDecline ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    ...(actionId === 'plugins.dev.publish' ? { approvalPolicy: { agentDefault: 'egress' as const, uiConfirmation: 'policy' as const }, irreversible: true as const } : {}),
    ...(actionId === 'plugins.dev.publish' ? { hostReviewedChildren: pluginPublicationReviewedChildren } : {}),
    ...(actionId === 'plugins.reload' || actionId === 'plugins.scaffold' || isLifecycle && actionId !== 'plugins.trust.forget'
      ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
    ...(actionId === 'plugins.uninstall' || actionId === 'plugins.trust.forget' ? { approvalPolicy: { uiConfirmation: 'policy' as const } } : {}),
    ...(actionId === 'plugins.install' ? {
      // Installing asks once, except when the person types the command (`typedCommandActionIds`);
      // people can change that through Action settings.
      // A preview installs nothing, so there is nothing to agree to. It reads the manifest; a plugin written
      // in code is evaluated only when a person asked (`installPluginFromLocator`).
      safetyForInput: (input: unknown) => isPluginInstallPreview(input) ? 'safe' as const : 'danger' as const,
      approvalPolicy: {
        uiConfirmation: 'policy' as const,
        uiConfirmationForInput: (input: unknown) => !isPluginInstallPreview(input),
      },
      cli: {
        acceptsServerId: true as const,
        commands: [
          { path: ['plugins', 'install'], positionals: ['path'], visibility: 'canonical' as const },
          { path: ['plugins', 'update'], positionals: ['pluginId'], visibility: 'alias' as const },
          { path: ['plugins', 'marketplace', 'install'], positionals: ['sourceId', 'pluginId'], visibility: 'alias' as const },
        ],
        inputSchema: PluginInstallCliInputSchema,
        flagAliases: [{ path: 'sdkRegistryOrigin', aliases: ['--sdk-registry'] }, { path: 'packageName', aliases: ['--package'] }, { path: 'machineId', aliases: ['--machine'] }],
        bindInput: (value: unknown, context: ActionCliBindContext) => {
          const input = PluginInstallCliInputSchema.parse(value);
          if (context.commandPath?.[1] === 'update') {
            if (input.path !== undefined || input.sourceId !== undefined || input.version !== undefined
              || input.packageName !== undefined || input.kind !== undefined || input.dev !== undefined || input.dryRun !== undefined
              || input.force !== undefined || input.selector !== undefined || input.integrity !== undefined || input.sdkRegistryOrigin !== undefined) {
              throw new Error('Plugin updates accept an installed plugin id and optional Machine selection.');
            }
            return { machineId: input.machineId,
              source: input.pluginId === undefined ? undefined : { kind: 'installed', pluginId: input.pluginId } };
          }
          if (context.commandPath?.includes('marketplace')) {
            if (input.path !== undefined || input.kind !== undefined || input.dev !== undefined
              || input.dryRun !== undefined || input.force !== undefined || input.selector !== undefined
              || input.integrity !== undefined || input.sdkRegistryOrigin !== undefined) {
              throw new Error('Marketplace installs accept an exact source, plugin, version and Machine selection.');
            }
            const { sourceId, pluginId, version, packageName } = input;
            return { machineId: input.machineId,
              source: [sourceId, pluginId, version, packageName].some(field => field !== undefined)
                ? { kind: 'marketplace', sourceId, pluginId, version, ...(packageName === undefined ? {} : { packageName }) }
                : undefined };
          }
          if (input.sourceId !== undefined || input.pluginId !== undefined || input.version !== undefined || input.packageName !== undefined) {
            throw new Error('Marketplace listing fields require plugins marketplace install.');
          }
          const { sourceId: _sourceId, pluginId: _pluginId, version: _version, packageName: _packageName, ...local } = input;
          if (!local.kind && local.path) {
            let archivePath = local.path;
            try { archivePath = new URL(local.path).pathname; } catch { /* Local paths have no URL pathname. */ }
            if (/\.(?:tar\.gz|tgz|tar\.xz|zip)$/iu.test(archivePath)) return { ...local, kind: 'archive' };
          }
          return local;
        },
      },
    } : actionId === 'plugins.uninstall' ? {
      cli: {
        acceptsServerId: true as const,
        commands: [{ path: ['plugins', 'uninstall'], positionals: ['pluginId'], visibility: 'canonical' as const }],
        inputSchema: lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(PluginUninstallActionInputSchema, { yes: z.optional(z.boolean()) }))),
        flagAliases: [{ path: 'yes', aliases: ['-y'] }],
        bindInput: (value: unknown) => {
          const input = readRecord(value);
          if (input.deleteData && !input.yes) throw new Error('Destructive plugin data removal requires --yes confirmation.');
          const { yes: _yes, ...canonical } = input;
          return canonical;
        },
      },
    } : isLifecycle ? {
      cli: {
        acceptsServerId: true as const,
        commands: [{ path: actionId.split('.').map(segment => segment.replaceAll('_', '-')), positionals: ['pluginId'], visibility: 'canonical' as const }],
        flagAliases: [{ path: 'machineId', aliases: ['--machine'] }],
      },
    } : {}),
    outputSchema: PluginDevLoopActionOutputSchemas[actionId],
    ...(PluginDevLoopActionOutputSchemas[actionId] === PluginDevLoopActionOutputSchema ? {
      sessionAllowedOutcome(result) {
        if (!result.ok) return;
        const settled = PluginDevLoopOrdinaryActionOutputSchema.safeParse(result.result);
        if (!settled.success || !settled.data.ok || settled.data.dryRun === true) return;
        if (settled.data.kind === 'plugins_install') {
          return settled.data.outcome === 'applied' && settled.data.alreadyInstalled !== true ? 'done' : undefined;
        }
        // These successful diagnostic commands report the state of a plugin.
        if (settled.data.kind === 'plugins_doctor' || settled.data.kind === 'plugins_dev_typecheck' || settled.data.kind === 'plugins_dev_test') return;
        if (settled.data.outcome !== 'failed') return 'done';
      },
    } : {}),
    inputSchema,
    inputHints: { description: personDescriptions[actionId], fields: PLUGIN_DEVELOPMENT_INPUT_FIELDS[actionId] },
  };
}
