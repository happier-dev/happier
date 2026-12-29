import { useEffect, useRef, useState } from 'react';
import { Button, FlowSheet, Item, ModalCardFooterActions, Select, Stack, Text } from '@happier-dev/plugin-ui';

import { chooseDesignArtifactFolder, designArtifactFolderName, type DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { chooseDesignArtifactOwner, type DesignOwnerSelection } from '../designArtifactWrites.js';
import { DesignOwnerRow } from '../DesignOwnerRow.js';

import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { errorText, type DesignCreateWorkOptions, type DesignFramePresetId } from './designNativeActions.js';
import { designPresetName } from '../designWorkIntents.js';
import { say } from '../designText.js';

const formats = () => [
  { value: 'default', label: say('plugins.design.ui.responsiveScreen', 'Responsive screen'), description: say('plugins.design.ui.oneFrameShownAtDesktop', 'One frame, shown at desktop and phone width') },
  ...DESIGN_FRAME_PRESETS.map(({ id, name, width, height }) => ({
    value: id,
    label: designPresetName({ id, name }),
    description: `${width} × ${height}`,
  })),
];

export function DesignCreateWorkSheet({ hostApi, folder: openFolder, initialPresetId, onClose, onCreate }: Readonly<{
  hostApi: DesignArtifactFolderHost;
  /** The folder the person is looking at: a new design is filed there unless they choose another. */
  folder?: Readonly<{ id: string; name: string }>;
  /** The format chosen at first; a design for a post starts in a post's size. */
  initialPresetId?: DesignFramePresetId;
  onClose(): void;
  onCreate(options: DesignCreateWorkOptions): void;
}>) {
  const [presetId, setPresetId] = useState<DesignFramePresetId | undefined>(initialPresetId);
  const [folder, setFolder] = useState<Readonly<{ id: string; name?: string }> | null>(openFolder ?? null);
  const [errorTextValue, setErrorText] = useState<string>();
  const [ownerSelection, setOwnerSelection] = useState<DesignOwnerSelection>();
  const owner = ownerSelection?.owner ?? undefined;
  const choosing = useRef<AbortController | null>(null);
  useEffect(() => () => choosing.current?.abort(), []);

  const openFolders = async () => {
    if (choosing.current) return;
    const request = new AbortController();
    const { signal } = request;
    choosing.current = request;
    setErrorText(undefined);
    try {
      const id = await chooseDesignArtifactFolder(hostApi, signal, folder?.id ?? null);
      if (id === undefined || signal.aborted || id === folder?.id) return;
      const name = id === null ? undefined : await designArtifactFolderName(hostApi, id, signal, true);
      if (!signal.aborted) setFolder(id === null ? null : { id, ...(name === undefined ? {} : { name }) });
    } catch (error) {
      const message = await errorText(hostApi, error, say('plugins.design.ui.theFolderPickerCouldNot', 'The folder picker could not open.'), signal);
      if (!signal.aborted) setErrorText(message);
    } finally {
      choosing.current = null;
    }
  };

  const chooseOwner = async () => {
    if (choosing.current) return;
    const request = new AbortController();
    choosing.current = request;
    setErrorText(undefined);
    try {
      const selected = await chooseDesignArtifactOwner(hostApi, 'create', request.signal, owner);
      if (selected && !request.signal.aborted) setOwnerSelection(selected);
    } catch (error) {
      const message = await errorText(hostApi, error, say('plugins.design.ui.theOwnerPickerCouldNot', 'The owner picker could not open.'), request.signal);
      if (!request.signal.aborted) setErrorText(message);
    } finally {
      choosing.current = null;
    }
  };
  return (
    <FlowSheet
      open
      onOpenChange={open => { if (!open) onClose(); }}
      title={say('plugins.design.ui.createADesign', 'Create a design')}
      footer={(
        <ModalCardFooterActions cancel={{ onPress: onClose }}>
          <Button title={say('plugins.design.ui.createDesign', 'Create design')} variant="primary" onPress={() => {
            if (!choosing.current) onCreate({ ...(presetId ? { presetId } : {}), ...(owner ? { owner } : folder ? { folderId: folder.id } : {}) });
          }} />
        </ModalCardFooterActions>
      )}
    >
      <Select
        label={say('plugins.design.ui.format', 'Format')}
        options={formats()}
        value={presetId ?? 'default'}
        onChange={(value) => setPresetId(DESIGN_FRAME_PRESETS.find(({ id }) => id === value)?.id)}
      />
      <Stack gap="none">
        <DesignOwnerRow label={ownerSelection?.label} onPress={() => void chooseOwner()} />
        {owner ? null : <Item title={say('plugins.design.ui.folder', 'Folder')} detail={folder?.name ?? (folder ? say('plugins.design.ui.chosen', 'Chosen') : say('plugins.design.ui.none', 'None'))} onPress={() => void openFolders()} />}
      </Stack>
      {errorTextValue ? <Text tone="danger" value={errorTextValue} /> : null}
    </FlowSheet>
  );
}
