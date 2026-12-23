import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useArtifactOwnerChoices, type ArtifactTeamOwner } from './useArtifactOwnerChoices';

type DestinationProps = Readonly<{
    scope: ServerAccountScope;
    copy: (owner: ArtifactTeamOwner | undefined, action: ReturnType<typeof useMountedActionExecution>) => Promise<boolean>;
}>;

const TEST_ID = 'artifact-copy-destination';

function ArtifactCopyDestinationSheet({ scope, copy, onClose }: DestinationProps & CustomModalInjectedProps) {
    const { choices, more, notice, retry } = useArtifactOwnerChoices(scope.serverId, true);
    const action = useMountedActionExecution(scope);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [copying, setCopying] = React.useState(false);
    const activeCopy = React.useRef(false);
    const rootStep = React.useMemo<SelectionListStep>(() => ({
        id: 'destination',
        sections: [{ kind: 'static', id: 'owners', options: choices.map(choice => ({ id: choice.id, label: choice.title,
            testID: `${TEST_ID}:${choice.id}`, disabled: copying })) }],
    }), [choices, copying]);

    const canCopy = selectedId !== null && choices.some(choice => choice.id === selectedId);
    const commit = async () => {
        if (!canCopy || activeCopy.current) return;
        activeCopy.current = true;
        setCopying(true);
        try {
            if (await copy(selectedId === 'yours' ? undefined : { kind: 'team', teamId: selectedId }, action)) onClose();
        } finally {
            activeCopy.current = false;
            setCopying(false);
        }
    };

    return <SelectionList testID={TEST_ID} listAccessibilityLabel={t('artifacts.browser.actions.copyTo')}
        rootStep={rootStep} selectedOptionId={selectedId} onSelect={setSelectedId} surface="none"
        footerAction={<RoundButton title={t('common.copy')} testID={`${TEST_ID}.copy`}
            disabled={!canCopy} loading={copying} onPress={commit} />}
        bodyFooter={notice || more ? <>
            {notice ? <Item title={notice} detail={retry ? t('common.retry') : undefined} onPress={retry} showChevron={false} /> : null}
            {more ? <Item title={t('common.loadMore')} onPress={more} showChevron={false} /> : null}
        </> : undefined} />;
}

export function showArtifactCopyDestinationSheet(props: DestinationProps, anchor?: PopoverAnchor) {
    Modal.show({ component: ArtifactCopyDestinationSheet, props, closeOnBackdrop: true,
        chrome: createAnchoredPickerChrome({ title: t('artifacts.browser.actions.copyTo'), testID: TEST_ID, anchor }) });
}
