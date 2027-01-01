import * as React from 'react';
import { View } from 'react-native';
import { ProjectScriptSelectionV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import { inputOptionValueKey } from '@happier-dev/protocol/inputs';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { describeProjectCommandSource, readProjectScriptName } from '@/components/projects/projectSetup/projectScriptPresentation';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { Text } from '@/components/ui/text/Text';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import type { SuitePlace } from '../suite/suiteStartingStateSources';
import { useSuiteRead } from '../suite/useSuiteRead';
import { useSuiteStartingStateSources } from '../suite/useSuiteStartingStateSources';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowLiteralInput } from './WorkflowStepDataEditor';

const isUnset = (binding: WorkflowActionFieldBindingV1 | undefined) =>
    binding === undefined || (binding.kind === 'literal' && binding.value === '');

type ProjectScriptSelection = NonNullable<ReturnType<typeof ProjectScriptSelectionV1Schema.safeParse>['data']>;

function scriptId(selection: ProjectScriptSelection): string {
    return selection.kind === 'native' ? `native:${inputOptionValueKey(selection.source)}` : `script:${selection.name}`;
}

/** The one project the step runs in: its own Checkout, or the Workflow's project while that is not filled in. */
function readStepPlace(checkout: WorkflowActionFieldBindingV1 | undefined, scope: AuthoringComposerScope | undefined, activeServerId: string | undefined): SuitePlace | null {
    if (!isUnset(checkout)) {
        const address = checkout?.kind === 'literal' ? WorkspaceAddressV1Schema.safeParse(checkout.value) : null;
        return address?.success ? { serverId: address.data.serverId, machineId: address.data.machineId, directory: address.data.rootPath } : null;
    }
    const serverId = scope?.serverId ?? activeServerId;
    return scope?.kind === 'machine' && !scope.runsOnPreset && serverId && scope.machineId && scope.directory
        ? { serverId, machineId: scope.machineId, directory: scope.directory } : null;
}

type ProjectScriptChoice = Readonly<{ id: string; title: string; subtitle?: string; selection: ProjectScriptSelection }>;

/** The scripts of one project; `choices` is null while they are read, `unavailable` where nothing can read them. */
export type ProjectScriptChoices = Readonly<{ choices: readonly ProjectScriptChoice[] | null; unavailable: boolean; workspace?: WorkflowActionFieldBindingV1 }>;

/** `namedOnly` leaves out what was only found in a file, for a host that keeps a script by its name. */
export function useProjectScriptChoices(place: SuitePlace | null, namedOnly = false): ProjectScriptChoices {
    const sources = useSuiteStartingStateSources(place, null, false);
    const scripts = useSuiteRead(sources?.readProjectScripts ?? null);
    const choices = React.useMemo((): readonly ProjectScriptChoice[] | null => {
        if (scripts.value === null) return null;
        return [
            ...scripts.value.named.map(({ name, command }) => {
                const selection = { kind: 'named', name } as const;
                return { id: scriptId(selection), title: name, subtitle: command ?? undefined, selection };
            }),
            ...(namedOnly ? [] : scripts.value.detected).map(({ source }) => {
                const selection = { kind: 'native', source } as const;
                const description = describeProjectCommandSource(source);
                return { id: scriptId(selection), title: description.reference, subtitle: description.badge ?? undefined, selection };
            }),
        ];
    }, [scripts.value, namedOnly]);
    return { choices, unavailable: sources === null || scripts.error !== null, workspace: sources?.context.workspace };
}

/** The choice a saved value stands for, or null while nothing is saved. Words typed before there was a list count as a name. */
function savedScriptId(value: unknown): string | null {
    const selection = ProjectScriptSelectionV1Schema.safeParse(value).data;
    if (selection) return scriptId(selection);
    return value === '' ? null : `script:${typeof value === 'string' ? value : JSON.stringify(value)}`;
}

/** Whether the project was read and doesn't have the saved script. Its files are found only in part, so one chosen from a file never counts as gone. */
export function isProjectScriptGone({ choices, unavailable }: ProjectScriptChoices, value: unknown): boolean {
    const id = savedScriptId(value);
    return !unavailable && choices !== null && id !== null && !id.startsWith('native:') && !choices.some(choice => choice.id === id);
}

type WorkflowProjectScriptValueProps = Readonly<{
    value: unknown;
    checkout: WorkflowActionFieldBindingV1 | undefined;
    composerScope: AuthoringComposerScope | undefined;
    onChange: (patch: Readonly<{ selection: JsonValue; workspace?: JsonValue }>) => void;
    /** The words of the row this field stands in. */
    label: string;
    testID: string;
}>;

/** Chooses one of the project's scripts; where no project can be read, its name is typed. A saved one the project doesn't have stays and is named so. */
export function WorkflowProjectScriptValue(props: WorkflowProjectScriptValueProps): React.ReactElement {
    const editorLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime(editorLifetime === undefined);
    const lifetime = editorLifetime === undefined ? activeLifetime : editorLifetime;
    const scripts = useProjectScriptChoices(readStepPlace(props.checkout, props.composerScope, lifetime?.scope.serverId));
    return <>
        <WorkflowProjectScriptField {...props} scripts={scripts} />
        {isProjectScriptGone(scripts, props.value) ? <View style={workflowEditorStyles.actionFieldNoteLine}>
            <Text testID={`${props.testID}-gone`} style={workflowEditorStyles.issueText}>{t('viewChecks.scriptGone')}</Text>
        </View> : null}
    </>;
}

/** The same field over scripts its host reads, because the host also says what is missing. */
export function WorkflowProjectScriptField(props: Omit<WorkflowProjectScriptValueProps, 'composerScope'> & Readonly<{
    scripts: ProjectScriptChoices;
    /** The host keeps a script of this project only, so an empty project offers nothing to type. */
    listedOnly?: true;
}>): React.ReactElement {
    const { value, checkout, onChange, scripts } = props;
    const choices = scripts.choices ?? [];
    const selection = ProjectScriptSelectionV1Schema.safeParse(value).data;
    const savedName = readProjectScriptName(value);
    // A native selection keeps its source when the field switches to text editing.
    const fromFile = selection?.kind === 'native';
    const saved = fromFile ? value as JsonValue : savedName ?? value as JsonValue;

    if (scripts.unavailable || (!props.listedOnly && scripts.choices?.length === 0)) return (
        // The input takes the free width of a row; in a column it would grow as tall instead.
        <View style={workflowEditorStyles.metaRow}>
            <WorkflowLiteralInput rowId={`${props.testID}-input-0`} value={saved} displayLabel={savedName} onChange={next => onChange({
                // A name is what people type; a whole selection can still be written as it is stored.
                selection: next === '' || (typeof next === 'object' && next !== null) ? next : { kind: 'named', name: String(next) },
            })} />
        </View>
    );
    const savedText = savedName ?? (typeof saved === 'string' ? saved : JSON.stringify(saved));
    const selectedId = savedScriptId(value);
    const listed = choices.some(choice => choice.id === selectedId);
    return (
        <ValueFieldSelect testID={`${props.testID}-script`} label={props.label} fill placeholder={t('common.choose')} searchPlaceholder={t('common.search')}
            selectedId={selectedId}
            invalid={isProjectScriptGone(scripts, value)}
            emptyLabel={scripts.choices === null ? null : undefined}
            footerNote={scripts.choices === null ? { icon: 'clock', text: t('common.loading') } : undefined}
            items={selectedId === null || listed ? choices : [{ id: selectedId, title: savedText }, ...choices]}
            onSelect={id => {
                const script = choices.find(entry => entry.id === id);
                if (!script) return;
                // The name means something only in this project, so a step without a Checkout gets the one it was chosen from.
                const { workspace } = scripts;
                onChange({ selection: script.selection,
                    ...(isUnset(checkout) && workspace?.kind === 'literal' ? { workspace: workspace.value } : {}) });
            }} />
    );
}
