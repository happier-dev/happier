import { useEffect, useRef, useState } from 'react';
import { Button, FlowSheet, ModalCardFooterActions, Select, Text } from '@happier-dev/plugin-ui';

import { chooseDesignArtifactFolder, type DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { chooseDesignArtifactOwner, type DesignTeamOwner } from '../designArtifactWrites.js';

import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { errorText, type DesignCreateWorkOptions, type DesignFramePresetId } from './designNativeActions.js';

const formats = [
  { value: 'default', label: 'Desktop and phone' },
  ...DESIGN_FRAME_PRESETS.map(({ id, name, width, height }) => ({
    value: id,
    label: name,
    description: `${width} × ${height}`,
  })),
] as const;

export function DesignCreateWorkSheet({ hostApi, onClose, onCreate }: Readonly<{
  hostApi: DesignArtifactFolderHost;
  onClose(): void;
  onCreate(options: DesignCreateWorkOptions): void;
}>) {
  const [presetId, setPresetId] = useState<DesignFramePresetId>();
  const [folderId, setFolderId] = useState<string | null>(null);
  const [errorTextValue, setErrorText] = useState<string>();
  const [owner, setOwner] = useState<DesignTeamOwner>();
  const [ownerLabel, setOwnerLabel] = useState<string>();
  const choosing = useRef<AbortController | null>(null);
  useEffect(() => () => choosing.current?.abort(), []);

  const choose = async (target: 'owner' | 'folder') => {
    if (choosing.current) return;
    const request = new AbortController();
    choosing.current = request;
    setErrorText(undefined);
    try {
      if (target === 'owner') {
        const selected = await chooseDesignArtifactOwner(hostApi, 'create', request.signal, owner);
        if (selected && !request.signal.aborted) {
          setOwner(selected.owner ?? undefined);
          setOwnerLabel(selected.label);
        }
      } else {
        const selected = await chooseDesignArtifactFolder(hostApi, request.signal, folderId);
        if (!request.signal.aborted && selected !== undefined) setFolderId(selected);
      }
    } catch (error) {
      if (!request.signal.aborted) setErrorText(errorText(error, `The ${target} picker could not open.`));
    } finally {
      choosing.current = null;
    }
  };
  return (
    <FlowSheet
      open
      onOpenChange={(open) => { if (!open) onClose(); }}
      title="Create a design"
      footer={(
        <ModalCardFooterActions cancel={{ onPress: onClose }}>
          <Button title="Create design" variant="primary" onPress={() => {
            if (!choosing.current) onCreate({ ...(presetId ? { presetId } : {}), ...(owner ? { owner } : folderId ? { folderId } : {}) });
          }} />
        </ModalCardFooterActions>
      )}
    >
      <Select
        label="Format"
        options={formats}
        value={presetId ?? 'default'}
        onChange={(value) => setPresetId(DESIGN_FRAME_PRESETS.find(({ id }) => id === value)?.id)}
      />
      <Button title={ownerLabel ? `Owner: ${ownerLabel}` : 'Choose owner'} variant="secondary" onPress={() => void choose('owner')} />
      {owner ? null : <Button title={folderId === null ? 'Choose folder' : 'Change folder'} variant="secondary" onPress={() => void choose('folder')} />}
      {errorTextValue ? <Text tone="danger" value={errorTextValue} /> : null}
    </FlowSheet>
  );
}
