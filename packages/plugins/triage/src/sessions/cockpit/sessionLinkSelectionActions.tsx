import * as React from 'react';
import {
    Action,
    List,
    Stack,
    Status,
    Text,
    projectPluginActionRejectionV1,
    usePluginHostApi,
    usePluginTranslation,
    type PluginActionExecution,
} from '@happier-dev/plugin-ui';

import { createActionTriageUnlinkTransport, type TriageUnlinkLinkedEntryV1 } from './unlinkLinkedEntry.js';

export type SelectableSessionLinkV1 = Readonly<{ key: string; title: string; target: TriageUnlinkLinkedEntryV1 }>;
type UnlinkFailure = Readonly<{ key: string; title: string; execution: PluginActionExecution | null }>;

/**
 * Unlink for the selected links: the removal one row's Unlink asks for, once per link. The ones that went are
 * read away with one reread; one that failed is named, and stays selected for another try.
 */
export function SessionLinkSelectionActions(props: Readonly<{
    links: readonly SelectableSessionLinkV1[];
    onRefresh: () => void;
}>): React.ReactElement {
    const { links, onRefresh } = props;
    const host = usePluginHostApi();
    const text = usePluginTranslation();
    const [busy, setBusy] = React.useState(false);
    const [failures, setFailures] = React.useState<readonly UnlinkFailure[]>([]);
    const unlink = async (keys: readonly string[]) => {
        if (busy) return;
        const selected = new Set(keys);
        const transport = createActionTriageUnlinkTransport(host);
        const failed: UnlinkFailure[] = [];
        setBusy(true);
        setFailures([]);
        for (const { key, title, target } of links.filter((link) => selected.has(link.key))) {
            try {
                const result = await transport.unlink(target);
                if (result?.status === 'failed') failed.push({ key, title, execution: null });
            } catch (error) {
                failed.push({ key, title, execution: projectPluginActionRejectionV1(error, text) });
            }
        }
        setFailures(failed);
        setBusy(false);
        onRefresh();
    };
    return (
        <Stack gap="small">
            <List.SelectionActionBar
                testID="triage-session-links-selection"
                actions={[{ id: 'unlink', label: text('plugins.triage.sessionLinks.unlink', 'Unlink'), glyph: 'close', busy }]}
                onAction={(_action, keys) => { void unlink(keys); }}
            />
            {/* A link that is gone since, by its own row or elsewhere, has no failure left to tell. */}
            {failures.filter(({ key }) => links.some((link) => link.key === key)).map(({ key, title, execution }) => (
                <Stack key={key} gap="xsmall" testID="triage-session-links-selection.failure">
                    <Text variant="micro" value={title} numberOfLines={1} />
                    {execution === null
                        ? <Status tone="warning" label={text('plugins.triage.sessionLinks.unlinkFailed', 'This link could not be removed.')} />
                        : <Action.Failure execution={execution} />}
                </Stack>
            ))}
        </Stack>
    );
}
