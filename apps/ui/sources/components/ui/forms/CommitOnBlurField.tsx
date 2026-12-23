import * as React from 'react';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';

/** A page text field whose draft commits when focus leaves it. */
export function CommitOnBlurField(
  props: Readonly<{
    value: string;
    onCommit: (value: string) => void;
    accessibilityLabel: string;
    multiline?: boolean;
    minLines?: number;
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
  if (lastValueRef.current !== props.value) {
    lastValueRef.current = props.value;
    setDraft(props.value);
  }
  return (
    <FieldTextInput
      testID={props.testID}
      value={draft}
      onChangeText={(next) => {
        setDraft(next);
        props.onDraftChange?.(next);
      }}
      onBlur={() => {
        if (draft !== props.value) props.onCommit(draft);
        props.onBlurred?.();
      }}
      autoFocus={props.autoFocus}
      accessibilityLabel={props.accessibilityLabel}
      multiline={props.multiline}
      minLines={props.minLines}
      editable={props.editable}
      placeholder={props.placeholder}
      presentation={props.presentation}
      monospace={props.monospace}
    />
  );
}
