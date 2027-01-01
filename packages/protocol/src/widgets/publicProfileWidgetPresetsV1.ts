import type { WidgetSizeV1 } from './widgetPresentationV1.js';
import { PUBLIC_PROFILE_BLOCK_COPY_EN, PUBLIC_PROFILE_FIELD_COPY_EN } from '../account/publicProfilePresentationCopy.js';
import { readBuiltinPublicPresentationInstanceV1, type BuiltinUsagePublicPresentationV1 } from './builtinWidgetDescriptorV1.js';
import type { WidgetAreaPresetV1 } from './widgetSurfaceArtifactV1.js';
import type { WidgetInstanceV1 } from './widgetInstanceV1.js';

/**
 * Starting compositions for the public page (PP-3): plain data mixed with at most three planet-art
 * blocks. Editorial data only: a person may still place whatever they like, and choosing a preset
 * never changes which facts are public.
 */
export const PUBLIC_PROFILE_LAYOUT_PRESET_IDS_V1 = ['minimal', 'dataRich', 'story', 'nightOwl'] as const;
export type PublicProfileLayoutPresetIdV1 = typeof PUBLIC_PROFILE_LAYOUT_PRESET_IDS_V1[number];

type Placement = readonly [id: string, size: WidgetSizeV1, presentation: BuiltinUsagePublicPresentationV1];
const sky = { kind: 'usage', widgetId: 'usage_rhythm', inputs: { style: 'sky' } } as const satisfies BuiltinUsagePublicPresentationV1;
const crew = { kind: 'usage', widgetId: 'usage_breakdowns', inputs: { style: 'crew' } } as const satisfies BuiltinUsagePublicPresentationV1;
const planet = { kind: 'usage', widgetId: 'usage_planet', inputs: {} } as const satisfies BuiltinUsagePublicPresentationV1;
const orbit = { kind: 'usage', widgetId: 'usage_orbit', inputs: {} } as const satisfies BuiltinUsagePublicPresentationV1;
const totals = { kind: 'usage', widgetId: 'usage_period_summary', inputs: {} } as const satisfies BuiltinUsagePublicPresentationV1;
// Night owl reads the week's hours as levels (punch), never night-shift or sleep facts.
const hours = { kind: 'usage', widgetId: 'usage_rhythm', inputs: { style: 'weekdayHour' } } as const satisfies BuiltinUsagePublicPresentationV1;
const tide = { kind: 'usage', widgetId: 'usage_rhythm', inputs: { style: 'weekTide' } } as const satisfies BuiltinUsagePublicPresentationV1;
const parallel = { kind: 'usage', widgetId: 'usage_parallel', inputs: { style: 'peak' } } as const satisfies BuiltinUsagePublicPresentationV1;
const shipped = { kind: 'usage', widgetId: 'usage_outcomes', inputs: { style: 'shipped' } } as const satisfies BuiltinUsagePublicPresentationV1;

const river = { kind: 'usage', widgetId: 'usage_flow', inputs: { style: 'agentRiver' } } as const satisfies BuiltinUsagePublicPresentationV1;
const turnLengths = { kind: 'usage', widgetId: 'usage_run_length', inputs: { style: 'runLength' } } as const satisfies BuiltinUsagePublicPresentationV1;

const blockTitle = <K extends keyof typeof PUBLIC_PROFILE_BLOCK_COPY_EN>(key: K) =>
  ({ title: PUBLIC_PROFILE_BLOCK_COPY_EN[key], titleKey: `publicIdentity.blocks.${key}` as const });
/** Saved with the block in one language, so that a host can still say a name nobody chose in the reader's. */
const TITLES = [
  [sky, blockTitle('sky')], [crew, blockTitle('crew')], [planet, blockTitle('planet')], [orbit, blockTitle('orbit')],
  [totals, blockTitle('totals')], [hours, blockTitle('hours')], [tide, blockTitle('tide')], [parallel, blockTitle('parallel')],
  [shipped, blockTitle('shipped')], [river, { title: 'Agent river', titleKey: 'usage.board.charts.inputRiver' }],
  [turnLengths, { title: PUBLIC_PROFILE_FIELD_COPY_EN.sessionDurations, titleKey: 'publicIdentity.publicData.fields.sessionDurations' }],
] as const satisfies readonly (readonly [BuiltinUsagePublicPresentationV1, Readonly<{ title: string; titleKey: string }>])[];

/** The words for a name a preset gave this block; null for a name a person gave. */
export function readPublicProfilePresetTitleKeyV1(
  { definition, displayName, bindings }: Pick<WidgetInstanceV1, 'definition' | 'displayName'> & Partial<Pick<WidgetInstanceV1, 'bindings'>>,
) {
  if (displayName === undefined || definition.kind !== 'builtin') return null;
  const style = bindings?.style?.kind === 'value' ? bindings.style.value : undefined;
  return TITLES.find(([presentation, { title }]) => presentation.widgetId === definition.id && title === displayName
    && ('style' in presentation.inputs ? presentation.inputs.style : undefined) === style)?.[1].titleKey ?? null;
}

const PRESETS: Readonly<Record<PublicProfileLayoutPresetIdV1, readonly Placement[]>> = {
  minimal: [['totals', 'full', totals], ['days', 'full', sky], ['crew', 'medium', crew], ['planet', 'medium', planet]],
  dataRich: [
    ['days', 'full', sky], ['river', 'full', river], ['crew', 'medium', crew], ['shipped', 'medium', shipped],
    ['orbit', 'wide', orbit], ['turn-lengths', 'full', turnLengths],
  ],
  story: [
    ['planet', 'medium', planet], ['shipped', 'medium', shipped], ['days', 'full', sky], ['orbit', 'medium', orbit],
    ['crew', 'medium', crew], ['river', 'full', river],
  ],
  nightOwl: [['hours', 'full', hours], ['totals', 'full', totals], ['tide', 'medium', tide], ['parallel', 'medium', parallel]],
};

/** The existing Account-area owner edits these same compositions; there is no profile draft store. */
export function createPublicProfileWidgetAreaPresetsV1(host?: Readonly<{
  names?: Readonly<Record<PublicProfileLayoutPresetIdV1, string>>;
}>): readonly WidgetAreaPresetV1[] {
  const names = host?.names ?? { minimal: 'Minimal', dataRich: 'Data-rich', story: 'Story', nightOwl: 'Night owl' };
  return PUBLIC_PROFILE_LAYOUT_PRESET_IDS_V1.map(id => ({ id, name: names[id], items: PRESETS[id].map(([itemId, size, presentation]) => {
    const title = TITLES.find(([named]) => named === presentation)?.[1].title;
    return { kind: 'widget' as const, size, frameStyle: 'plain' as const,
      instance: { v: 1 as const, id: itemId, ...readBuiltinPublicPresentationInstanceV1(presentation),
        ...(title ? { displayName: title } : {}) } };
  }) }));
}
