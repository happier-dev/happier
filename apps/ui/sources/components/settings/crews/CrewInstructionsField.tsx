import * as React from 'react';
import { Keyboard, Platform, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { createHappierMarkdownEditorModeControl, HAPPIER_FIELD_BOX_METRICS } from '@happier-dev/plugin-ui/presentation';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import type { TextEditorHandle } from '@/components/ui/code/editor/codeEditorTypes';
import { useCommitOnBlurDraft } from '@/components/ui/forms/useCommitOnBlurDraft';
import { MarkdownCodeEditorField } from '@/components/ui/markdown/editor/MarkdownCodeEditorField';
import { MarkdownEditModeToggle } from '@/components/ui/markdown/editorChrome/MarkdownEditModeToggle';
import { Text } from '@/components/ui/text/Text';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { t } from '@/text';

/** Stands for the name in the translated sentence, so the name alone can be a link wherever a language puts it. */
const NAME_PLACE = '\u0000';

/** What a row's Role is already told: the sentence that names the Role, which opens it, and its first lines. */
export function CrewRoleInstructions({ testID, roleName, instructions, onOpenRole }: Readonly<{
    testID: string; roleName: string; instructions: string; onOpenRole?: () => void;
}>) {
    const [open, setOpen] = React.useState(false);
    const [before, after] = t('crews.instructionsFrom', { name: NAME_PLACE }).split(NAME_PLACE);
    return <View style={styles.role}>
        <Text variant="label">{before}{onOpenRole
            ? <TextLinkButton testID={`${testID}.role`} presentation="inline" label={roleName} onPress={onOpenRole} />
            : roleName}{after}</Text>
        <View style={styles.quote}>
            <Text variant="reading" numberOfLines={open ? undefined : 4}>{instructions}</Text>
            {open ? null : <TextLinkButton label={t('crews.showAll')} onPress={() => setOpen(true)} />}
        </View>
    </View>;
}

export type CrewInstructionsDraft = Readonly<{
    save: (waitForSave: boolean) => Promise<boolean>;
    readDirty: () => boolean;
}>;

/** A row's own instructions in the app's one Markdown editor. Typing stays here; focus leaving it is the save. */
export function CrewInstructionsField(props: Readonly<{
    testID: string;
    label: string;
    value: string;
    editable: boolean;
    offline: boolean;
    /** Beside a Role this only adds to what the Role says, so it opens as a few lines without a toolbar. */
    adds: boolean;
    onCommit: (value: string, startedFrom: string) => Promise<boolean>;
    registerDraft: (draft: CrewInstructionsDraft) => () => void;
}>) {
    if (!props.editable) return props.value ? <View testID={props.testID} style={styles.field}>
        <Text variant="label">{props.label}</Text>
        <Text variant="reading">{props.value}</Text>
    </View> : null;
    return <CrewInstructionsEditor {...props} />;
}

function CrewInstructionsEditor(props: React.ComponentProps<typeof CrewInstructionsField>) {
    const { draft, onChangeText, onBlur, readDirty } = useCommitOnBlurDraft(props);
    const editorRef = React.useRef<TextEditorHandle | null>(null);
    // The editor holds its own text; one it did not write (saved elsewhere, theirs kept) starts it anew.
    const seed = React.useRef({ text: draft, generation: 0 });
    if (seed.current.text !== draft) seed.current = { text: draft, generation: seed.current.generation + 1 };
    const change = useEventCallback((next: string) => {
        seed.current = { ...seed.current, text: next };
        onChangeText(next);
    });
    const readPendingInstructions = useEventCallback(() =>
        readDirty() || readDirty(editorRef.current?.getValue()));
    const leave = useEventCallback(async (waitForSave = false) => {
        // An initializing or retired surface can only hand over its last published draft.
        await editorRef.current?.flushPendingChange().catch(() => undefined);
        if (props.offline) return !readPendingInstructions();
        const accepted = onBlur();
        return waitForSave ? accepted : true;
    });
    const [modeControl] = React.useState(createHappierMarkdownEditorModeControl);
    const { registerDraft } = props;
    React.useLayoutEffect(() => registerDraft({ save: leave, readDirty: readPendingInstructions }), [registerDraft, leave, readPendingInstructions]);
    React.useEffect(() => {
        // A phone's editor reports no blur: its keyboard going away is the end of typing.
        const hidden = Platform.OS === 'web' ? null : Keyboard.addListener('keyboardDidHide', () => { void leave(); });
        return () => { hidden?.remove(); };
    }, [leave]);
    return <View style={styles.field}>
        <View style={styles.head}>
            <Text variant="label">{props.label}</Text>
            {props.adds ? <MarkdownEditModeToggle control={modeControl} testID={`${props.testID}.mode`} /> : null}
        </View>
        <View style={props.adds ? styles.few : styles.whole} {...(Platform.OS === 'web' ? { onBlur: (event: FocusLeave) => {
            // From the text to its own toolbar is not leaving.
            if (!event.currentTarget?.contains?.(event.relatedTarget ?? event.nativeEvent?.relatedTarget ?? null)) void leave();
        } } as object : {})}>
            <MarkdownCodeEditorField testID={props.testID} editorRef={editorRef} resetKey={`${props.testID}:${seed.current.generation}`}
                value={draft} onChange={change} changeDebounceMs={0} language="markdown" accessibilityLabel={props.label}
                readOnly={props.offline} presentation="field" formatting={props.adds ? 'selection' : 'toolbar'}
                modeControl={props.adds ? modeControl : undefined} />
        </View>
    </View>;
}

type FocusLeave = Readonly<{
    currentTarget?: Readonly<{ contains?: (target: unknown) => boolean }> | null;
    relatedTarget?: unknown;
    nativeEvent?: Readonly<{ relatedTarget?: unknown }>;
}>;

const styles = StyleSheet.create(theme => ({
    role: { gap: theme.space.s4 },
    quote: { gap: theme.space.s4, borderInlineStartWidth: 1, borderColor: theme.colors.border.default, paddingInlineStart: theme.space.s12 },
    field: { gap: theme.space.s4 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: theme.space.s8 },
    few: { minHeight: 4 * HAPPIER_FIELD_BOX_METRICS.lineHeightPx },
    whole: { minHeight: 7 * HAPPIER_FIELD_BOX_METRICS.lineHeightPx },
}));
