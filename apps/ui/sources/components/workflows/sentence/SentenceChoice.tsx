import * as React from 'react';
import type { View } from 'react-native';

import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';

import { WorkflowSentenceChip } from './WorkflowSentenceChip';

/** One choice of a sentence and the menu it opens: the shared sentence chip over the app's dropdown. */
export function SentenceChoice(props: Readonly<{
    testID: string;
    title: string;
    label: string;
    items: readonly DropdownMenuItem[];
    /** Several may be chosen: every press flips one row and the menu stays open. */
    selectedId?: string;
    onSelect: (id: string) => void;
    /** `title`: the sentence is the window's own title. */
    size?: 'title';
    disabled?: boolean;
}>) {
    const [open, setOpen] = React.useState(false);
    const anchorRef = React.useRef<View>(null);
    const several = props.selectedId === undefined;
    return <DropdownMenu
        testID={`${props.testID}-menu`}
        open={open}
        onOpenChange={setOpen}
        items={props.items}
        selectedId={props.selectedId}
        closeOnSelect={several ? false : undefined}
        matchTriggerWidth={false}
        // A name longer than the line ends in an ellipsis instead of pushing the sentence out of its window.
        triggerWrapperStyle={props.size === 'title' ? { maxWidth: '100%' } : undefined}
        popoverPhonePresentation="sheet"
        popoverAccessibilityLabel={props.title}
        onSelect={(id) => {
            if (!several) setOpen(false);
            props.onSelect(id);
        }}
        trigger={({ toggle }) => <WorkflowSentenceChip anchorRef={anchorRef} testID={props.testID} kind={props.size === 'title' ? 'verb' : 'option'} caret
            size={props.size} title={props.title} label={props.label} open={open} hasPopup="menu" onPress={toggle} disabled={props.disabled} />}
    />;
}
