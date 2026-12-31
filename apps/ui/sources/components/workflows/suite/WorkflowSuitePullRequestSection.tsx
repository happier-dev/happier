import * as React from 'react';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

import { useWorkflowPullRequestChoices } from '../editor/useWorkflowPullRequestChoices';

/** "On the pull request" on a suite's page, under "When" while a pull request starts it. */
export function WorkflowSuitePullRequestSection(props: Parameters<typeof useWorkflowPullRequestChoices>[0]): React.ReactElement {
    const choices = useWorkflowPullRequestChoices(props);
    return (
        <ItemGroup title={t('workflowSuites.settings.onPullRequest')} constrainToContentWidth={false}>
            {choices.map(({ key, label, note, control }) => (
                <Item key={key} testID={`${props.testIDPrefix}-${key}-row`} title={label} {...(note === null ? {} : { subtitle: note, subtitleLines: 0 })}
                    rightElement={control} accessoryLayout="adaptive" showChevron={false} mode="info" />
            ))}
        </ItemGroup>
    );
}
