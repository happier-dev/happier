import * as React from 'react';

import type { PluginProjectionEntry } from '@/agents/backendCatalog/daemonContributionRegistryProjectionAdapters';
import { DisclosureCaret } from '@/components/ui/lists/DisclosureCaret';
import { ExpandableItem } from '@/components/ui/lists/ExpandableItem';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { t } from '@/text';

/**
 * What the plugin adds that has no page of its own: its Actions and resources. Rare detail, so it rests closed
 * under one plain name with its count, and opens in place.
 */
export function PluginDetailContributionsSection(props: Readonly<{
    pluginId: string;
    projection: PluginProjectionEntry | null;
}>) {
    const [expanded, setExpanded] = React.useState(false);
    const actions = props.projection?.actions ?? [];
    const resources = props.projection?.resources ?? [];

    if (actions.length === 0 && resources.length === 0) {
        return null;
    }

    return (
        <ItemGroup>
            <ExpandableItem
                testID={`settings.plugins.detail.${props.pluginId}.contributions`}
                expanded={expanded}
                onExpandedChange={setExpanded}
                header={({ expanded: open, headerProps }) => (
                    <Item
                        {...headerProps}
                        testID={`settings.plugins.detail.${props.pluginId}.contributions.toggle`}
                        title={t('settingsPlugins.contributionsTitle')}
                        detail={String(actions.length + resources.length)}
                        showChevron={false}
                        rightElement={<DisclosureCaret expanded={open} />}
                    />
                )}
            >
                {expanded ? <>
                    {actions.map((action) => (
                        <Item
                            key={action.id}
                            testID={`settings.plugins.detail.${props.pluginId}.contribution.action.${action.id}`}
                            title={action.title}
                            subtitle={action.description ?? (
                                action.placementBindings.length > 0
                                    ? action.placementBindings.join(', ')
                                    : null
                            )}
                            showChevron={false}
                            mode="info"
                        />
                    ))}
                    {resources.map((resource) => (
                        <Item
                            key={resource.id}
                            testID={`settings.plugins.detail.${props.pluginId}.contribution.resource.${resource.id}`}
                            title={resource.path ?? resource.id}
                            subtitle={[
                                resource.resourceKind,
                                resource.contentType,
                                resource.digest,
                            ].filter((entry): entry is string => Boolean(entry)).join(' | ')}
                            showChevron={false}
                            mode="info"
                        />
                    ))}
                </> : null}
            </ExpandableItem>
        </ItemGroup>
    );
}
