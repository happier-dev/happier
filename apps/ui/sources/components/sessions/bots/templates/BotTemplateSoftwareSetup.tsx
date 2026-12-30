import * as React from 'react';
import type { BotTemplateContentV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import type { BotTemplateSetupSelectionsV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { PluginProjectedMachineRecipeEntryV1 } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { ActionInputFields } from '@/components/sessions/actions/ActionInputFields';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SectionContentRow } from '@/components/ui/lists/SectionContentRow';
import { t } from '@/text';
import { botTemplateNeedLine } from './BotTemplatePreview';
import { parseRecipeInputEdit, recipeInputEditor, recipeInputs, useBotTemplateSoftwareSetup } from './useBotTemplateSoftwareSetup';

type Software = BotTemplateSetupSelectionsV1['software'];
type Props = Readonly<{
    needs: BotTemplateContentV1['needs']['software'];
    value: Software;
    onChange: (value: Software) => void;
    machineId: string | null;
    machineOnline: boolean | null;
    serverId: string;
    execution: ReturnType<typeof useMountedActionExecution>;
    onValidityChange?: (valid: boolean) => void;
    onInstallSummaryChange?: (summary: string) => void;
}>;

/** Reads facts for the selected Machine; Create owns the one merged setup effect. */
export function BotTemplateSoftwareSetup(props: Props) {
    const { facts, recipeFor, isSelectionValid, checked } = useBotTemplateSoftwareSetup(props);
    const installSummary = props.needs.filter(need => facts.find(fact => fact.key === need.key)?.status !== 'found'
        && props.value.find(choice => choice.key === need.key)?.selection.action === 'install').map(need => need.name).join(', ');
    React.useEffect(() => { props.onInstallSummaryChange?.(installSummary); }, [props.onInstallSummaryChange, installSummary]);
    const change = (key: string, selection: Software[number]['selection']) => props.onChange([
        ...props.value.filter(choice => choice.key !== key), { key, selection },
    ]);
    const valid = props.value.every(choice => isSelectionValid(choice.key, choice.selection));
    React.useEffect(() => { props.onValidityChange?.(valid); }, [props.onValidityChange, valid]);
    if (!props.needs.length) return null;
    return <ItemGroup title={t('botTemplates.software')}>
        {props.needs.map(need => {
            const fact = facts.find(fact => fact.key === need.key)!;
            const selected = props.value.find(choice => choice.key === need.key)?.selection;
            const recipe = recipeFor(need);
            const editorInputs = selected?.action === 'install' ? selected.inputs
                : fact.status === 'found' && need.requirement === 'required' && recipe ? recipeInputs(recipe) : undefined;
            const title = need.name;
            const status = fact.status === 'found'
                ? [t('botTemplateRecipient.softwareFound'), ...fact.versions].join(' · ')
                : fact.status === 'missing' ? t('botTemplateRecipient.softwareMissing')
                : props.machineOnline !== true ? t('botTemplateRecipient.softwareUnknown')
                : checked ? t('botTemplateRecipient.softwareCheckUnavailable')
                : t('botTemplateRecipient.softwareChecking');
            return <React.Fragment key={need.key}>
                {fact.status === 'found' ? <Item testID={`bot-template-software-${need.key}`} title={title}
                    subtitle={status} mode="info" showChevron={false} />
                    : <SegmentedChoiceItem testIDPrefix={`bot-template-software-${need.key}`} title={title}
                        // Status is a sentence; a required need's "Required" follows from the unavailable Skip, an optional one says so here.
                        subtitle={[status, need.requirement === 'optional' ? botTemplateNeedLine(need) : ''].filter(Boolean).join(' ')}
                        subtitleLines={0} value={selected?.action ?? ''} options={[
                            { id: 'install', label: t('botTemplateRecipient.installSoftware') },
                            { id: 'skip', label: t('botTemplateRecipient.skipNeed'), description: need.skipConsequence,
                                disabled: need.requirement === 'required',
                                ...(need.requirement === 'required' ? { unavailableReason: t('botTemplateRecipient.required') } : {}) },
                        ]} onChange={action => {
                            if (action === selected?.action) return;
                            if (action === 'skip' && need.requirement !== 'required') change(need.key, { action: 'skip' });
                            if (action === 'install') change(need.key, { action: 'install', inputs: recipeInputs(recipe) });
                        }} />}
                {editorInputs !== undefined && recipe ? <SoftwareInputs recipe={recipe} inputs={editorInputs}
                    needKey={need.key} onChange={inputs => change(need.key, { action: 'install', inputs })} /> : null}
            </React.Fragment>;
        })}
    </ItemGroup>;
}

function SoftwareInputs(props: Readonly<{ recipe: PluginProjectedMachineRecipeEntryV1; inputs: Extract<Software[number]['selection'], { action: 'install' }>['inputs'];
    needKey: string; onChange: (inputs: Extract<Software[number]['selection'], { action: 'install' }>['inputs']) => void }>) {
    const editor = recipeInputEditor(props.recipe, props.inputs);
    if (!editor) return null;
    return <SectionContentRow><ActionInputFields fields={editor.fields} input={editor.value} editable resolveFieldOptions={field => field.options ?? []}
        resolveFieldTestID={field => `bot-template-software-${props.needKey}-input-${field.path}`}
        onPatch={patch => {
            const next = parseRecipeInputEdit({ ...editor.value, ...patch }, props.inputs);
            if (next !== undefined && next !== props.inputs) props.onChange(next);
        }} /></SectionContentRow>;
}
