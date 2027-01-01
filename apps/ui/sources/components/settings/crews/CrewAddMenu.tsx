import * as React from 'react';

import { useAgentsAdministrationTargetSelection } from '@/components/settings/agents/collection/useAgentAdministrationCatalog';
import { useAgentAuthoringEntry } from '@/components/settings/agents/authoring/useAgentAuthoringEntry';
import { usePublishPageCreateAction } from '@/components/navigation/mobile/chrome/pageCreateAction';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { CollectionAddMenu } from '@/components/ui/lists/collection/CollectionAddMenu';
import { t } from '@/text';

import { useBrowseCrews } from './useBrowseCrews';
import { useCrewSettingsCollection } from './useCrewCollection';

/**
 * Describe it to Happier: an ordinary session drafts the Crew with you. New Session picks where it runs, so this reads
 * the Agents Machines only to know whether there is one, and goes to Machine setup when there is none.
 */
export function useDescribeCrew() {
    const binding = useCrewSettingsCollection()?.binding ?? null;
    const targetSelection = useAgentsAdministrationTargetSelection(undefined, 'choices', binding?.scope ?? null);
    const { available, open } = useAgentAuthoringEntry({ targetSelection, executionTarget: null }, binding);
    return { available, describe: React.useCallback(() => open('createCrew'), [open]) };
}

/** Every way to add a Crew, each with one line on what it does (lab crewsHome:plus). */
function useCrewAddOptions(onNew: () => void) {
    const { available, describe } = useDescribeCrew();
    const browse = useBrowseCrews();
    return {
        describe,
        items: [
            { id: 'new', title: t('crews.newCrew'), subtitle: t('crews.newCrewHint') },
            { id: 'describe', title: t('crews.describe'),
                subtitle: available ? t('crews.describeHint') : t('settingsAgents.authoring.needsMachine') },
            ...(browse ? [{ id: 'browse', title: t('crews.browseStore'), subtitle: t('crews.addACrewHint') }] : []),
        ],
        select: (id: string) => {
            if (id === 'describe') describe();
            else if (id === 'browse') browse?.();
            else onNew();
        },
    };
}

/** The list's "+". */
export function CrewAddMenu({ onNew }: Readonly<{ onNew: () => void }>) {
    const add = useCrewAddOptions(onNew);
    return <CollectionAddMenu testID="settings.crews.add" triggerTestID="settings.crews.rail.new" label={t('crews.addCrew')}
        items={add.items} onSelect={add.select} />;
}

const WIDE = { alignSelf: 'stretch' } as const;

/** The home header's Describe button. The phone bar's "+" opens the same choices from here. */
export function CrewDescribeAction({ onNew, wide }: Readonly<{ onNew: () => void; /** A phone's own line, as wide as the page. */ wide?: boolean }>) {
    const add = useCrewAddOptions(onNew);
    const [open, setOpen] = React.useState(false);
    usePublishPageCreateAction({ label: t('crews.addCrew'), testID: 'settings.crews.page.add', onPress: () => setOpen(true) });
    return <DropdownMenu testID="settings.crews.home.add" open={open} onOpenChange={setOpen} items={add.items}
        onSelect={id => { setOpen(false); add.select(id); }}
        placement="bottom" popoverAnchorAlign="end" matchTriggerWidth={false} showCategoryTitles={false} popoverPortalWebTarget="body"
        trigger={() => <RoundButton testID="settings.crews.describe" size={wide ? 'normal' : 'small'} style={wide ? WIDE : undefined} display="secondary"
            title={t('crews.describe')} onPress={add.describe} />} />;
}
