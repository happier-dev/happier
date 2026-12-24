import { useState } from 'react';
import { Button, FlowSheet, ModalCardFooterActions, TextField, usePluginHostApi } from '@happier-dev/plugin-ui';

import { errorText } from './designNativeActions.js';
import { say } from '../designText.js';

export function DesignCreateFolderSheet({ onClose, onCreate }: Readonly<{
  onClose(): void;
  onCreate(name: string): Promise<void>;
}>) {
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
      onClose();
    } catch (error) {
      setIssue(await errorText(hostApi, error, say('plugins.design.ui.theFolderCouldNotBe', 'The folder could not be created.')));
      setSaving(false);
    }
  };
  return (
    <FlowSheet
      open
      onOpenChange={(open) => { if (!open && !saving) onClose(); }}
      title={say('plugins.design.ui.newFolder', 'New folder')}
      footer={(
        <ModalCardFooterActions cancel={{ onPress: onClose, disabled: saving }} note={issue}>
          <Button
            title={say('plugins.design.ui.createFolder', 'Create folder')}
            variant="primary"
            disabled={!name.trim() || saving}
            busy={saving}
            onPress={() => void create()}
          />
        </ModalCardFooterActions>
      )}
    >
      <TextField label={say('plugins.design.ui.name2', 'Name')} value={name} onChange={setName} autoFocus onSubmitEditing={() => void create()}
        testID="design.home.folder.new.name" />
    </FlowSheet>
  );
}
