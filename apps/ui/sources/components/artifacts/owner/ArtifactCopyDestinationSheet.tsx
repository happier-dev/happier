import * as React from 'react';

import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Item } from '@/components/ui/lists/Item';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { SelectionList, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import type { CustomModalInjectedProps } from '@/modal/types';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import type { ArtifactOwnerV1 } from '@happier-dev/protocol/artifacts/artifactOwnerV1';

import { readSoleArtifactOwnerChoice, useArtifactOwnerChoices, type ArtifactTeamOwner } from './useArtifactOwnerChoices';

type DestinationProps = Readonly<{
    scope: ServerAccountScope;
    copy: (owner: ArtifactTeamOwner | undefined, action: ReturnType<typeof useMountedActionExecution>) => Promise<boolean>;
}>;

const TEST_ID = 'artifact-copy-destination';

type Selection = Readonly<{ kind: 'artifactOwner'; owner: ArtifactTeamOwner | null; label: string }>;
type SheetProps = Readonly<{
    scope: ServerAccountScope;
    purpose?: 'create' | 'copy';
    initialOwner?: ArtifactOwnerV1;
    confirm: (selection: Selection, action: ReturnType<typeof useMountedActionExecution>) => Promise<boolean>;
}>;

function destinationTitle(purpose: SheetProps['purpose']) {
    return purpose === 'create' ? t('teams.role.owner') : t('artifacts.browser.actions.copyTo');
}

function ArtifactCopyDestinationSheet({ scope, purpose, initialOwner, confirm, onClose }: SheetProps & CustomModalInjectedProps) {
    const { choices, more, notice, retry } = useArtifactOwnerChoices(scope.serverId, true);
    const action = useMountedActionExecution(scope);
    // Your own library is always offered, so it stands chosen and Copy works at once.
    const [selectedId, setSelectedId] = React.useState<string | null>(initialOwner?.kind === 'team' ? initialOwner.teamId : 'yours');
    const [copying, setCopying] = React.useState(false);
    const activeCopy = React.useRef(false);
    const rootStep = React.useMemo<SelectionListStep>(() => ({
        id: 'destination',
        sections: [{ kind: 'static', id: 'owners', options: choices.map(choice => ({ id: choice.id, label: choice.title,
            testID: `${TEST_ID}:${choice.id}`, disabled: copying })) }],
    }), [choices, copying]);

    const selected = choices.find(choice => choice.id === selectedId);
    const commit = async () => {
        if (!selected || activeCopy.current) return;
        activeCopy.current = true;
        setCopying(true);
        try {
            if (await confirm({ kind: 'artifactOwner', label: selected.title,
                owner: selected.id === 'yours' ? null : { kind: 'team', teamId: selected.id } }, action)) onClose();
        } finally {
            activeCopy.current = false;
            setCopying(false);
        }
    };

    return <SelectionList testID={TEST_ID} listAccessibilityLabel={destinationTitle(purpose)}
        rootStep={rootStep} selectedOptionId={selectedId} onSelect={setSelectedId} surface="none"
        footerAction={<RoundButton title={purpose === 'create' ? t('common.done') : t('common.copy')} testID={`${TEST_ID}.copy`}
            disabled={!selected} loading={copying} onPress={commit} />}
        bodyFooter={notice || more ? <>
            {notice ? <Item title={notice} detail={retry ? t('common.retry') : undefined} onPress={retry} showChevron={false} /> : null}
            {more ? <Item title={t('common.loadMore')} onPress={more} showChevron={false} /> : null}
        </> : undefined} />;
}

export function showArtifactCopyDestinationSheet(props: DestinationProps, anchor?: PopoverAnchor) {
    showDestination({ scope: props.scope, confirm: (choice, action) => props.copy(choice.owner ?? undefined, action) }, { anchor });
}

function showDestination(props: SheetProps, input: Readonly<{ anchor?: PopoverAnchor; onCancel?: () => void }>) {
    return Modal.show({ component: ArtifactCopyDestinationSheet, props, closeOnBackdrop: true,
        onRequestClose: input.onCancel, onHostUnmount: input.onCancel,
        chrome: createAnchoredPickerChrome({ title: destinationTitle(props.purpose), testID: TEST_ID, anchor: input.anchor }) });
}

/** A plugin selects a destination here and sends its own existing create Action afterwards. */
export async function selectArtifactDestination(input: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    purpose: 'create' | 'copy';
    initialOwner?: ArtifactOwnerV1;
    anchor?: PopoverAnchor;
    signal?: AbortSignal;
    isCurrent(): boolean;
}>): Promise<Selection | { kind: 'cancelled' }> {
    const isCurrent = () => !input.signal?.aborted && input.lifetime.isCurrent() && input.isCurrent();
    if (!isCurrent()) return { kind: 'cancelled' };
    if (input.purpose === 'copy') {
        const choice = readSoleArtifactOwnerChoice(input.lifetime.scope);
        if (choice) return { kind: 'artifactOwner', owner: null, label: choice.title };
    }
    const { promise, resolve } = createDeferredOnce<Selection | { kind: 'cancelled' }>();
    const cancel = () => resolve({ kind: 'cancelled' });
    const id = showDestination({ scope: input.lifetime.scope, purpose: input.purpose, initialOwner: input.initialOwner,
        confirm: async selected => { if (isCurrent()) resolve(selected); else cancel(); return true; },
    }, { anchor: input.anchor, onCancel: cancel });
    if (!id) return { kind: 'cancelled' };
    const dismiss = () => { cancel(); Modal.hide(id); };
    input.signal?.addEventListener('abort', dismiss, { once: true });
    const retirement = input.lifetime.onRetire(dismiss);
    if (!isCurrent()) dismiss();
    try {
        return await promise;
    } finally {
        retirement.dispose();
        input.signal?.removeEventListener('abort', dismiss);
    }
}
