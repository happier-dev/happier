import * as React from 'react';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';

/**
 * A page text field whose draft commits when focus leaves it. A value that changes elsewhere meanwhile waits: what
 * is being typed stays, and the commit says which value it started from, until another value arrives.
 */
export function CommitOnBlurField(
  props: Readonly<{
    value: string;
    onCommit: (value: string, startedFrom: string) => void | Promise<boolean>;
    accessibilityLabel: string;
    multiline?: boolean;
    minLines?: number;
    growWithText?: boolean;
    editable?: boolean;
    placeholder?: string;
    testID?: string;
    onDraftChange?: (value: string) => void;
    presentation?: 'field' | 'document';
    monospace?: boolean;
    autoFocus?: boolean;
    /** Focus left without a change, or the changed draft was accepted. */
    onBlurred?: () => void;
  }>,
) {
  const [draft, setDraft] = React.useState(props.value);
  const lastValueRef = React.useRef(props.value);
  const startedFromRef = React.useRef<string | null>(null);
  const typingRef = React.useRef(false);
  const draftRef = React.useRef(draft);
  draftRef.current = draft;
  if (lastValueRef.current !== props.value) {
    lastValueRef.current = props.value;
    if (!typingRef.current) {
      startedFromRef.current = null;
      setDraft(props.value);
    }
  }
  return (
    <FieldTextInput
      testID={props.testID}
      value={draft}
      onChangeText={(next) => {
        startedFromRef.current ??= props.value;
        typingRef.current = true;
        setDraft(next);
        props.onDraftChange?.(next);
      }}
      onBlur={() => {
        const startedFrom = startedFromRef.current ?? props.value;
        if (draft === startedFrom || draft === props.value) {
          typingRef.current = false;
          startedFromRef.current = null;
          setDraft(props.value);
          props.onBlurred?.();
          return;
        }
        const accepted = props.onCommit(draft, startedFrom);
        if (accepted === undefined) {
          typingRef.current = false;
          props.onBlurred?.();
          return;
        }
        // Until the save is accepted the draft stays as typed; later typing then starts from the saved text.
        void accepted.then((saved) => {
          if (!saved) return;
          if (draftRef.current !== draft) {
            startedFromRef.current = draft;
            return;
          }
          typingRef.current = false;
          startedFromRef.current = null;
          props.onBlurred?.();
        });
      }}
      autoFocus={props.autoFocus}
      accessibilityLabel={props.accessibilityLabel}
      multiline={props.multiline}
      minLines={props.minLines}
      growWithText={props.growWithText}
      editable={props.editable}
      placeholder={props.placeholder}
      presentation={props.presentation}
      monospace={props.monospace}
    />
  );
}
