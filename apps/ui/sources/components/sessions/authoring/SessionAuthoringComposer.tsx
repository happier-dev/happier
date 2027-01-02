import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import { composerRefV1Key } from '@happier-dev/protocol/plugins/ui/composerRef';
import * as React from 'react';
import { Platform, View } from 'react-native';

import {
    MultiTextInput,
    type MultiTextInputHandle,
    type MultiTextInputProps,
    type TextInputState,
} from '@/components/ui/forms/MultiTextInput';
import { applyDictationToComposer } from '@/components/sessions/agentInput/applyDictationToComposer';
import { useTextInputDictation, type TextInputDictation } from '@/voice/dictation/useTextInputDictation';
import { VoiceDictationTranscriptPreview } from '@/voice/dictation/VoiceDictationTranscriptPreview';

export type SessionAuthoringComposerDictation = TextInputDictation;

export function useSessionAuthoringComposerDictation(input: Readonly<{
    composerRef: ComposerRefV1 | null;
    fieldLabel?: string;
    enabled: boolean;
    presented: boolean;
    editable: boolean;
    transcriptionSessionId: string | null;
    inputRef: React.RefObject<MultiTextInputHandle | null>;
    stateRef: React.MutableRefObject<TextInputState>;
    onDictationHandback?: (text: string) => boolean;
}>): SessionAuthoringComposerDictation {
    const composerKey = React.useMemo(
        () => input.composerRef === null ? '' : composerRefV1Key(input.composerRef),
        [input.composerRef],
    );
    return useTextInputDictation({
        controlId: composerKey,
        fieldLabel: input.fieldLabel,
        enabled: input.enabled,
        presented: input.presented,
        editable: input.editable,
        transcriptionSessionId: input.transcriptionSessionId,
        onDictationHandback: input.onDictationHandback,
        onTranscription(text) {
            const field = input.inputRef.current;
            if (!field) return false;
            if (field.editAtSelection) {
                const delivery = field.editAtSelection(state => applyDictationToComposer({ input: null, state, text }));
                if (delivery === true && input.presented) field.focus();
                return delivery;
            }
            input.stateRef.current = applyDictationToComposer({
                input: field,
                state: input.stateRef.current,
                text,
                focus: input.presented,
            });
            return true;
        },
    });
}

export type SessionAuthoringComposerProps = MultiTextInputProps & Readonly<{
    /** Exact host-owned document identity; it is never an execution Session substitute. */
    composerRef: ComposerRefV1 | null;
    /** Real Session context for Session-aware STT routing; absent for portable drafts. */
    transcriptionSessionId?: string | null;
    dictationEnabled?: boolean;
    presented?: boolean;
    onDictationHandback?: (text: string) => boolean;
    /** Lets the host place the canonical dictation control in its existing field chrome. */
    renderDictationAccessory?: (dictation: SessionAuthoringComposerDictation) => React.ReactNode;
}>;

function SessionAuthoringComposerDictationAccessory(props: Readonly<{
    composerRef: ComposerRefV1 | null;
    fieldLabel?: string;
    presented: boolean;
    editable: boolean;
    transcriptionSessionId: string | null;
    inputRef: React.RefObject<MultiTextInputHandle | null>;
    stateRef: React.MutableRefObject<TextInputState>;
    onDictationHandback?: (text: string) => boolean;
    focusRef: React.MutableRefObject<TextInputDictation['onFocus'] | null>;
    render: NonNullable<SessionAuthoringComposerProps['renderDictationAccessory']>;
}>): React.ReactElement {
    const dictation = useSessionAuthoringComposerDictation({
        composerRef: props.composerRef, fieldLabel: props.fieldLabel, enabled: true, presented: props.presented, editable: props.editable,
        transcriptionSessionId: props.transcriptionSessionId, inputRef: props.inputRef, stateRef: props.stateRef,
        onDictationHandback: props.onDictationHandback,
    });
    React.useLayoutEffect(() => {
        props.focusRef.current = dictation.onFocus;
        return () => { props.focusRef.current = null; };
    }, [dictation.onFocus, props.focusRef]);
    return <>{props.render(dictation)}</>;
}

/** A host may lay the field in a row (the composer's card): the field takes that row's width as it does alone. */
const FIELD_COLUMN_STYLE = { width: '100%', minWidth: 0, flexShrink: Platform.OS === 'web' ? 1 : 0 } as const;

/**
 * The origin-neutral authoring text surface shared by live Session and Workflow
 * composers. It owns text selection plus Dictation's exact live-composer
 * correlation only; persistence, submission, references, attachments and
 * runtime authority remain with the controlled host.
 */
const SessionAuthoringComposerSurface = React.forwardRef<
    MultiTextInputHandle,
    SessionAuthoringComposerProps
>((props, forwardedRef) => {
    const {
        composerRef,
        transcriptionSessionId,
        dictationEnabled = false,
        presented = true,
        renderDictationAccessory,
        onDictationHandback,
        onStateChange,
        value,
        ...inputProps
    } = props;
    const inputRef = React.useRef<MultiTextInputHandle>(null);
    React.useImperativeHandle(forwardedRef, () => inputRef.current!);

    const stateRef = React.useRef<TextInputState>({
        text: value,
        selection: { start: value.length, end: value.length },
    });
    React.useEffect(() => {
        if (stateRef.current.text === value) return;
        const selection = stateRef.current.selection;
        stateRef.current = {
            text: value,
            selection: {
                start: Math.min(selection.start, value.length),
                end: Math.min(selection.end, value.length),
            },
        };
    }, [value]);

    const handleStateChange = React.useCallback((state: TextInputState) => {
        stateRef.current = state;
        onStateChange?.(state);
    }, [onStateChange]);

    const dictationFocus = React.useRef<TextInputDictation['onFocus'] | null>(null);
    const handleFocus = React.useCallback(() => {
        void dictationFocus.current?.();
        inputProps.onFocus?.();
    }, [inputProps.onFocus]);

    return (
        <>
            <View style={FIELD_COLUMN_STYLE}>
                <MultiTextInput
                    {...inputProps}
                    ref={inputRef}
                    value={value}
                    onStateChange={handleStateChange}
                    onFocus={handleFocus}
                />
                {/* The words being heard stand under the draft on its own text edges, clear of the field's tools. */}
                {composerRef && presented && inputProps.editable !== false
                    ? <VoiceDictationTranscriptPreview controlId={composerRefV1Key(composerRef)} style={[inputProps.textStyle, {
                        paddingLeft: inputProps.paddingLeft, paddingRight: inputProps.paddingRight, paddingBottom: inputProps.paddingBottom,
                    }]} />
                    : null}
            </View>
            {dictationEnabled && renderDictationAccessory
                ? <SessionAuthoringComposerDictationAccessory composerRef={composerRef} presented={presented}
                    fieldLabel={inputProps.accessibilityLabel ?? inputProps.placeholder}
                    editable={inputProps.editable !== false} transcriptionSessionId={transcriptionSessionId ?? null}
                    inputRef={inputRef} stateRef={stateRef} focusRef={dictationFocus} render={renderDictationAccessory}
                    onDictationHandback={onDictationHandback} />
                : null}
        </>
    );
});

SessionAuthoringComposerSurface.displayName = 'SessionAuthoringComposerSurface';

export const SessionAuthoringComposer = React.forwardRef<MultiTextInputHandle, SessionAuthoringComposerProps>((props, ref) => {
    return <SessionAuthoringComposerSurface {...props} ref={ref} />;
});
SessionAuthoringComposer.displayName = 'SessionAuthoringComposer';
