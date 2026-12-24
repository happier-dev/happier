import { useEffect, useState } from 'react';
import { Button, FlowSheet, ModalCardFooterActions, TextField, usePluginUiFocusTarget } from '@happier-dev/plugin-ui';

import { errorText } from './designNativeActions.js';

export function DesignCreateFolderSheet({ onClose, onCreate }: Readonly<{
  onClose(): void;
  onCreate(name: string): Promise<void>;
}>) {
  const [name, setName] = useState('');
  const [issue, setIssue] = useState<string>();
  const [saving, setSaving] = useState(false);
  // The sheet asks one thing: the keyboard starts in it.
  const field = usePluginUiFocusTarget();
  useEffect(() => { field.focus(); }, [field]);
  const create = async () => {
    const title = name.trim();
    if (!title || saving) return;
    setSaving(true);
    setIssue(undefined);
    try {
      await onCreate(title);
      onClose();
    } catch (error) {
      setIssue(errorText(error, 'The folder could not be created.'));
      setSaving(false);
    }
  };
  return (
    <FlowSheet
      open
      onOpenChange={(open) => { if (!open && !saving) onClose(); }}
      title="New folder"
      footer={(
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: saving }} note={issue}>
          <Button
            title="Create folder"
            variant="primary"
            disabled={!name.trim() || saving}
            busy={saving}
            onPress={() => void create()}
          />
        </ModalCardFooterActions>
      )}
    >
      <TextField label="Name" value={name} onChange={setName} focusTarget={field} onSubmitEditing={() => void create()}
        testID="design.home.folder.new.name" />
    </FlowSheet>
  );
}
