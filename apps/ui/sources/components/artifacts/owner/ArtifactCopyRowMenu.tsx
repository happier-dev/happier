import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { CollectionRowMenu } from '@/components/ui/lists/collection/CollectionRowMenu';
import type { PopoverAnchor } from '@/components/ui/popover/_types';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { t } from '@/text';

export function ArtifactCopyRowMenu({ testID, onCopy }: Readonly<{
    testID: string;
    onCopy: (anchor?: PopoverAnchor) => void;
}>) {
    return <CollectionRowMenu testID={testID} renderMenu={({ anchorRef, onClose }) =>
        <DropdownMenu open trigger={null} popoverAnchorRef={anchorRef} popoverAnchorAlign="end"
            variant="slim" matchTriggerWidth={false} showCategoryTitles={false}
            popoverPortalWebTarget="body"
            onOpenChange={open => { if (!open) onClose(); }}
            items={[{ id: 'copyTo', title: t('artifacts.browser.actions.copyTo'), testID: `${testID}.copyTo` }]}
            onSelect={() => {
                const anchor = resolvePressTriggerAnchor({ currentTarget: anchorRef.current });
                onClose();
                onCopy(anchor);
            }} />} />;
}
