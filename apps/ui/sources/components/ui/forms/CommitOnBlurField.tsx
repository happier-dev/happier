import * as React from 'react';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';

/**
 * A page text field whose draft commits when focus leaves it. A value that changes elsewhere meanwhile waits: what
 * is being typed stays, and the commit says which value it started from.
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
  const typingFromRef = React.useRef<string | null>(null);
  if (lastValueRef.current !== props.value) {
    lastValueRef.current = props.value;
    if (typingFromRef.current === null) setDraft(props.value);
  }
  return (
    <FieldTextInput
      testID={props.testID}
      value={draft}
      onChangeText={(next) => {
        typingFromRef.current ??= props.value;
        setDraft(next);
        props.onDraftChange?.(next);
      }}
      onBlur={() => {
        const startedFrom = typingFromRef.current ?? props.value;
        typingFromRef.current = null;
        if (draft === startedFrom) setDraft(props.value);
        else if (draft !== props.value) props.onCommit(draft, startedFrom);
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
