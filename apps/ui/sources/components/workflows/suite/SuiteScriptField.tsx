import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { FlowSelectField } from '@/components/ui/forms/dropdown/FlowSelectField';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { t } from '@/text';

import type { SuiteScriptChoice } from './suiteStartingStateSources';

export const projectScriptMenuItems = (scripts: readonly SuiteScriptChoice[]) =>
    scripts.map(entry => ({ id: `script:${entry.name}`, title: entry.name, ...(entry.command ? { subtitle: entry.command } : {}) }));

/** One of the project's scripts, or none. */
export function SuiteScriptField(props: Readonly<{ label: string; scripts: readonly SuiteScriptChoice[]; value: string | null; onChange: (script: string | null) => void; testID: string }>): React.ReactElement {
    const { theme } = useUnistyles();
    const none = t('workflowSuites.start.noScript');
    return (
        <FlowSelectField testID={props.testID} label={props.label} selectedId={props.value === null ? 'none' : `script:${props.value}`} value={props.value ?? none}
            leading={props.value === null ? undefined : <Icon name="terminal" size={ICON_SIZE.xs} color={theme.colors.text.secondary} />}
            onSelect={id => props.onChange(id === 'none' ? null : id.slice('script:'.length))}
            items={[{ id: 'none', title: none }, ...projectScriptMenuItems(props.scripts)]} />
    );
}
