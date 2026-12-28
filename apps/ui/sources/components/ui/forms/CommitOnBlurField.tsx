import * as React from 'react';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';

/**
 * A page text field whose draft commits when focus leaves it. A value that changes elsewhere meanwhile waits: what
 * is being typed stays, and the commit says which value it started from, until another value arrives.
 */
export function CommitOnBlurField(
  props: Readonly<{
    value: string;
    onCommit: (value: string, startedFrom: string) => void;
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
    /** Focus left the field, after any changed draft was committed. */
    onBlurred?: () => void;
  }>,
) {
  const [draft, setDraft] = React.useState(props.value);
  const lastValueRef = React.useRef(props.value);
  const startedFromRef = React.useRef<string | null>(null);
  const typingRef = React.useRef(false);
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
        typingRef.current = false;
        const startedFrom = startedFromRef.current ?? props.value;
        if (draft === startedFrom || draft === props.value) {
          startedFromRef.current = null;
          setDraft(props.value);
        } else props.onCommit(draft, startedFrom);
        props.onBlurred?.();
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
