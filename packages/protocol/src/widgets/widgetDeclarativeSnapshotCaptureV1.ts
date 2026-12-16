import { sameStrictJsonValue, type JsonValue } from '../json/strictJsonValue.js';
import { compilePluginJsonSchema, isValidPluginJsonSchemaValue } from '../plugins/actions/jsonSchemaValidation.js';
import { excludePluginDeclarativeDataFieldsV1, freezePluginDeclarativeDataNodeV1, isPluginDeclarativeDataNodeV1,
  readPluginDeclarativeDataFieldsV1 } from '../plugins/contributions/ui/declarativeDataV1.js';
import { PluginDeclarativeDocumentV1Schema, type PluginDeclarativeDocumentV1 } from '../plugins/contributions/ui/declarativeDocumentAuthoringV1.js';
import type { PluginDeclarativeDocumentSourceV1, PluginDeclarativeNodeV2 } from '../plugins/contributions/ui/v2.js';
import type { PluginContributionIdentityV1 } from '../plugins/contributionIdentity.js';
import { composeWidgetGroupContextV1, inheritWidgetGroupViewerBindingsV1 } from './widgetActionInputResolverV1.js';
import { resolveConfiguredWidgetInputs } from './widgetInputAdmissionV1.js';
import type { WidgetDefinitionV1 } from './widgetDefinitionV1.js';
import type { WidgetInputBindingV1, WidgetInputBindingsV1, WidgetInstanceRefV1, WidgetInstanceV1, WidgetSurfaceRefV1 } from './widgetInstanceV1.js';
import { projectWidgetSnapshotPreviewV1, type WidgetSnapshotMetadataV1, type WidgetSnapshotPreviewV1 } from './widgetSnapshotV1.js';

export type WidgetDeclarativeSnapshotCaptureResultV1 =
  | Readonly<{ kind: 'snapshot'; preview: WidgetSnapshotPreviewV1 }>
  | Readonly<{ kind: 'unavailable'; errorCode: string }>;

export type WidgetDeclarativeSnapshotCaptureRequestV1 = Readonly<{
  definition: Pick<WidgetDefinitionV1, 'body' | 'inputs' | 'inputSchema'>;
  installedDocumentSource?: PluginDeclarativeDocumentSourceV1;
  instance: WidgetInstanceV1;
  surface: WidgetSurfaceRefV1;
  groupBindings?: WidgetInputBindingsV1;
  excludeFields?: readonly (readonly string[])[];
  asOf: string;
  provenance: WidgetSnapshotMetadataV1['provenance'];
  /** The daemon runtime owns current plugin occurrence, declared-resource admission, and byte retrieval. */
  readResource(input: Readonly<{
    path: string;
    ref: WidgetInstanceRefV1;
    resource: PluginContributionIdentityV1;
    input: Readonly<Record<string, JsonValue>>;
  }>): Promise<Readonly<{ kind: 'success'; output: unknown }> | Readonly<{ kind: 'failure'; errorCode: string }>>;
}>;

/**
 * The one rule for which Widget bodies a frozen snapshot can carry: a declarative document, or an installed
 * surface that declares a document source. Built-in and HTML bodies never freeze.
 */
export function widgetBodyFreezesV1(kind: WidgetDefinitionV1['body']['kind'], installedDocumentSource: boolean): boolean {
  return kind === 'declarative' || (kind === 'installed' && installedDocumentSource);
}

/**
 * Frozen snapshots retain only declarative data nodes that the runtime can read with the exact
 * machine-resolved Widget input. Interactive/viewer-bound data stays outside unattended capture.
 */
export async function captureWidgetDeclarativeSnapshotV1(
  request: WidgetDeclarativeSnapshotCaptureRequestV1,
): Promise<WidgetDeclarativeSnapshotCaptureResultV1> {
  if (!widgetBodyFreezesV1(request.definition.body.kind, request.installedDocumentSource !== undefined)) {
    return { kind: 'unavailable', errorCode: 'widget_declarative_snapshot_unavailable' };
  }
  const { groupBindings } = request;
  const instance = inheritWidgetGroupViewerBindingsV1(request.instance, groupBindings, request.definition.inputs.fields);
  const followedGroupBindings: Array<[string, WidgetInputBindingV1]> = [];
  for (const binding of Object.values(instance.bindings)) {
    if (binding.kind === 'viewer') return { kind: 'unavailable', errorCode: 'widget_viewer_binding_unavailable' };
    if (binding.kind === 'context' && groupBindings && Object.hasOwn(groupBindings, binding.slot)) {
      followedGroupBindings.push([binding.slot, groupBindings[binding.slot]!]);
    }
  }
  const resolved = resolveConfiguredWidgetInputs({
    descriptor: { inputs: request.definition.inputs, inputSchema: request.definition.inputSchema },
    instance,
    providedContext: composeWidgetGroupContextV1({ providedContext: {}, surfaceOwner: request.surface.owner,
      groupBindings: Object.fromEntries(followedGroupBindings) }),
    viewerValues: {},
  });
  if (resolved.status !== 'ready') {
    return { kind: 'unavailable', errorCode: resolved.fields[0]?.reasonCode ?? `widget_input_${resolved.status}` };
  }

  let document: PluginDeclarativeDocumentV1;
  if (request.definition.body.kind === 'declarative') document = request.definition.body.document;
  else if (request.definition.body.kind === 'installed' && request.installedDocumentSource) {
    const read = await request.readResource({ path: 'document',
      ref: { surface: request.surface, instanceId: request.instance.id },
      resource: { pluginId: request.definition.body.surface.pluginId, localId: request.installedDocumentSource.resourceId },
      input: resolved.input });
    if (read.kind === 'failure') return { kind: 'unavailable', errorCode: read.errorCode };
    const parsed = PluginDeclarativeDocumentV1Schema.safeParse(read.output);
    if (!parsed.success) return { kind: 'unavailable', errorCode: 'widget_document_invalid' };
    document = parsed.data;
  } else return { kind: 'unavailable', errorCode: 'widget_declarative_snapshot_unavailable' };

  if (request.excludeFields?.length) {
    const excluded = new Set(request.excludeFields.map((path) => JSON.stringify(path)));
    const unmatched = new Set(excluded);
    const project = (node: PluginDeclarativeNodeV2): PluginDeclarativeNodeV2 | null => {
      if (isPluginDeclarativeDataNodeV1(node)) {
        for (const field of readPluginDeclarativeDataFieldsV1(node)) unmatched.delete(JSON.stringify(field.path));
        return excludePluginDeclarativeDataFieldsV1(node, (field) => excluded.has(JSON.stringify(field.path)));
      }
      if (node.kind === 'stack' || node.kind === 'group' || node.kind === 'dragSource' || node.kind === 'dropTarget') {
        return { ...node, children: node.children.map(project).filter((child) => child !== null) };
      }
      return node;
    };
    const root = project(document.root);
    if (unmatched.size) return { kind: 'unavailable', errorCode: 'widget_report_field_unavailable' };
    if (!root) return { kind: 'unavailable', errorCode: 'widget_snapshot_projection_unavailable' };
    document = { ...document, root };
  }

  const targets: Array<{
    path: string;
    record: Parameters<typeof freezePluginDeclarativeDataNodeV1>[0];
    resource: PluginContributionIdentityV1;
  }> = [];
  const collectNodes = (node: unknown, path: string): WidgetDeclarativeSnapshotCaptureResultV1 | null => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
    const record = node as Readonly<{ kind: string; children?: readonly unknown[] }>;
    if (isPluginDeclarativeDataNodeV1(record) && record.data.kind === 'resource') {
      try {
        if (!isValidPluginJsonSchemaValue(compilePluginJsonSchema(record.data.inputSchema), resolved.input)
          || record.data.input !== undefined && !sameStrictJsonValue(record.data.input, resolved.input)) {
          return { kind: 'unavailable', errorCode: 'widget_resource_input_unavailable' };
        }
      } catch {
        return { kind: 'unavailable', errorCode: 'widget_resource_input_unavailable' };
      }
      targets.push({ path, record, resource: record.data.resource });
    }
    const children = 'children' in record && Array.isArray(record.children) ? record.children : [];
    for (let index = 0; index < children.length; index += 1) {
      const failure = collectNodes(children[index], `${path}.children[${index}]`);
      if (failure) return failure;
    }
    return null;
  };

  const validationFailure = collectNodes(document.root, 'root');
  if (validationFailure) return validationFailure;

  const frozenByPath = new Map<string, ReturnType<typeof freezePluginDeclarativeDataNodeV1>>();
  if (targets.length > 0) {
    const ref: WidgetInstanceRefV1 = { surface: request.surface, instanceId: request.instance.id };
    const reads = await Promise.all(
      targets.map(({ path, resource }) => request.readResource({
        path,
        ref,
        resource,
        input: resolved.input,
      })),
    );
    for (let index = 0; index < targets.length; index += 1) {
      const { path, record } = targets[index]!;
      const read = reads[index]!;
      if (read.kind === 'failure') return { kind: 'unavailable', errorCode: read.errorCode };
      try {
        frozenByPath.set(path, freezePluginDeclarativeDataNodeV1(record, read.output));
      } catch {
        return { kind: 'unavailable', errorCode: 'declarative_data_output_invalid' };
      }
    }
  }
  const preview = projectWidgetSnapshotPreviewV1({ document, frozenByPath,
    asOf: request.asOf, provenance: request.provenance });
  return preview ? { kind: 'snapshot', preview } : { kind: 'unavailable', errorCode: 'widget_snapshot_projection_unavailable' };
}
