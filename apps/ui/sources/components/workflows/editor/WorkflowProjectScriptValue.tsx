import * as React from 'react';
import { ProjectScriptSelectionV1Schema } from '@happier-dev/protocol/actions/projectScriptRunInputV1';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import type { WorkflowActionFieldBindingV1 } from '@happier-dev/protocol/workflows/workflowLeafV1';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { readProjectScriptName } from '@/components/projects/projectSetup/projectScriptPresentation';
import type { AuthoringComposerScope } from '@/components/sessions/authoring/ScopedAuthoringComposer';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { useActiveServerAccountScopeLifetime } from '@/sync/store/hooks';
import { t } from '@/text';

import { projectScriptMenuItems } from '../suite/SuiteScriptField';
import type { SuitePlace } from '../suite/suiteStartingStateSources';
import { useSuiteRead } from '../suite/useSuiteRead';
import { useSuiteStartingStateSources } from '../suite/useSuiteStartingStateSources';
import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { WorkflowLiteralInput } from './WorkflowStepDataEditor';

const isUnset = (binding: WorkflowActionFieldBindingV1 | undefined) =>
    binding === undefined || (binding.kind === 'literal' && binding.value === '');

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

/** Chooses one of the project's scripts; where no project can be read, its name is typed. */
export function WorkflowProjectScriptValue(props: Readonly<{
    value: unknown;
    checkout: WorkflowActionFieldBindingV1 | undefined;
    composerScope: AuthoringComposerScope | undefined;
    onChange: (patch: Readonly<{ selection: JsonValue; workspace?: JsonValue }>) => void;
    /** The words of the row this field stands in. */
    label: string;
    testID: string;
}>): React.ReactElement {
    const { value, checkout, onChange } = props;
    const editorLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime(editorLifetime === undefined);
    const lifetime = editorLifetime === undefined ? activeLifetime : editorLifetime;
    const sources = useSuiteStartingStateSources(readStepPlace(checkout, props.composerScope, lifetime?.scope.serverId), null, false);
    const scripts = useSuiteRead(sources?.readScripts ?? null);
    const selection = ProjectScriptSelectionV1Schema.safeParse(value);
    // A script of the project's own files is stored with its file; typed over as a name, it would be another script.
    const fromFile = selection.success && selection.data.kind === 'native';
    const saved = fromFile ? value as JsonValue : readProjectScriptName(value) ?? value as JsonValue;

    if (sources === null || scripts.error !== null || scripts.value?.length === 0) return (
        <WorkflowLiteralInput rowId={`${props.testID}-input-0`} value={saved} onChange={next => onChange({
            // A name is what people type; a whole selection can still be written as it is stored.
            selection: next === '' || (typeof next === 'object' && next !== null) ? next : { kind: 'named', name: String(next) },
        })} />
    );
    const savedText = readProjectScriptName(value) ?? (typeof saved === 'string' ? saved : JSON.stringify(saved));
    const listed = scripts.value?.some(script => script.name === savedText) === true;
    return (
        <ValueFieldSelect testID={`${props.testID}-script`} label={props.label} fill placeholder={t('common.choose')} searchPlaceholder={t('common.search')}
            selectedId={savedText === '' ? null : `script:${savedText}`}
            invalid={!fromFile && scripts.value !== null && savedText !== '' && !listed}
            emptyLabel={scripts.value === null ? null : undefined}
            footerNote={scripts.value === null ? { icon: 'clock', text: t('common.loading') } : undefined}
            items={[
                ...(savedText === '' || listed ? [] : [{ id: `script:${savedText}`, title: savedText }]),
                ...projectScriptMenuItems(scripts.value ?? []),
            ]}
            onSelect={id => {
                const script = scripts.value?.find(entry => `script:${entry.name}` === id);
                if (!script) return;
                // The name means something only in this project, so a step without a Checkout gets the one it was chosen from.
                const { workspace } = sources.context;
                onChange({ selection: { kind: 'named', name: script.name },
                    ...(isUnset(checkout) && workspace?.kind === 'literal' ? { workspace: workspace.value } : {}) });
            }} />
    );
}
