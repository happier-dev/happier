import { WidgetInstanceActionOutputSchemasV1 } from '@happier-dev/protocol/widgets/actionsV1';
import { isSameWidgetDefinitionV1 } from '@happier-dev/protocol/widgets/builtinWidgetDescriptorV1';
import { parseWidgetInstanceRefKeyV1 } from '@happier-dev/protocol/widgets/widgetSurfaceRefV1';
import { stableDiagnosticCode } from '@/agent/runtime/stableDiagnosticCode';

export type WidgetMentionReference = Readonly<{ ref: string; opaque: string }>;
export type WidgetMentionResolution = Readonly<{ ref: string; available: boolean; label?: string; readAction?: string; unavailableCode?: string }>;

export function unavailableWidgetMentions(references: readonly WidgetMentionReference[], unavailableCode: string): WidgetMentionResolution[] {
  const code = stableDiagnosticCode(unavailableCode, 'unavailable');
  return references.map(({ ref }) => ({ ref, available: false, unavailableCode: code }));
}

/** Resolve only the provider display projection using the caller's Widget Action port. */
export async function resolveWidgetMentionReferences(
  references: readonly WidgetMentionReference[],
  read: (id: 'widgets.item.list' | 'widgets.catalog.list', input: unknown) => Promise<unknown>,
): Promise<WidgetMentionResolution[]> {
  const widgetSurfaceReads = new Map<string, { instances: Promise<unknown>; catalog?: Promise<unknown> }>();
  return await Promise.all(references.map(async reference => {
    const ref = parseWidgetInstanceRefKeyV1(reference.opaque);
    if (!ref) return { ref: reference.ref, available: false };
    const surfaceKey = JSON.stringify(ref.surface);
    let surfaceReads = widgetSurfaceReads.get(surfaceKey);
    if (!surfaceReads) {
      surfaceReads = { instances: read('widgets.item.list', { surface: ref.surface }) };
      widgetSurfaceReads.set(surfaceKey, surfaceReads);
    }
    const outcome = await surfaceReads.instances;
    if (outcome && typeof outcome === 'object' && 'errorCode' in outcome && typeof outcome.errorCode === 'string') {
      return unavailableWidgetMentions([reference], outcome.errorCode)[0]!;
    }
    const result = WidgetInstanceActionOutputSchemasV1['widgets.item.list'].safeParse(outcome);
    if (!result.success || JSON.stringify(result.data.surface) !== surfaceKey) return { ref: reference.ref, available: false };
    const instance = result.data.instances.find(entry => entry.instance.id === ref.instanceId)?.instance;
    if (!instance) return { ref: reference.ref, available: false };
    let label = instance.displayName;
    if (!label) {
      surfaceReads.catalog ??= read('widgets.catalog.list', { surface: ref.surface });
      const catalog = WidgetInstanceActionOutputSchemasV1['widgets.catalog.list'].safeParse(await surfaceReads.catalog);
      if (catalog.success && JSON.stringify(catalog.data.surface) === surfaceKey) {
        label = catalog.data.entries.find(entry => isSameWidgetDefinitionV1(entry.definition, instance.definition))?.title;
      }
    }
    return { ref: reference.ref, available: true, ...(label ? { label } : {}), readAction: 'widgets.item.list' };
  }));
}
