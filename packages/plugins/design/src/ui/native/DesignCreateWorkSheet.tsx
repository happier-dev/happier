import { useEffect, useRef, useState } from 'react';
import { Button, FlowSheet, Item, ModalCardFooterActions, Select, Stack, Text } from '@happier-dev/plugin-ui';

import { chooseDesignArtifactFolder, designArtifactFolderName, type DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { chooseDesignArtifactOwner, type DesignTeamOwner } from '../designArtifactWrites.js';

import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { errorText, type DesignCreateWorkOptions, type DesignFramePresetId } from './designNativeActions.js';

const formats = [
  { value: 'default', label: 'Responsive screen', description: 'One frame, shown at desktop and phone width' },
  ...DESIGN_FRAME_PRESETS.map(({ id, name, width, height }) => ({
    value: id,
    label: name,
    description: `${width} × ${height}`,
  })),
] as const;

export function DesignCreateWorkSheet({ hostApi, folder: openFolder, onClose, onCreate }: Readonly<{
  hostApi: DesignArtifactFolderHost;
  /** The folder the person is looking at: a new design is filed there unless they choose another. */
  folder?: Readonly<{ id: string; name: string }>;
  onClose(): void;
  onCreate(options: DesignCreateWorkOptions): void;
}>) {
  const [presetId, setPresetId] = useState<DesignFramePresetId>();
  const [folder, setFolder] = useState<Readonly<{ id: string; name?: string }> | null>(openFolder ?? null);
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
        const selected = await chooseDesignArtifactFolder(hostApi, request.signal, folder?.id ?? null);
        if (request.signal.aborted || selected === undefined) return;
        setFolder(selected === null ? null : { id: selected });
        const name = selected === null ? undefined : await designArtifactFolderName(hostApi, selected, request.signal);
        if (selected !== null && name && !request.signal.aborted) setFolder({ id: selected, name });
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
            if (!choosing.current) onCreate({ ...(presetId ? { presetId } : {}), ...(owner ? { owner } : folder ? { folderId: folder.id } : {}) });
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
      <Stack gap="none">
        <Item title="Owner" detail={ownerLabel ?? 'Yours'} onPress={() => void choose('owner')} />
        {owner ? null : <Item title="Folder" detail={folder ? folder.name ?? 'Chosen' : 'None'} onPress={() => void choose('folder')} />}
      </Stack>
      {errorTextValue ? <Text tone="danger" value={errorTextValue} /> : null}
    </FlowSheet>
  );
}
