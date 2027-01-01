import { lazyActionSpecArray } from '../../../actions/lazyActionSpecValue.js';
import { lazyZodSchema } from '../../../lazyZodSchema.js';
import { z } from '../../../zodRuntimePolicy.js';

import {
  PluginContributionIdentityV1Schema,
  PluginContributionLocalIdSchema,
  buildQualifiedPluginContributionKey,
  type PluginContributionIdentityV1,
} from '../../contributionIdentity.js';
import { PluginIdSchema } from '../../pluginId.js';
import {
  PluginUiSurfacePlacementV1Schema,
  type PluginUiSurfacePlacementV1,
} from '../../ui/surfaceContextPlacement.js';
import { PluginUiPlatformV1Schema, type PluginUiPlatformV1 } from './compatibility.js';
import { PluginUiRendererChainBindingV1Schema } from './rendererChainBinding.js';
import { PluginSurfaceTargetV1Schema, type PluginSurfaceTargetV1 } from './surfaceTargets.js';
import { asProtocolZod } from "../../actions/internalProtocolZodAdapter.js";

/**
 * The canonical registry for public plugin-UI destinations. Authored V2 views
 * name a container and target directly; this module admits that pair and
 * produces the sole normalized binding consumed by projection and hosts.
 */
export const PluginUiTargetKindV1Schema = lazyZodSchema(() => z.enum([
  'app',
  'session',
  'project',
  'machine',
  'deploymentEnvironment',
  'browser',
  'services',
]));
export type PluginUiTargetKindV1 = z.infer<typeof PluginUiTargetKindV1Schema>;

export type PluginUiInlineSurfacePresentationV1 = 'content' | 'fill';

const ALL_UI_SURFACE_PLATFORMS: readonly PluginUiPlatformV1[] = lazyActionSpecArray(() => (Object.freeze([
  ...PluginUiPlatformV1Schema.options,
])));

/**
 * Exact host-owned inline roles. This is admission, not a generic author slot,
 * and it is the sole authority for the role vocabulary: the role enum, the
 * destination exclusion, the authored-`ui.views` classification and the
 * role/presentation mount union below are all derived from these rows rather
 * than repeated as parallel lists.
 *
 * `authoredIn` records which authoring family may declare the role, because an
 * inline role is not automatically a `ui.views` container: Session info
 * sections keep their own `contributes.sessionInfoSections` family.
 */
export const PLUGIN_UI_INLINE_SURFACE_SLOTS_V1 = Object.freeze({
  workflowMissedEntry: Object.freeze({
    role: 'workflowMissedEntry' as const,
    targets: Object.freeze({ app: 'appSurface' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  reviewFinding: Object.freeze({
    role: 'reviewFinding' as const,
    targets: Object.freeze({ app: 'appSurface' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  reviewEngineOptions: Object.freeze({
    role: 'reviewEngineOptions' as const,
    targets: Object.freeze({ app: 'appSurface' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  agentSettings: Object.freeze({
    role: 'agentSettings' as const,
    targets: Object.freeze({ app: 'appSurface' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  /** SCM supplies branch-discovery input; the Session contribution owns linked status. */
  scmPullRequest: Object.freeze({
    role: 'scmPullRequest' as const,
    targets: Object.freeze({ session: 'sessionPane' as const, app: 'appSurface' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  sessionSubagentLaunch: Object.freeze({
    role: 'sessionSubagentLaunch' as const,
    targets: Object.freeze({ session: 'sessionPane' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  sessionSubagentDetails: Object.freeze({
    role: 'sessionSubagentDetails' as const,
    targets: Object.freeze({ session: 'sessionPane' as const }),
    presentations: Object.freeze(['content', 'fill'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  sessionInfoSection: Object.freeze({
    role: 'sessionInfoSection' as const,
    targets: Object.freeze({ session: 'sessionPane' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'contributes.sessionInfoSections' as const,
  }),
  /** Inline section inside a Session's Work tab (`SessionWorkView`). */
  sessionWorkSection: Object.freeze({
    role: 'sessionWorkSection' as const,
    targets: Object.freeze({ session: 'sessionPane' as const }),
    presentations: Object.freeze(['content'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
  /**
   * Universal configured content. Session/App/Project name executable data contexts,
   * while the hosting surface owns placement. `content` covers a framed card whose host
   * owns bounds and scrolling; `fill` covers the expanded/focused host where
   * the surface owns its own content scroll. Compactness is measured host
   * geometry already carried by the generic surface context, so it is
   * deliberately not a public presentation value.
   */
  widget: Object.freeze({
    role: 'widget' as const,
    targets: Object.freeze({ session: 'sessionPane' as const, app: 'appSurface' as const, project: 'projectSurface' as const }),
    presentations: Object.freeze(['content', 'fill'] as const),
    platforms: ALL_UI_SURFACE_PLATFORMS,
    authoredIn: 'ui.views' as const,
  }),
});

export type PluginUiInlineSurfaceRoleV1 = keyof typeof PLUGIN_UI_INLINE_SURFACE_SLOTS_V1;
const PLUGIN_UI_INLINE_SURFACE_ROLE_IDS_V1 = Object.freeze(
  Object.keys(PLUGIN_UI_INLINE_SURFACE_SLOTS_V1) as [
    PluginUiInlineSurfaceRoleV1,
    ...PluginUiInlineSurfaceRoleV1[],
  ],
);
export const PluginUiInlineSurfaceRoleV1Schema = lazyZodSchema(() => z.enum(PLUGIN_UI_INLINE_SURFACE_ROLE_IDS_V1));

/**
 * Physical host vocabulary. This is intentionally broader than destinations:
 * the inline roles share the same physical host but are not navigation
 * containers. Consumers that make a destination decision must use
 * `PluginUiDestinationContainerV1` instead.
 */
export const PluginUiContainerV1Schema = lazyZodSchema(() => z.enum([
  'appPage',
  'settingsPage',
  'rightSidebarTab',
  'rightPane',
  'detailsTab',
  'detailsPane',
  'bottomPane',
  'browserPanel',
  'servicesPanel',
  ...PLUGIN_UI_INLINE_SURFACE_ROLE_IDS_V1,
]));
export type PluginUiContainerV1 = z.infer<typeof PluginUiContainerV1Schema>;

export const PluginUiDestinationContainerV1Schema = lazyZodSchema(() => (<const Values extends readonly string[], const Excluded extends readonly Values[number][]>(values: Values, excluded: Excluded) => { for (const value of excluded) if (!values.includes(value)) throw new Error(`Key ${value} not found in enum`); return z.enum(values.filter((value): value is Exclude<Values[number], Excluded[number]> => !excluded.some(item => item === value))); })(PluginUiContainerV1Schema.options, PLUGIN_UI_INLINE_SURFACE_ROLE_IDS_V1));
export type PluginUiDestinationContainerV1 = z.infer<
  typeof PluginUiDestinationContainerV1Schema
>;

/**
 * The inline roles a plugin may declare through `ui.views`. `settingsPage`
 * remains a real host container, but its declaration is owned exclusively by
 * `ui.settingsPages`, and `sessionInfoSection` by `contributes.sessionInfoSections`.
 * Keeping both distinctions structural — and Registry-derived — makes the
 * generated public JSON schema, the canonical parser and every projection
 * classify the same declarations.
 */
export type PluginUiAuthoredViewInlineSurfaceRoleV1 = {
  [Role in PluginUiInlineSurfaceRoleV1]:
    (typeof PLUGIN_UI_INLINE_SURFACE_SLOTS_V1)[Role]['authoredIn'] extends 'ui.views'
      ? Role
      : never;
}[PluginUiInlineSurfaceRoleV1];
type PluginUiNonAuthoredViewInlineSurfaceRoleV1 = Exclude<
  PluginUiInlineSurfaceRoleV1,
  PluginUiAuthoredViewInlineSurfaceRoleV1
>;
const PLUGIN_UI_NON_AUTHORED_VIEW_INLINE_SURFACE_ROLE_IDS_V1 = Object.freeze(
  PLUGIN_UI_INLINE_SURFACE_ROLE_IDS_V1.filter((role) => (
    PLUGIN_UI_INLINE_SURFACE_SLOTS_V1[role].authoredIn !== 'ui.views'
  )),
) as readonly PluginUiNonAuthoredViewInlineSurfaceRoleV1[];

/**
 * `ui.views` is the one authored spelling for both destination and inline
 * views. Its parsed binding arm, rather than this input vocabulary, decides
 * whether a view is navigable.
 */
export const PluginUiViewContainerV1Schema = lazyZodSchema(() => (<const Values extends readonly string[], const Excluded extends readonly Values[number][]>(values: Values, excluded: Excluded) => { for (const value of excluded) if (!values.includes(value)) throw new Error(`Key ${value} not found in enum`); return z.enum(values.filter((value): value is Exclude<Values[number], Excluded[number]> => !excluded.some(item => item === value))); })(PluginUiContainerV1Schema.options, [
  'settingsPage' as const,
  ...PLUGIN_UI_NON_AUTHORED_VIEW_INLINE_SURFACE_ROLE_IDS_V1,
]));
export type PluginUiViewContainerV1 = z.infer<typeof PluginUiViewContainerV1Schema>;

/**
 * The one classification every `ui.views` producer, parser and projection asks
 * instead of comparing role names. A caller that needs "is this authored view
 * an inline surface rather than a destination" must call this, so adding a row
 * above cannot silently drop the role from a consumer's hardcoded pair test.
 */
export function isPluginUiAuthoredViewInlineSurfaceRoleV1(
  container: unknown,
): container is PluginUiAuthoredViewInlineSurfaceRoleV1 {
  const parsed = PluginUiInlineSurfaceRoleV1Schema.safeParse(container);
  return parsed.success
    && PLUGIN_UI_INLINE_SURFACE_SLOTS_V1[parsed.data].authoredIn === 'ui.views';
}

/**
 * The correlated role/presentation pair an inline host may mount. Derived from
 * each row's declared `presentations` so a host cannot mount a pair the
 * Registry does not admit. Runtime callers still validate through
 * `resolvePluginUiInlineSurfaceSlotV1`: compile-time derivation is not
 * boundary validation.
 */
export type PluginUiInlineSurfaceMountV1 = {
  [Role in PluginUiInlineSurfaceRoleV1]: Readonly<{
    role: Role;
    presentation: (typeof PLUGIN_UI_INLINE_SURFACE_SLOTS_V1)[Role]['presentations'][number];
  }>;
}[PluginUiInlineSurfaceRoleV1];

export function resolvePluginUiInlineSurfaceSlotV1(
  role: unknown,
  presentation: unknown,
  targetKind: unknown = 'session',
): Readonly<{
  role: PluginUiInlineSurfaceRoleV1;
  targetKind: 'session' | 'app' | 'project';
  presentation: PluginUiInlineSurfacePresentationV1;
  surfaceContextPlacement: 'sessionPane' | 'appSurface' | 'projectSurface';
  platforms: readonly PluginUiPlatformV1[];
}> | null {
  const parsedRole = PluginUiInlineSurfaceRoleV1Schema.safeParse(role);
  if (!parsedRole.success || (presentation !== 'content' && presentation !== 'fill')) return null;
  if (targetKind !== 'session' && targetKind !== 'app' && targetKind !== 'project') return null;
  const slot = PLUGIN_UI_INLINE_SURFACE_SLOTS_V1[parsedRole.data];
  if (!(slot.presentations as readonly string[]).includes(presentation)) return null;
  const placement = (slot.targets as Partial<Record<'session' | 'app' | 'project', 'sessionPane' | 'appSurface' | 'projectSurface'>>)[targetKind];
  if (!placement) return null;
  return Object.freeze({
    role: slot.role,
    targetKind,
    presentation,
    surfaceContextPlacement: placement,
    platforms: slot.platforms,
  });
}

export const PluginUiDestinationInstancePolicyV1Schema = lazyZodSchema(() => z.enum([
  'singleton',
  'multiple',
]));
export type PluginUiDestinationInstancePolicyV1 =
  z.infer<typeof PluginUiDestinationInstancePolicyV1Schema>;

export type PluginUiDestinationCollisionDomainV1<
  TContainer extends PluginUiDestinationContainerV1 = PluginUiDestinationContainerV1,
  TTargetKind extends PluginUiTargetKindV1 = PluginUiTargetKindV1,
> = Readonly<{
  container: TContainer;
  targetKind: TTargetKind;
}>;

export const PluginUiRightSidebarScopeV1Schema = lazyZodSchema(() => z.enum([
  'app',
  'session',
  'project',
]));
export type PluginUiRightSidebarScopeV1 = z.infer<typeof PluginUiRightSidebarScopeV1Schema>;

export type PluginUiDestinationBindingSlotV1<
  TContainer extends PluginUiDestinationContainerV1 = PluginUiDestinationContainerV1,
  TTargetKind extends PluginUiTargetKindV1 = PluginUiTargetKindV1,
  TInstancePolicy extends PluginUiDestinationInstancePolicyV1 = PluginUiDestinationInstancePolicyV1,
> = Readonly<{
  container: TContainer;
  targetKind: TTargetKind;
  /** The lossy host-API context vocabulary for this admitted host slot. */
  surfaceContextPlacement: PluginUiSurfacePlacementV1;
  platforms: readonly PluginUiPlatformV1[];
  collisionDomain: PluginUiDestinationCollisionDomainV1<TContainer, TTargetKind>;
  /** Present only for an admitted right-sidebar binding. */
  rightSidebarScope?: PluginUiRightSidebarScopeV1;
  /**
   * Every policy this slot can actually fulfill through its canonical launcher
   * and isolated mount. Slots are singleton unless the registry explicitly
   * proves a bounded instance-key path.
   *
   * The literal element type is preserved so the public authoring TYPE derives
   * the admitted policy from this same row. Widening it to the whole
   * vocabulary would leave TypeScript accepting a declaration the canonical
   * parser and the generated authoring schema both reject.
  */
  instancePolicies: readonly TInstancePolicy[];
}>;

const ALL_DESTINATION_PLATFORMS = ALL_UI_SURFACE_PLATFORMS;
const DESKTOP_DESTINATION_PLATFORMS: readonly PluginUiPlatformV1[] = Object.freeze([
  'desktop',
  'web',
]);

/**
 * Form factor is a host-runtime observation, not an authored/plugin wire
 * capability. Keeping it out of the binding schema preserves the existing
 * OS-level declaration contract while letting native tablet hosts apply the
 * same desktop/tablet rows as their multi-pane counterparts.
 */
export type PluginUiDestinationRuntimeFormFactorV1 = 'phone' | 'tablet';

function isNativePluginUiPlatformV1(platform: PluginUiPlatformV1): boolean {
  return platform === 'android' || platform === 'ios';
}

function hasDesktopTabletDestinationPlatformV1(
  platforms: readonly PluginUiPlatformV1[],
): boolean {
  return platforms.includes('desktop') || platforms.includes('web');
}

function isDesktopTabletOnlyDestinationBindingSlotV1(
  binding: Pick<PluginUiDestinationBindingV1, 'container' | 'targetKind'>,
): boolean {
  const slot = resolvePluginUiDestinationBindingSlotV1(binding.container, binding.targetKind);
  return slot !== null
    && slot.platforms.every((platform) => DESKTOP_DESTINATION_PLATFORMS.includes(platform));
}
const SINGLETON_DESTINATION_INSTANCE_POLICIES = Object.freeze([
  'singleton',
] as const) satisfies readonly PluginUiDestinationInstancePolicyV1[];
const INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES = Object.freeze([
  'singleton',
  'multiple',
] as const) satisfies readonly PluginUiDestinationInstancePolicyV1[];

function surfaceContextPlacementForDestinationBindingSlot(
  container: PluginUiDestinationContainerV1,
  targetKind: PluginUiTargetKindV1,
): PluginUiSurfacePlacementV1 {
  if (container === 'rightSidebarTab') return 'rightSidebarSurface';
  switch (targetKind) {
    case 'session':
      return 'sessionPane';
    case 'project':
      return 'projectSurface';
    case 'machine':
      return 'machineSurface';
    case 'deploymentEnvironment':
      return 'deploymentEnvironmentSurface';
    case 'app':
      return 'appSurface';
    case 'browser':
      return 'browserSurface';
    case 'services':
      return 'servicesSurface';
  }
}

function defineDestinationBindingSlot<
  const TContainer extends PluginUiDestinationContainerV1,
  const TTargetKind extends PluginUiTargetKindV1,
  const TInstancePolicies extends readonly PluginUiDestinationInstancePolicyV1[] =
    typeof SINGLETON_DESTINATION_INSTANCE_POLICIES,
>(
  container: TContainer,
  targetKind: TTargetKind,
  platforms: readonly PluginUiPlatformV1[],
  rightSidebarScope?: PluginUiRightSidebarScopeV1,
  instancePolicies: TInstancePolicies = SINGLETON_DESTINATION_INSTANCE_POLICIES as unknown as TInstancePolicies,
): PluginUiDestinationBindingSlotV1<TContainer, TTargetKind, TInstancePolicies[number]> {
  return Object.freeze({
    container,
    targetKind,
    surfaceContextPlacement: surfaceContextPlacementForDestinationBindingSlot(container, targetKind),
    platforms: Object.freeze([...platforms]),
    collisionDomain: Object.freeze({ container, targetKind }),
    ...(rightSidebarScope === undefined ? {} : { rightSidebarScope }),
    instancePolicies: Object.freeze([...instancePolicies]),
  });
}

/**
 * Explicit admitted target/container/platform rows. A missing row is a
 * fail-closed admission result, never an App fallback. Mounted-path proof is
 * owned by the closure test rather than embedded as UI implementation names in
 * these production routing/admission records.
 */
export const PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1 = Object.freeze([
    defineDestinationBindingSlot(
      'appPage',
      'app',
      ALL_DESTINATION_PLATFORMS,
    ),
    defineDestinationBindingSlot(
      'appPage',
      'project',
      ALL_DESTINATION_PLATFORMS,
    ),
    defineDestinationBindingSlot(
      'appPage',
      'machine',
      ALL_DESTINATION_PLATFORMS,
    ),
    defineDestinationBindingSlot(
      'appPage',
      'deploymentEnvironment',
      ALL_DESTINATION_PLATFORMS,
    ),
    defineDestinationBindingSlot(
      'settingsPage',
      'app',
      ALL_DESTINATION_PLATFORMS,
    ),
    defineDestinationBindingSlot(
      'rightSidebarTab',
      'app',
      ALL_DESTINATION_PLATFORMS,
      'app',
    ),
    defineDestinationBindingSlot(
      'rightSidebarTab',
      'session',
      ALL_DESTINATION_PLATFORMS,
      'session',
    ),
    defineDestinationBindingSlot(
      'rightSidebarTab',
      'project',
      DESKTOP_DESTINATION_PLATFORMS,
      'project',
    ),
    defineDestinationBindingSlot(
      'rightPane',
      'session',
      DESKTOP_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'rightPane',
      'project',
      DESKTOP_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'detailsTab',
      'app',
      ALL_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'detailsTab',
      'session',
      ALL_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'detailsTab',
      'project',
      ALL_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'detailsPane',
      'session',
      ALL_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'detailsPane',
      'project',
      ALL_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'bottomPane',
      'session',
      DESKTOP_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'bottomPane',
      'project',
      DESKTOP_DESTINATION_PLATFORMS,
      undefined,
      INSTANCE_KEYED_DESTINATION_INSTANCE_POLICIES,
    ),
    defineDestinationBindingSlot(
      'browserPanel',
      'browser',
      ALL_DESTINATION_PLATFORMS,
    ),
    defineDestinationBindingSlot(
      'servicesPanel',
      'services',
      ALL_DESTINATION_PLATFORMS,
    ),
  ] as const satisfies readonly PluginUiDestinationBindingSlotV1[]);

const DESTINATION_BINDING_SLOT_BY_KEY: ReadonlyMap<string, PluginUiDestinationBindingSlotV1> = new Map(
  PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1.map((slot) => [
    `${slot.container}\u0000${slot.targetKind}`,
    slot,
  ]),
);

function destinationBindingSlotKey(
  container: PluginUiDestinationContainerV1,
  targetKind: PluginUiTargetKindV1,
): string {
  return `${container}\u0000${targetKind}`;
}

export function resolvePluginUiDestinationBindingSlotV1(
  container: unknown,
  targetKind: unknown,
): PluginUiDestinationBindingSlotV1 | null {
  const parsedContainer = PluginUiDestinationContainerV1Schema.safeParse(container);
  const parsedTargetKind = PluginUiTargetKindV1Schema.safeParse(targetKind);
  if (!parsedContainer.success || !parsedTargetKind.success) return null;
  return DESTINATION_BINDING_SLOT_BY_KEY.get(
    destinationBindingSlotKey(parsedContainer.data, parsedTargetKind.data),
  ) ?? null;
}

export const PluginUiDestinationBindingInputV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  destinationId: asProtocolZod(PluginContributionLocalIdSchema),
  rendererId: asProtocolZod(PluginContributionLocalIdSchema),
  /** Ordered fallback candidates after the primary renderer. */
  fallbackRendererIds: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
  /**
   * Projection-time renderer inventory. It is deliberately input-only: the
   * normalized binding carries qualified identities, never a second registry.
   */
  availableRendererIds: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
  container: PluginUiDestinationContainerV1Schema,
  target: PluginSurfaceTargetV1Schema,
  instancePolicy: z._default(PluginUiDestinationInstancePolicyV1Schema, 'singleton'),
}));
export type PluginUiDestinationBindingInputV1 =
  z.input<typeof PluginUiDestinationBindingInputV1Schema>;

/**
 * One normalized, qualified UI binding. `target` remains the declaration
 * selector and is not a runtime target or execution authority; its actual
 * public facts are stamped by the incumbent destination/pane owner at open or
 * mount time.
 */
export type PluginUiDestinationBindingV1 = Readonly<{
  kind: 'destination';
  destination: PluginContributionIdentityV1;
  /** Authored primary followed by fallbacks, in declaration order. */
  rendererChain: readonly PluginContributionIdentityV1[];
  /** The currently admitted member of {@link rendererChain}. */
  renderer: PluginContributionIdentityV1;
  container: PluginUiDestinationContainerV1;
  target: PluginSurfaceTargetV1;
  targetKind: PluginUiTargetKindV1;
  /** Registry-owned host-API context classification; never a legacy surface id. */
  surfaceContextPlacement: PluginUiSurfacePlacementV1;
  instancePolicy: PluginUiDestinationInstancePolicyV1;
  platforms: readonly PluginUiPlatformV1[];
  rightSidebarScope?: PluginUiRightSidebarScopeV1;
}>;

/**
 * Projection only knows the OS-level runtime platform. Native desktop/tablet
 * rows must survive that first gate so the mounted host can apply its actual
 * phone/tablet observation. This is deliberately not final admission.
 */
export function isPluginUiDestinationBindingPotentiallySupportedOnPlatformV1(
  binding: Pick<PluginUiDestinationBindingV1, 'platforms'>,
  platform: PluginUiPlatformV1,
): boolean {
  return binding.platforms.includes(platform)
    || (isNativePluginUiPlatformV1(platform)
      && hasDesktopTabletDestinationPlatformV1(binding.platforms));
}

/** Projection-time counterpart of the physical-host admission predicate. */
export function isPluginUiSurfaceBindingPotentiallySupportedOnPlatformV1(
  binding: PluginUiSurfaceBindingV1,
  platform: PluginUiPlatformV1,
): boolean {
  return binding.kind === 'destination'
    ? isPluginUiDestinationBindingPotentiallySupportedOnPlatformV1(binding, platform)
    : binding.platforms.includes(platform);
}

/** Openable-content viewers mount in singleton details tabs. */
export function isPluginUiOpenableContentViewerSlotV1(slot: Readonly<{
  container: string;
  targetKind: string;
  instancePolicy?: string;
}>): boolean {
  return slot.container === 'detailsTab'
    && (slot.targetKind === 'session' || slot.targetKind === 'project' || slot.targetKind === 'app')
    && slot.instancePolicy === 'singleton';
}

/**
 * Final destination admission at a mounted host. Phone-sized web hosts and
 * native phones reject desktop/tablet-only rows; web and native tablets use
 * the incumbent multi-pane host path. Explicit native rows remain valid on
 * both phone and tablet form factors.
 * The incumbent File host may lend its private openable-content viewer purpose
 * to a singleton details tab; ordinary pane destinations keep the slot policy.
 */
export function isPluginUiDestinationBindingAdmittedAtRuntimeV1(input: Readonly<{
  binding: Pick<PluginUiDestinationBindingV1, 'container' | 'targetKind' | 'platforms'>
    & Partial<Pick<PluginUiDestinationBindingV1, 'instancePolicy'>>;
  platform: PluginUiPlatformV1;
  formFactor: PluginUiDestinationRuntimeFormFactorV1;
  /** Host-owned File viewer custody, never authored or serialized in a binding. */
  hostPurpose?: 'openableContentViewer';
}>): boolean {
  const openableContentViewer = input.hostPurpose === 'openableContentViewer'
    && isPluginUiOpenableContentViewerSlotV1(input.binding);
  if (input.binding.targetKind === 'app' && isPluginUiOpenableContentViewerSlotV1(input.binding)) {
    return openableContentViewer && input.binding.platforms.includes(input.platform);
  }
  // `platforms` on a serialized predecessor binding may be conservative. The
  // registry slot is the canonical authority for whether this is a
  // desktop/tablet-only destination, while the binding still controls the
  // exact platform it advertised.
  if (
    input.platform === 'web'
    && input.formFactor === 'phone'
    && isDesktopTabletOnlyDestinationBindingSlotV1(input.binding)
    && !openableContentViewer
  ) {
    return false;
  }

  return input.binding.platforms.includes(input.platform)
    || ((input.formFactor === 'tablet' || openableContentViewer)
      && isNativePluginUiPlatformV1(input.platform)
      && hasDesktopTabletDestinationPlatformV1(input.binding.platforms));
}

/**
 * The physical host has one platform-admission seam. Inline roles do not use
 * the destination phone/tablet exception because their registry rows declare
 * concrete supported platforms directly.
 */
export function isPluginUiSurfaceBindingAdmittedAtRuntimeV1(input: Readonly<{
  binding: PluginUiSurfaceBindingV1;
  platform: PluginUiPlatformV1;
  formFactor: PluginUiDestinationRuntimeFormFactorV1;
  hostPurpose?: 'openableContentViewer';
}>): boolean {
  const binding = input.binding;
  if (binding.kind !== 'destination') {
    return binding.platforms.includes(input.platform);
  }
  return isPluginUiDestinationBindingAdmittedAtRuntimeV1({
    binding,
    platform: input.platform,
    formFactor: input.formFactor,
    hostPurpose: input.hostPurpose,
  });
}

export function normalizePluginUiRendererChainV1(input: Readonly<{
  pluginId: string;
  rendererId: string;
  fallbackRendererIds?: readonly string[];
  availableRendererIds?: readonly string[];
}>): readonly PluginContributionIdentityV1[] | null {
  const binding = PluginUiRendererChainBindingV1Schema.safeParse({
    renderer: input.rendererId,
    fallbackRenderers: input.fallbackRendererIds,
  });
  if (!binding.success) return null;
  const rendererIds = [binding.data.renderer, ...(binding.data.fallbackRenderers ?? [])];
  if (
    input.availableRendererIds
    && rendererIds.some((rendererId) => !input.availableRendererIds!.includes(rendererId))
  ) {
    return null;
  }
  return Object.freeze(rendererIds.map((localId) => Object.freeze(
    PluginContributionIdentityV1Schema.parse({ pluginId: input.pluginId, localId }),
  )));
}

export function normalizePluginUiDestinationBindingV1(
  input: unknown,
): PluginUiDestinationBindingV1 | null {
  const parsed = PluginUiDestinationBindingInputV1Schema.safeParse(input);
  if (!parsed.success) return null;

  const targetKind = PluginUiTargetKindV1Schema.safeParse(parsed.data.target.kind);
  if (!targetKind.success) return null;
  const slot = resolvePluginUiDestinationBindingSlotV1(parsed.data.container, targetKind.data);
  if (!slot) return null;
  if (!slot.instancePolicies.includes(parsed.data.instancePolicy)) return null;

  const destination = PluginContributionIdentityV1Schema.parse({
    pluginId: parsed.data.pluginId,
    localId: parsed.data.destinationId,
  });
  const rendererChain = normalizePluginUiRendererChainV1({
    pluginId: parsed.data.pluginId,
    rendererId: parsed.data.rendererId,
    fallbackRendererIds: parsed.data.fallbackRendererIds,
    availableRendererIds: parsed.data.availableRendererIds,
  });
  if (!rendererChain) return null;
  const renderer = rendererChain[0]!;
  return Object.freeze({
    kind: 'destination',
    destination: Object.freeze(destination),
    rendererChain,
    renderer,
    container: slot.container,
    target: Object.freeze({ ...parsed.data.target }),
    targetKind: slot.targetKind,
    surfaceContextPlacement: slot.surfaceContextPlacement,
    instancePolicy: parsed.data.instancePolicy,
    platforms: slot.platforms,
    ...(slot.rightSidebarScope === undefined ? {} : { rightSidebarScope: slot.rightSidebarScope }),
  });
}

/**
 * The daemon-to-UI wire shape for a binding already normalized by this
 * registry. It validates every identity and slot-derived fact instead of letting a UI
 * reader treat an arbitrary `{ container, target }` record as an admitted
 * slot. Platform and method lists may be conservative predecessor subsets, but
 * can never advertise a value outside the current registry slot.
 */
export const PluginUiDestinationBindingV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('destination'),
  destination: asProtocolZod(PluginContributionIdentityV1Schema),
  rendererChain: z.array(asProtocolZod(PluginContributionIdentityV1Schema)).check(z.minLength(1)),
  renderer: asProtocolZod(PluginContributionIdentityV1Schema),
  container: PluginUiDestinationContainerV1Schema,
  target: PluginSurfaceTargetV1Schema,
  targetKind: PluginUiTargetKindV1Schema,
  surfaceContextPlacement: PluginUiSurfacePlacementV1Schema,
  instancePolicy: PluginUiDestinationInstancePolicyV1Schema,
  platforms: z.array(PluginUiPlatformV1Schema).check(z.minLength(1)),
  rightSidebarScope: z.optional(PluginUiRightSidebarScopeV1Schema),
}).check(z.superRefine((binding, ctx) => {
  const slot = resolvePluginUiDestinationBindingSlotV1(binding.container, binding.targetKind);
  if (!slot) {
    ctx.addIssue({
      code: "custom",
      path: ['container'],
      message: 'Plugin UI binding container and target kind do not identify an admitted slot.',
    });
    return;
  }
  if (binding.target.kind !== binding.targetKind) {
    ctx.addIssue({
      code: "custom",
      path: ['targetKind'],
      message: 'Plugin UI binding target kind must match its target selector.',
    });
  }
  if (!slot.instancePolicies.includes(binding.instancePolicy)) {
    ctx.addIssue({
      code: "custom",
      path: ['instancePolicy'],
      message: 'Plugin UI binding instance policy must be admitted by its registry slot.',
    });
  }
  if (binding.renderer.pluginId !== binding.destination.pluginId) {
    ctx.addIssue({
      code: "custom",
      path: ['renderer', 'pluginId'],
      message: 'Plugin UI binding destination and renderer must have the same plugin owner.',
    });
  }
  if (
    binding.rendererChain.some((renderer) => renderer.pluginId !== binding.destination.pluginId)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['rendererChain'],
      message: 'Plugin UI binding renderer chain must have the same plugin owner as its destination.',
    });
  }
  if (
    new Set(binding.rendererChain.map((renderer) => buildQualifiedPluginContributionKey(renderer))).size
    !== binding.rendererChain.length
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['rendererChain'],
      message: 'Plugin UI binding renderer chain must not repeat a renderer.',
    });
  }
  if (!binding.rendererChain.some((renderer) => (
    renderer.pluginId === binding.renderer.pluginId
    && renderer.localId === binding.renderer.localId
  ))) {
    ctx.addIssue({
      code: "custom",
      path: ['renderer'],
      message: 'Plugin UI binding selected renderer must be a member of its renderer chain.',
    });
  }
  if (binding.surfaceContextPlacement !== slot.surfaceContextPlacement) {
    ctx.addIssue({
      code: "custom",
      path: ['surfaceContextPlacement'],
      message: 'Plugin UI binding surface context placement must be registry-derived.',
    });
  }
  if (binding.rightSidebarScope !== slot.rightSidebarScope) {
    ctx.addIssue({
      code: "custom",
      path: ['rightSidebarScope'],
      message: 'Plugin UI binding right-sidebar scope must be registry-derived.',
    });
  }
  if (
    new Set(binding.platforms).size !== binding.platforms.length
    || binding.platforms.some((platform) => !slot.platforms.includes(platform))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['platforms'],
      message: 'Plugin UI binding platforms must be a unique registry-admitted subset.',
    });
  }
})));

/**
 * Inline bindings are physical mounts, not destinations. In particular they
 * carry a qualified surface identity and exact role but no destination,
 * collision domain, instance policy, pane state, or restoration identity.
 */
export const PluginUiInlineSurfaceBindingInputV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  surfaceId: asProtocolZod(PluginContributionLocalIdSchema),
  rendererId: asProtocolZod(PluginContributionLocalIdSchema),
  fallbackRendererIds: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
  availableRendererIds: z.optional(z.array(asProtocolZod(PluginContributionLocalIdSchema))),
  role: PluginUiInlineSurfaceRoleV1Schema,
  target: PluginSurfaceTargetV1Schema,
}));
export type PluginUiInlineSurfaceBindingInputV1 = z.input<
  typeof PluginUiInlineSurfaceBindingInputV1Schema
>;

export type PluginUiInlineSurfaceBindingV1 = Readonly<{
  kind: 'inline';
  surface: PluginContributionIdentityV1;
  role: PluginUiInlineSurfaceRoleV1;
  rendererChain: readonly PluginContributionIdentityV1[];
  renderer: PluginContributionIdentityV1;
  target: PluginSurfaceTargetV1;
  targetKind: 'session' | 'app' | 'project';
  surfaceContextPlacement: 'sessionPane' | 'appSurface' | 'projectSurface';
  platforms: readonly PluginUiPlatformV1[];
}>;

export function normalizePluginUiInlineSurfaceBindingV1(
  input: unknown,
): PluginUiInlineSurfaceBindingV1 | null {
  const parsed = PluginUiInlineSurfaceBindingInputV1Schema.safeParse(input);
  if (!parsed.success) return null;
  const slot = PLUGIN_UI_INLINE_SURFACE_SLOTS_V1[parsed.data.role];
  const placement = (slot.targets as Partial<Record<PluginUiTargetKindV1, PluginUiSurfacePlacementV1>>)[parsed.data.target.kind];
  if (!placement) return null;
  const rendererChain = normalizePluginUiRendererChainV1({
    pluginId: parsed.data.pluginId,
    rendererId: parsed.data.rendererId,
    fallbackRendererIds: parsed.data.fallbackRendererIds,
    availableRendererIds: parsed.data.availableRendererIds,
  });
  if (!rendererChain) return null;
  return Object.freeze({
    kind: 'inline',
    surface: Object.freeze(PluginContributionIdentityV1Schema.parse({
      pluginId: parsed.data.pluginId,
      localId: parsed.data.surfaceId,
    })),
    role: slot.role,
    rendererChain,
    renderer: rendererChain[0]!,
    target: Object.freeze({ ...parsed.data.target }),
    targetKind: parsed.data.target.kind as 'session' | 'app' | 'project',
    surfaceContextPlacement: placement as 'sessionPane' | 'appSurface' | 'projectSurface',
    platforms: slot.platforms,
  });
}

export const PluginUiInlineSurfaceBindingV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.literal('inline'),
  surface: asProtocolZod(PluginContributionIdentityV1Schema),
  role: PluginUiInlineSurfaceRoleV1Schema,
  rendererChain: z.array(asProtocolZod(PluginContributionIdentityV1Schema)).check(z.minLength(1)),
  renderer: asProtocolZod(PluginContributionIdentityV1Schema),
  target: PluginSurfaceTargetV1Schema,
  targetKind: z.enum(['session', 'app', 'project']),
  surfaceContextPlacement: z.enum(['sessionPane', 'appSurface', 'projectSurface']),
  platforms: z.array(PluginUiPlatformV1Schema).check(z.minLength(1)),
}).check(z.superRefine((binding, ctx) => {
  const slot = PLUGIN_UI_INLINE_SURFACE_SLOTS_V1[binding.role];
  const placement = (slot.targets as Partial<Record<PluginUiTargetKindV1, PluginUiSurfacePlacementV1>>)[binding.targetKind];
  if (binding.target.kind !== binding.targetKind || !placement) {
    ctx.addIssue({
      code: "custom",
      path: ['targetKind'],
      message: 'Plugin inline surface binding target kind must match its role.',
    });
  }
  if (binding.surfaceContextPlacement !== placement) {
    ctx.addIssue({
      code: "custom",
      path: ['surfaceContextPlacement'],
      message: 'Plugin inline surface binding context placement must be registry-derived.',
    });
  }
  if (binding.renderer.pluginId !== binding.surface.pluginId) {
    ctx.addIssue({
      code: "custom",
      path: ['renderer', 'pluginId'],
      message: 'Plugin inline surface and renderer must have the same plugin owner.',
    });
  }
  if (binding.rendererChain.some((renderer) => renderer.pluginId !== binding.surface.pluginId)) {
    ctx.addIssue({
      code: "custom",
      path: ['rendererChain'],
      message: 'Plugin inline surface renderer chain must have the same plugin owner.',
    });
  }
  if (
    new Set(binding.rendererChain.map((renderer) => buildQualifiedPluginContributionKey(renderer))).size
      !== binding.rendererChain.length
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['rendererChain'],
      message: 'Plugin inline surface renderer chain must not repeat a renderer.',
    });
  }
  if (!binding.rendererChain.some((renderer) => (
    renderer.pluginId === binding.renderer.pluginId
      && renderer.localId === binding.renderer.localId
  ))) {
    ctx.addIssue({
      code: "custom",
      path: ['renderer'],
      message: 'Plugin inline surface selected renderer must be a member of its renderer chain.',
    });
  }
  if (
    new Set(binding.platforms).size !== binding.platforms.length
      || binding.platforms.some((platform) => !slot.platforms.includes(platform))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ['platforms'],
      message: 'Plugin inline surface platforms must be a unique registry-admitted subset.',
    });
  }
})));

/** One physical-host binding grammar; its `kind` closes the two ownership arms. */
export const PluginUiSurfaceBindingV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  PluginUiDestinationBindingV1Schema,
  PluginUiInlineSurfaceBindingV1Schema,
]));
export type PluginUiSurfaceBindingV1 =
  | PluginUiDestinationBindingV1
  | PluginUiInlineSurfaceBindingV1;

/** Correlate an admitted binding without reconstructing authority from its id. */
export function isPluginUiInlineSurfaceBindingForSurfaceV1(
  binding: PluginUiSurfaceBindingV1,
  surface: PluginContributionIdentityV1,
  role: PluginUiInlineSurfaceRoleV1,
): binding is PluginUiInlineSurfaceBindingV1 {
  return binding.kind !== 'destination'
    && binding.surface.pluginId === surface.pluginId
    && binding.surface.localId === surface.localId
    && binding.role === role;
}

/**
 * Exact binding selector for a host that already knows its insertion slot and
 * projected renderer. It accepts no legacy placement name and does not infer
 * either identity from an id prefix.
 */
export const PluginUiDestinationBindingSelectorV1Schema = lazyZodSchema(() => z.strictObject({
  container: PluginUiDestinationContainerV1Schema,
  targetKind: PluginUiTargetKindV1Schema,
  pluginId: asProtocolZod(PluginIdSchema),
  rendererId: asProtocolZod(PluginContributionLocalIdSchema),
}));
export type PluginUiDestinationBindingSelectorV1 =
  z.infer<typeof PluginUiDestinationBindingSelectorV1Schema>;

export function matchesPluginUiDestinationBindingV1(
  binding: unknown,
  selector: unknown,
): binding is PluginUiDestinationBindingV1 {
  const parsedSelector = PluginUiDestinationBindingSelectorV1Schema.safeParse(selector);
  const parsedBinding = PluginUiDestinationBindingV1Schema.safeParse(binding);
  if (!parsedSelector.success || !parsedBinding.success) {
    return false;
  }
  const normalized = parsedBinding.data;
  return normalized.container === parsedSelector.data.container
    && normalized.targetKind === parsedSelector.data.targetKind
    && normalized.destination.pluginId === parsedSelector.data.pluginId
    && normalized.renderer.pluginId === parsedSelector.data.pluginId
    && normalized.renderer.localId === parsedSelector.data.rendererId;
}

/**
 * Select the first technically eligible renderer from a declaration-owned
 * chain. Projection supplies factual eligibility, but this registry owns the
 * chain's validation and declaration order so neither a destination nor a
 * targeted-Surface consumer can choose a later renderer merely because it
 * observed it first.
 */
const PluginUiRendererChainListV1Schema = lazyZodSchema(() =>
  z.array(asProtocolZod(PluginContributionIdentityV1Schema)).check(z.minLength(1)),
);

export function selectPluginUiRendererChainMemberV1(
  rendererChain: unknown,
  eligibleRendererIds: unknown,
): PluginContributionIdentityV1 | null {
  const parsedRendererChain = PluginUiRendererChainListV1Schema.safeParse(rendererChain);
  if (!parsedRendererChain.success || !Array.isArray(eligibleRendererIds)) return null;

  const rendererKeys = new Set<string>();
  for (const renderer of parsedRendererChain.data) {
    const key = buildQualifiedPluginContributionKey(renderer);
    if (rendererKeys.has(key)) return null;
    rendererKeys.add(key);
  }

  const eligibleRendererIdSet = new Set<string>();
  for (const rendererId of eligibleRendererIds) {
    const parsedRendererId = PluginContributionLocalIdSchema.safeParse(rendererId);
    if (!parsedRendererId.success || eligibleRendererIdSet.has(parsedRendererId.data)) {
      return null;
    }
    eligibleRendererIdSet.add(parsedRendererId.data);
  }

  const renderer = parsedRendererChain.data.find((candidate) => (
    eligibleRendererIdSet.has(candidate.localId)
  ));
  return renderer ? Object.freeze({ ...renderer }) : null;
}

export function selectPluginUiDestinationBindingRendererV1(
  binding: PluginUiDestinationBindingV1,
  eligibleRendererIds: unknown,
): PluginUiDestinationBindingV1 | null {
  const parsedBinding = PluginUiDestinationBindingV1Schema.safeParse(binding);
  if (!parsedBinding.success) return null;
  const renderer = selectPluginUiRendererChainMemberV1(
    parsedBinding.data.rendererChain,
    eligibleRendererIds,
  );
  if (!renderer) return null;
  return Object.freeze({
    ...binding,
    renderer,
  });
}

/** The same registry-owned renderer-chain ordering for an exact inline role. */
export function selectPluginUiInlineSurfaceBindingRendererV1(
  binding: PluginUiInlineSurfaceBindingV1,
  eligibleRendererIds: unknown,
): PluginUiInlineSurfaceBindingV1 | null {
  const parsedBinding = PluginUiInlineSurfaceBindingV1Schema.safeParse(binding);
  if (!parsedBinding.success) return null;
  const renderer = selectPluginUiRendererChainMemberV1(
    parsedBinding.data.rendererChain,
    eligibleRendererIds,
  );
  if (!renderer) return null;
  return Object.freeze({
    ...binding,
    renderer,
  });
}

/**
 * Settings pages are App-scoped destinations with one fixed host-owned
 * container. Keep that fixed target/container composition at the registry
 * boundary so Settings catalog code cannot invent a second binding normalizer.
 */
export const PluginUiSettingsPageBindingInputV1Schema = lazyZodSchema(() => z.strictObject({
  pluginId: asProtocolZod(PluginIdSchema),
  pageId: asProtocolZod(PluginContributionLocalIdSchema),
  rendererId: asProtocolZod(PluginContributionLocalIdSchema),
}));
export type PluginUiSettingsPageBindingInputV1 =
  z.input<typeof PluginUiSettingsPageBindingInputV1Schema>;

export function normalizePluginUiSettingsPageBindingV1(
  input: unknown,
): PluginUiDestinationBindingV1 | null {
  const parsed = PluginUiSettingsPageBindingInputV1Schema.safeParse(input);
  if (!parsed.success) return null;
  return normalizePluginUiDestinationBindingV1({
    pluginId: parsed.data.pluginId,
    destinationId: parsed.data.pageId,
    rendererId: parsed.data.rendererId,
    container: 'settingsPage',
    target: { kind: 'app' },
  });
}
