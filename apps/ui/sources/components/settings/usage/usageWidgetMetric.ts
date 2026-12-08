import { UsageAccountingMetricSchema, type UsageAccountingMetric } from '@happier-dev/protocol/inputs/usageQuery';
import { projectWidgetBindingInputV1, proposeWidgetInputDefaultBindingsV1, readBuiltinWidgetDescriptorV1, type WidgetInputDescriptorV1, type WidgetInstanceV1 } from '@happier-dev/protocol/widgets';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';

/** Metric fields the page’s Tokens / Cost lens can override for this placement. */
export function readUsageWidgetMetricPaths(instance: WidgetInstanceV1,
    descriptor: WidgetInputDescriptorV1 | null = readBuiltinWidgetDescriptorV1(instance.definition)): readonly string[] {
    if (!descriptor) return [];
    // Applicability belongs to the declaration: a latent metric on an activity-only Style
    // does not participate in the page lens.
    const input = projectWidgetBindingInputV1({
        instance: { ...instance, bindings: proposeWidgetInputDefaultBindingsV1(descriptor, instance.bindings) },
        fields: descriptor.inputs?.fields ?? [], context: {}, viewerValues: {},
    });
    return resolveEffectiveInputFields({ inputHints: descriptor.inputs }, input)
        .filter(field => (field.path === 'metric' || field.path.endsWith('.metric')) && field.widget === 'select'
            && UsageAccountingMetricSchema.options.every(metric => field.options?.some(option => option.value === metric)))
        .map(field => field.path);
}

export function usageWidgetMetricBindings(paths: readonly string[], metric: UsageAccountingMetric): WidgetInstanceV1['bindings'] {
    return Object.fromEntries(paths.map(path => [path, { kind: 'value', value: metric }]));
}
