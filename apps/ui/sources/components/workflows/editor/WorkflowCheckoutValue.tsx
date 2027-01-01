import * as React from 'react';
import { View } from 'react-native';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { WorkspaceAddressV1Schema } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { projectDefinitionInspectionKey } from '@/components/projects/projectSetup/useProjectDefinitionInspection';
import { useAccountCheckouts, useCheckoutName } from '@/components/projects/useAccountCheckouts';
import { ValueFieldSelect } from '@/components/ui/forms/ValueFieldSelect';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { useActiveServerAccountScopeLifetime, useMachineDisplayNamesById } from '@/sync/store/hooks';
import { t } from '@/text';
import { formatPathRelativeToHome } from '@/utils/sessions/formatPathRelativeToHome';

import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { workflowEditorStyles } from './workflowEditorStyles';
import { WorkflowLiteralInput } from './WorkflowStepDataEditor';

/** The checkout a step names, where it is only read. */
export function WorkflowCheckoutValue({ value }: Readonly<{ value: JsonValue }>): React.ReactElement {
    const nameCheckout = useCheckoutName();
    const address = WorkspaceAddressV1Schema.safeParse(value).data;
    return <>{address === undefined ? JSON.stringify(value) : nameCheckout(address)}</>;
}

/** Chooses one of the Account's checkouts; where none can be listed, its address is typed. */
export function WorkflowCheckoutField(props: Readonly<{
    value: JsonValue;
    /** The words of the row this field stands in. */
    label: string;
    onChange: (value: JsonValue) => void;
    /** Offers only the checkouts of this computer, for a host that runs nowhere else. */
    machineId?: string;
    testID: string;
}>): React.ReactElement {
    const { value } = props;
    const editorLifetime = useWorkflowAccountLifetime();
    const activeLifetime = useActiveServerAccountScopeLifetime();
    // The list is the active Account's; a Workflow opened for another one can't choose from it.
    const scope = editorLifetime === undefined || editorLifetime && activeLifetime && areServerAccountScopesEqual(editorLifetime.scope, activeLifetime.scope)
        ? activeLifetime?.scope : undefined;
    const { checkouts: everywhere, status } = useAccountCheckouts(scope?.serverId ?? '');
    const checkouts = props.machineId === undefined ? everywhere : everywhere.filter(({ workspace }) => workspace.machineId === props.machineId);
    const nameCheckout = useCheckoutName();
    const computers = useMachineDisplayNamesById(checkouts.map(({ workspace }) => workspace.machineId), { serverId: scope?.serverId });
    const loading = scope !== undefined && status === 'loading';

    const address = WorkspaceAddressV1Schema.safeParse(value).data;
    if (checkouts.length === 0 && !loading && props.machineId === undefined) return (
        <View style={workflowEditorStyles.metaRow}>
            <WorkflowLiteralInput rowId={`${props.testID}-input-0`} value={value}
                displayLabel={address === undefined ? null : nameCheckout(address)} onChange={props.onChange} />
        </View>
    );
    const savedKey = address !== undefined ? projectDefinitionInspectionKey(address) : value === '' ? null : JSON.stringify(value);
    return (
        <ValueFieldSelect testID={`${props.testID}-checkout`} label={props.label}
            fill placeholder={t('common.choose')} searchPlaceholder={t('common.search')}
            selectedId={savedKey}
            emptyLabel={loading ? null : undefined}
            footerNote={loading ? { icon: 'clock', text: t('common.loading') } : undefined}
            items={[
                // A checkout that isn't listed (its computer is gone, its Project hidden) stays the step's until another is chosen.
                ...(savedKey === null || checkouts.some(({ key }) => key === savedKey) ? []
                    : [{ id: savedKey, title: address === undefined ? savedKey : nameCheckout(address) }]),
                ...checkouts.map(({ key, workspace }) => {
                    const homeDir = resolveServerScopedMachine(storage.getState(), workspace.serverId, workspace.machineId)?.metadata?.homeDir;
                    const place = joinHappierFacts(formatPathRelativeToHome(workspace.rootPath, homeDir), computers[workspace.machineId]);
                    return { id: key, title: nameCheckout(workspace), subtitle: place, searchText: place };
                }),
            ]}
            onSelect={id => {
                const chosen = checkouts.find(({ key }) => key === id);
                if (chosen) props.onChange(chosen.workspace);
            }} />
    );
}
