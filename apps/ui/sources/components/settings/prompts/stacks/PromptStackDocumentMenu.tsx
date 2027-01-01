import * as React from 'react';
import type { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';

import type { PromptArtifactRefV1 } from '@happier-dev/protocol/prompts/library/promptArtifactRefsV1';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { PromptStackDocumentChoice } from './promptStackDocumentChoices';
import { usePromptStackDocuments } from './usePromptStackDocuments';
import { t } from '@/text';
const EMPTY_ATTACHED_REFS: readonly PromptArtifactRefV1[] = Object.freeze([]);

/**
 * "Add document" for every Context layer (Settings, a Project, a Session's Work › Context): the
 * active Account's prompts and memory documents in the one shared searchable menu, anchored
 * to its button on a pointer screen and a bottom sheet on a phone. The library list mounts only while
 * the menu is open; choosing hands back the qualified reference and the host runs its layer's writer.
 */
export function PromptStackDocumentMenu(props: Readonly<{
    testID: string;
    anchorRef: React.RefObject<View | null>;
    serverId: string;
    /** Documents already in this layer (in this Home) are left out. */
    attachedRefs?: readonly PromptArtifactRefV1[];
    /** Instructions is a PromptDoc-only selection, not general Context. */
    purpose?: 'context' | 'instructions';
    searchPlaceholder?: string;
    onClose: () => void;
    onPick: (ref: PromptArtifactRefV1, title: string, kind: PromptStackDocumentChoice['kind']) => void;
}>) {
    const { theme } = useUnistyles();
    const { attachedRefs = EMPTY_ATTACHED_REFS, onPick, serverId, purpose } = props;
    const { choices, loaded, unavailable, admitted, retry, lifetime } = usePromptStackDocuments({ enabled: true, serverId, purpose, attachedRefs });
    const items = React.useMemo((): DropdownMenuItem[] => choices.map((choice) => ({
        id: choice.id,
        title: choice.label,
        subtitle: choice.description,
        icon: <Icon name={choice.kind === 'memory' ? 'bookmark' : 'file-text'} size={18} color={theme.colors.text.secondary} />,
    })), [choices, theme.colors.text.secondary]);
    return (
        <DropdownMenu
            testID={props.testID}
            open
            onOpenChange={(next) => { if (!next) props.onClose(); }}
            items={items}
            selectedId={null}
            header={unavailable || !loaded ? <SurfaceStateCard
                testID={`${props.testID}.readState`}
                size="line"
                lineDensity="menu"
                kind={unavailable ? 'unavailable' : 'loading'}
                title={t(unavailable ? 'common.error' : 'common.loading')}
                action={unavailable && admitted ? { label: t('common.retry'), onPress: retry } : undefined}
            /> : undefined}
            search
            searchPlaceholder={props.searchPlaceholder ?? t('contextPages.addDocument')}
            emptyLabel={admitted && loaded && !unavailable ? t('contextPages.addDocumentEmpty') : null}
            popoverAnchorRef={props.anchorRef}
            popoverAccessibilityLabel={props.searchPlaceholder ?? t('contextPages.addDocument')}
            matchTriggerWidth={false}
            onSelect={(id) => {
                const choice = choices.find((candidate) => candidate.id === String(id));
                if (choice && lifetime?.isCurrent()) onPick(choice.value, choice.label, choice.kind);
            }}
        />
    );
}
