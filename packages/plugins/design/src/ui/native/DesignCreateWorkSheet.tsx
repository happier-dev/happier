import { useEffect, useRef, useState } from 'react';
import { Button, FlowSheet, Icon, Item, LoadingState, ModalCardFooterActions, Select, Stack, Text } from '@happier-dev/plugin-ui';

import { createDesignFolder, type DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { chooseDesignArtifactOwner, type DesignTeamOwner } from '../designArtifactWrites.js';

import { DESIGN_FRAME_PRESETS } from '../../artifacts/designFramePresets.js';
import { useDesignNewFolder } from './DesignCreateFolderSheet.js';
import { designFolderTree, readDesignFolderList, type DesignFolderRead } from './designHomeFolders.js';
import { errorText, type DesignCreateWorkOptions, type DesignFramePresetId } from './designNativeActions.js';
import { designPresetName } from '../designWorkIntents.js';
import { say } from '../designText.js';

/** The folder choice's row for a design that is filed nowhere; folder ids are the host's. */
const UNFILED = 'none';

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
  const [folder, setFolder] = useState<Readonly<{ id: string; name: string }> | null>(openFolder ?? null);
  // The folder is chosen in this same sheet (DESIGN.md, Flow surfaces: one frame with steps), and may be made there.
  const [step, setStep] = useState<'design' | 'folder' | 'new-folder'>('design');
  const [folderList, setFolderList] = useState<DesignFolderRead>();
  const [draftFolderId, setDraftFolderId] = useState(UNFILED);
  const [errorTextValue, setErrorText] = useState<string>();
  const [owner, setOwner] = useState<DesignTeamOwner>();
  const [ownerLabel, setOwnerLabel] = useState<string>();
  const choosing = useRef<AbortController | null>(null);
  useEffect(() => () => choosing.current?.abort(), []);

  const readFolders = async (signal?: AbortSignal) =>
    setFolderList(readDesignFolderList(await hostApi.executeAction('artifact.folders.list', {}, { signal })));
  const openFolders = async () => {
    if (choosing.current) return;
    const request = new AbortController();
    choosing.current = request;
    setErrorText(undefined);
    setFolderList(undefined);
    setDraftFolderId(folder?.id ?? UNFILED);
    setStep('folder');
    try {
      await readFolders(request.signal);
    } catch (error) {
      const message = await errorText(hostApi, error, say('plugins.design.ui.yourFoldersCouldNotBe', 'Your folders could not be read.'), request.signal);
      if (!request.signal.aborted) setErrorText(message);
    } finally {
      if (choosing.current === request) choosing.current = null;
    }
  };
  const showDesign = () => {
    choosing.current?.abort();
    choosing.current = null;
    setErrorText(undefined);
    setStep('design');
  };
  const newFolder = useDesignNewFolder(async (name) => {
    if (!folderList) return;
    const id = await createDesignFolder(hostApi, { name, parentId: null }, folderList.revision, () => readFolders());
    setFolder({ id, name });
    showDesign();
  }, 'design.create.folder.new.name');

  const chooseOwner = async () => {
    if (choosing.current) return;
    const request = new AbortController();
    choosing.current = request;
    setErrorText(undefined);
    try {
      const selected = await chooseDesignArtifactOwner(hostApi, 'create', request.signal, owner);
      if (selected && !request.signal.aborted) {
        setOwner(selected.owner ?? undefined);
        setOwnerLabel(selected.label);
      }
    } catch (error) {
      const message = await errorText(hostApi, error, say('plugins.design.ui.theOwnerPickerCouldNot', 'The owner picker could not open.'), request.signal);
      if (!request.signal.aborted) setErrorText(message);
    } finally {
      choosing.current = null;
    }
  };
  const close = (open: boolean) => { if (!open && !newFolder.saving) onClose(); };
  // An action of its own: a phone's sheet leaves the footer's cancel to its close, which would end the whole flow.
  const back = (onPress: () => void, disabled = false) =>
    <Button title={say('plugins.design.ui.back', 'Back')} variant="plain" disabled={disabled} onPress={onPress} />;
  if (step === 'new-folder') return (
    <FlowSheet
      open
      onOpenChange={close}
      title={newFolder.title}
      screenKey={step}
      footer={(
        <ModalCardFooterActions note={newFolder.issue}>
          {back(() => setStep('folder'), newFolder.saving)}
          {newFolder.primary}
        </ModalCardFooterActions>
      )}
    >
      {newFolder.field}
    </FlowSheet>
  );
  if (step === 'folder') {
    const tree = folderList && designFolderTree(folderList.folders, [], new Map());
    return (
      <FlowSheet
        open
        onOpenChange={close}
        title={say('plugins.design.ui.chooseAFolder', 'Choose a folder')}
        screenKey={step}
        footer={(
          <ModalCardFooterActions>
            {back(showDesign)}
            <Button title={say('plugins.design.ui.done', 'Done')} variant="primary" disabled={!tree} onPress={() => {
              setFolder(tree?.byId.get(draftFolderId) ?? null);
              showDesign();
            }} />
          </ModalCardFooterActions>
        )}
      >
        {errorTextValue ? <Text tone="danger" value={errorTextValue} /> : tree ? (
          <>
            <Select
              label={say('plugins.design.ui.folder', 'Folder')}
              options={[
                { value: UNFILED, label: say('plugins.design.ui.none', 'None') },
                ...[...tree.byId.keys()].map((id) => ({ value: id, label: tree.path(id).map(({ name }) => name).join(' / ') })),
              ]}
              value={draftFolderId}
              onChange={(value) => setDraftFolderId(String(value))}
            />
            <Item title={newFolder.title} icon={<Icon name="add" size="small" tone="secondary" />} showChevron={false} onPress={() => setStep('new-folder')} />
          </>
        ) : <LoadingState layout="line" rows={3} rowShape="compact" />}
      </FlowSheet>
    );
  }
  return (
    <FlowSheet
      open
      onOpenChange={close}
      title={say('plugins.design.ui.createADesign', 'Create a design')}
      screenKey={step}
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
        <Item title={say('plugins.design.ui.owner', 'Owner')} detail={ownerLabel ?? say('plugins.design.ui.yours', 'Yours')} onPress={() => void chooseOwner()} />
        {owner ? null : <Item title={say('plugins.design.ui.folder', 'Folder')} detail={folder ? folder.name : say('plugins.design.ui.none', 'None')} onPress={() => void openFolders()} />}
      </Stack>
      {errorTextValue ? <Text tone="danger" value={errorTextValue} /> : null}
    </FlowSheet>
  );
}
