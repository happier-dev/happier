import { defineProtocolLiteral, defineProtocolObject, defineProtocolUnion, PluginUiResourceIntentV1Schema,
  type PluginUiResourceIntentV1, type ProtocolComposableSchema } from '@happier-dev/plugin-sdk/protocol';
import { TriageConfiguredSourceInstanceV1Schema, TriageConfiguredSourceConnectedAccountInstanceV1Schema,
  TriageConfiguredSourceCredentialInstanceV1Schema } from './instances.js';
import { isInternalTaskReferenceV1, TriageSourceEntryLocalRefV1Schema,
  TriageEntryLocatorV1Schema, type TriageEntryRefV1 } from './identity.js';
import { readTriageEntryRouteSegmentV1 } from './entryRoute.js';
import { TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1 } from './constants.js';
import { TriageSourceFailureV1Schema } from './diagnostics.js';

function resourceInput<I, O>(instance: ProtocolComposableSchema<I, O>) {
  return defineProtocolObject({ v: defineProtocolLiteral(1), instance, resource: PluginUiResourceIntentV1Schema }, { policy: 'closed' });
}

/** Optional exact URL lookup. Sources own URL semantics and immutable native identity. */
export const TriageResolveResourceInputV1Schema = resourceInput(TriageConfiguredSourceInstanceV1Schema);
export const TriageResolveResourceConnectedAccountInputV1Schema = resourceInput(TriageConfiguredSourceConnectedAccountInstanceV1Schema);
export const TriageResolveResourceCredentialInputV1Schema = resourceInput(TriageConfiguredSourceCredentialInstanceV1Schema);
export const TriageResolveResourceResultV1Schema = defineProtocolUnion([
  defineProtocolObject({ kind: defineProtocolLiteral('resolved'), localRef: TriageSourceEntryLocalRefV1Schema,
    locator: TriageEntryLocatorV1Schema }, { policy: 'closed' }),
  defineProtocolObject({ kind: defineProtocolLiteral('unavailable'), failure: TriageSourceFailureV1Schema }, { policy: 'closed' }),
]);
export type TriageResolveResourceResultV1 = ReturnType<typeof TriageResolveResourceResultV1Schema.parse>;

export const TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1 = 'resource-details';
export const TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1 = 'discussion-task-details';

const GITHUB_REPOSITORY_URL_PREFIX = 'https://github\\.com/[^/?#]+/[^/?#]+';
const GITHUB_ENTRY_URL_TAIL = '/[1-9][0-9]*(?:/[^?#]*)?(?:\\?[^#]*)?(?:#.*)?$';
const TRIAGE_RESOURCE_LINK_SPECS = [
  { kind: 'pullRequest' as const, urlPattern: `^${GITHUB_REPOSITORY_URL_PREFIX}/pull${GITHUB_ENTRY_URL_TAIL}` },
  { kind: 'issue' as const, urlPattern: `^${GITHUB_REPOSITORY_URL_PREFIX}/issues${GITHUB_ENTRY_URL_TAIL}` },
  { kind: 'securityAlert' as const, urlPattern: `^${GITHUB_REPOSITORY_URL_PREFIX}/security/(?:dependabot|code-scanning)${GITHUB_ENTRY_URL_TAIL}` },
].map((spec) => ({ ...spec, pattern: new RegExp(spec.urlPattern) }));

/** Provider URL offers; immutable entry identity remains the source's exact lookup. */
export function triageResourceLinks(destination: string) {
  return TRIAGE_RESOURCE_LINK_SPECS.map(({ kind, urlPattern }) => ({ kind, urlPattern, destination }));
}

/** The declared offers also recover an existing destination's URL discriminator. */
export function readTriageResourceIntent(url: string): PluginUiResourceIntentV1 | undefined {
  for (const spec of TRIAGE_RESOURCE_LINK_SPECS) {
    if (spec.pattern.test(url)) return { kind: spec.kind, url };
  }
  return undefined;
}

type TriageDetailsTabAddressV1 =
  | Readonly<{ kind: 'task'; entryRef: TriageEntryRefV1 }>
  | Readonly<{ kind: 'resource'; resource: PluginUiResourceIntentV1 }>
  | Readonly<{ kind: 'transient' }>;

/** The persisted tab discriminator holds a normal entry route or resource URL. Draft launches exist only in memory. */
export function readTriageDetailsTabAddressV1(
  destination: Readonly<{ pluginId: string; localId: string }>,
  instanceKey: string | undefined,
): TriageDetailsTabAddressV1 | null {
  if (destination.pluginId !== TRIAGE_SOURCES_TARGET_PLUGIN_ID_V1
    || (destination.localId !== TRIAGE_DISCUSSION_TASK_DETAILS_LOCAL_ID_V1
      && destination.localId !== TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1)) return null;

  if (instanceKey !== undefined) {
    const entryRef = readTriageEntryRouteSegmentV1(instanceKey);
    if (entryRef !== null && isInternalTaskReferenceV1(entryRef)) return { kind: 'task', entryRef };
    if (destination.localId === TRIAGE_RESOURCE_DETAILS_LOCAL_ID_V1) {
      const resource = readTriageResourceIntent(instanceKey);
      if (resource !== undefined) return { kind: 'resource', resource };
    }
  }
  return { kind: 'transient' };
}
