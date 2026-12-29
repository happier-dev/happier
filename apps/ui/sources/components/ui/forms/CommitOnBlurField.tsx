import * as React from 'react';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { useCommitOnBlurDraft, type RegisterCommitOnBlurDraft } from '@/components/ui/forms/useCommitOnBlurDraft';

/** A page text field whose draft commits when focus leaves it (`useCommitOnBlurDraft`). */
export function CommitOnBlurField(
  props: Readonly<{
    value: string;
    onCommit: (value: string, startedFrom: string) => void | Promise<boolean>;
    accessibilityLabel: string;
    multiline?: boolean;
    minLines?: number;
    growWithText?: boolean;
    editable?: boolean;
    offline?: boolean;
    registerDraft?: RegisterCommitOnBlurDraft;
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
  const { draft, onChangeText, onBlur } = useCommitOnBlurDraft(props);
  return (
    <FieldTextInput
      testID={props.testID}
      value={draft}
      onChangeText={onChangeText}
      onBlur={onBlur}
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
