import * as React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { artifactViewRoute } from '@/components/artifacts/artifactViewRoute';
import { readReturnedArtifactReference } from '@/components/results/returnedResult';
import { ReturnedResults, type ReturnedResultsItem } from '@/components/results/ReturnedResults';
import { useReturnedItemOpener } from '@/components/results/useReturnedItemOpener';
import { useReturnedResults, type ReturnedResultsScope } from '@/components/results/useReturnedResults';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ListPresentationProvider } from '@/components/ui/lists/listPresentation';
import { t } from '@/text';

/** What stands here at first, as on a Project's page; "Show all" has the rest. */
const RESULT_ROWS = 3;

export type WorkflowRunResultsAddress = Readonly<{ serverId: string; runId: string; enabled: boolean }>;

/** The results the steps of this Run gave back, newest first. `items`: also those that stay in another source. */
export function useWorkflowRunResults({ serverId, runId, enabled }: WorkflowRunResultsAddress, items?: true) {
    const scope = React.useMemo((): ReturnedResultsScope => ({ kind: 'run', serverId, runId }), [runId, serverId]);
    return useReturnedResults(scope, { enabled, reuseCurrent: true, items });
}

/** What came back from this Run, under its outcome. A Run without a result has no such group. */
export function WorkflowRunCameBack({ serverId, runId, enabled, phone, testID, style }: WorkflowRunResultsAddress & Readonly<{
    testID: string;
    phone: boolean;
    style?: StyleProp<ViewStyle>;
}>) {
    const router = useRouter();
    const { rows } = useWorkflowRunResults({ serverId, runId, enabled }, true);
    const [showsAll, setShowsAll] = React.useState(false);
    const shown = React.useMemo(() => showsAll ? rows : rows.slice(0, RESULT_ROWS), [rows, showsAll]);
    const references = React.useMemo(() => shown.map(row => readReturnedArtifactReference(row.artifact, row.returnedVersion)), [shown]);
    const itemOf = useReturnedItemOpener(serverId, references);
    const items = React.useMemo(() => shown.map((row, index): ReturnedResultsItem => ({
        key: row.key,
        testID: `${testID}:${row.key}`,
        reference: references[index]!,
        cameBack: { at: row.returned.at },
        onOpen: () => {
            router.push(artifactViewRoute(row.key, { serverId: row.serverId, bodyVersion: row.returnedVersion }) as never);
            return true;
        },
        ...itemOf(references[index]!),
    })), [itemOf, references, router, shown, testID]);
    if (items.length === 0) return null;
    return (
        <View testID={testID} style={style}>
            <ListPresentationProvider value="page" pageInsets={phone ? 'standard' : 'contained'}>
                <ItemGroup title={t('sessionCompanion.overview.cameBack')} surface="none" constrainToContentWidth={false} action={items.length < rows.length ? (
                    <TextLinkButton testID={`${testID}-all`} label={t('sessionCompanion.overview.showAll', { count: rows.length })} size="body"
                        onPress={() => setShowsAll(true)} />
                ) : undefined}>
                    <ReturnedResults items={items} serverId={serverId} layout="cards" pictures={phone ? 'small' : 'regular'} />
                </ItemGroup>
            </ListPresentationProvider>
        </View>
    );
}
