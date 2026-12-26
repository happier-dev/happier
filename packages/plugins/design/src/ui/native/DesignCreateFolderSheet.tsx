import { useState } from 'react';
import { Button, FlowSheet, ModalCardFooterActions, TextField, usePluginHostApi } from '@happier-dev/plugin-ui';

import { errorText } from './designNativeActions.js';
import { say } from '../designText.js';

/** The New folder step: its name field and its one primary, for a sheet of its own or a step of another. */
export function useDesignNewFolder(onCreate: (name: string) => Promise<void>, testID: string) {
  const hostApi = usePluginHostApi();
  const [name, setName] = useState('');
  const [issue, setIssue] = useState<string>();
  const [saving, setSaving] = useState(false);
  const create = async () => {
    const title = name.trim();
    if (!title || saving) return;
    setSaving(true);
    setIssue(undefined);
    try {
      await onCreate(title);
      setName('');
    } catch (error) {
      setIssue(await errorText(hostApi, error, say('plugins.design.ui.theFolderCouldNotBe', 'The folder could not be created.')));
    } finally {
      setSaving(false);
    }
  };
  return {
    title: say('plugins.design.ui.newFolder', 'New folder'),
    issue,
    saving,
    field: (
      <TextField label={say('plugins.design.ui.name2', 'Name')} value={name} onChange={setName} autoFocus onSubmitEditing={() => void create()}
        testID={testID} />
    ),
    primary: (
      <Button
        title={say('plugins.design.ui.createFolder', 'Create folder')}
        variant="primary"
        disabled={!name.trim() || saving}
        busy={saving}
        onPress={() => void create()}
      />
    ),
  };
}

export function DesignCreateFolderSheet({ onClose, onCreate }: Readonly<{
  onClose(): void;
  onCreate(name: string): Promise<void>;
}>) {
  const folder = useDesignNewFolder(async (name) => {
    await onCreate(name);
    onClose();
  }, 'design.home.folder.new.name');
  return (
    <FlowSheet
      open
      onOpenChange={(open) => { if (!open && !folder.saving) onClose(); }}
      title={folder.title}
      footer={(
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: folder.saving }} note={folder.issue}>
          {folder.primary}
        </ModalCardFooterActions>
      )}
    >
      {folder.field}
    </FlowSheet>
  );
}
