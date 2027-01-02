import { useId, useMemo, useRef, useState } from 'react';
import { isRecord, type JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { RegistryAssetItemTypeV1Schema, RegistryAssetMediaTypeV1Schema } from '@happier-dev/plugin-sdk/resources';

import { createDesignAssetPackArtifactInput, type DesignAssetPackSaveInputV1 } from '../artifacts/designAssetPack.js';
import {
  readDesignAssetImportSelectionV1,
  type DesignAssetImportDiagnosticV1,
  type DesignAssetImportFileV1,
  type DesignAssetImportMetadataV1,
} from '../artifacts/designAssetImportFiles.js';
import {
  DESIGN_IMAGE_MIME_TYPES,
  designImageMimeFromFilename,
  prepareDesignMediaImport,
  type DesignSvgImportMode,
} from '../artifacts/designMediaImport.js';
import { serializeDesignMarkup } from '../artifacts/designCode.js';
import { DesignForm } from './DesignForm.js';
import { errorMessage, failureText, type PresentDesignFailure } from './designMessages.js';
import { say, sayCount } from './designText.js';

export type DesignAssetImportSelection = Readonly<{
  title: string;
  items: readonly DesignAssetImportItem[];
}>;

export type DesignAssetImportItem = Readonly<ReturnType<typeof prepareDesignMediaImport> & {
  metadata?: DesignAssetImportMetadataV1;
  originalFile?: File;
  workAssetId?: string;
}>;

type PickedFile = DesignAssetImportFileV1 & Readonly<{ originalFile?: File }>;

const diagnosticMessages: Record<DesignAssetImportDiagnosticV1['code'], string> = {
  invalid_iconify_icon: say('plugins.design.ui.couldNotBeReadAs', 'could not be read as an Iconify icon'),
  invalid_iconify_json: say('plugins.design.ui.couldNotBeReadAsAn', 'could not be read as an Iconify collection'),
  unsupported_selection: say('plugins.design.ui.isNotASupportedImage', 'is not a supported image or asset package'),
};

export type DesignAssetImportExecuteAction = (action: 'artifact.create', input: JsonValue,
  options: { signal: AbortSignal }) => Promise<unknown>;

export type OpenDesignAssetPack = (artifactId: string, signal: AbortSignal) => Promise<void>;
type SavedPack = Readonly<{ artifactId: string; name: string }>;

type Props = Readonly<{
  signal: AbortSignal;
  defaultMode: DesignSvgImportMode;
  initialItem?: DesignAssetImportItem;
  executeAction: DesignAssetImportExecuteAction;
  presentFailure?: PresentDesignFailure;
  onOpenPack?: OpenDesignAssetPack;
  onImportPlaced?: () => void;
  onImport(selection: DesignAssetImportSelection, onPlaced: () => void,
    keepRetry: (retry: () => Promise<void>) => void): Promise<boolean | void>;
}>;

export function DesignAssetImportPicker({ signal, defaultMode, initialItem, executeAction, presentFailure, onOpenPack, onImport, onImportPlaced }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const pendingImport = useRef<{ selection: DesignAssetImportSelection; retry?: () => Promise<void> } | undefined>(undefined);
  const pendingPack = useRef<{ selection: DesignAssetImportSelection; form: string; packs: SavedPack[] } | undefined>(undefined);
  const radioGroup = useId();
  const [picked, setPicked] = useState<Readonly<{
    title: string;
    images: readonly PickedFile[];
    diagnostics: readonly DesignAssetImportDiagnosticV1[];
  }> | undefined>(() => {
    if (!initialItem) return;
    const { media, metadata, originalFile } = initialItem;
    return {
      title: media.label.replace(/\.[^.]+$/u, '') || media.label,
      images: [{ path: media.label, mime: media.mime, bytes: media.bytes, source: 'selected',
        ...(metadata ? { metadata } : {}), ...(originalFile ? { originalFile } : {}) }],
      diagnostics: [],
    };
  });
  const [mode, setMode] = useState(defaultMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [savedPacks, setSavedPacks] = useState<readonly SavedPack[]>([]);
  const selection = useMemo(() => {
    if (!picked) return {};
    try {
      return { value: { title: picked.title, items: picked.images.map(item => {
        if (initialItem?.media.bytes === item.bytes) {
          return initialItem.media.svgMode === mode ? initialItem
            : { ...initialItem, ...prepareDesignMediaImport({ ...initialItem.media, svgMode: mode }) };
        }
        const prepared = prepareDesignMediaImport({ label: item.path, mime: item.mime, bytes: item.bytes, svgMode: mode,
          ...(item.metadata?.author ? { credit: item.metadata.author } : {}),
          ...(item.metadata?.licence ? { rights: item.metadata.licence } : {}) });
        return { ...prepared, ...(item.metadata ? { metadata: item.metadata } : {}), ...(item.originalFile ? { originalFile: item.originalFile } : {}) };
      }) } };
    } catch (reason) {
      return { error: errorMessage(reason, say('plugins.design.ui.theAssetsCouldNotBe', 'The assets could not be read.')) };
    }
  }, [picked, mode, initialItem]);
  const issueCount = selection.value?.items.reduce((count, item) => count + item.issues.length, 0) ?? 0;
  const hasSvg = picked?.images.some(item => item.mime === 'image/svg+xml') ?? false;

  async function read(files: readonly File[], folder: boolean) {
    pendingImport.current = undefined;
    pendingPack.current = undefined;
    setBusy(true);
    setPicked(undefined);
    setError(undefined);
    setNotice(undefined);
    setSavedPacks([]);
    try {
      const inputs = folder ? files.filter(file => designImageMimeFromFilename(file.name)) : files;
      if (inputs.length === 0) throw new Error(say('plugins.design.ui.theSelectedFolderHasNo', 'The selected folder has no supported images.'));
      const selected = await Promise.all(inputs.map(async file => ({ file, filename: file.webkitRelativePath || file.name,
        mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })));
      const result = await readDesignAssetImportSelectionV1(selected, signal);
      if (signal.aborted) return;
      const fileByBytes = new Map<Uint8Array, File>(selected.map(input => [input.bytes, input.file]));
      const title = folder ? files[0]?.webkitRelativePath?.split('/')[0] : files.length === 1 ? files[0]?.name.replace(/\.(?:tar\.gz|[^.]+)$/iu, '') : undefined;
      setPicked({ title: title || say('plugins.design.ui.importedAssets', 'Imported assets'), diagnostics: result.diagnostics,
        images: result.files.map(image => ({ ...image, ...(image.source === 'selected' ? { originalFile: fileByBytes.get(image.bytes) } : {}) })) });
    } catch (reason) {
      if (!signal.aborted) setError(errorMessage(reason, say('plugins.design.ui.theAssetsCouldNotBe', 'The assets could not be read.')));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function confirm() {
    if (!selection.value || busy) return;
    setBusy(true);
    setError(undefined);
    const saved = pendingImport.current;
    const attempt: NonNullable<typeof pendingImport.current> = saved?.selection === selection.value ? saved : { selection: selection.value };
    pendingImport.current = attempt;
    const placed = () => {
      if (signal.aborted || !fileInput.current || pendingImport.current !== attempt) return;
      pendingImport.current = undefined;
      setPicked(undefined);
      setError(undefined);
      onImportPlaced?.();
    };
    try {
      if (attempt.retry) await attempt.retry();
      else if (await onImport(attempt.selection, placed, retry => { attempt.retry = retry; }) !== false) placed();
    } catch (reason) {
      if (signal.aborted) return;
      const message = await failureText(reason, say('plugins.design.ui.theAssetsCouldNotBeImported', 'The assets could not be imported.'), presentFailure, signal);
      if (!signal.aborted && pendingImport.current === attempt) setError(message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const sharedAttribution = selection.value?.items[0]?.metadata;
  const packAttribution = selection.value?.items.every(item => JSON.stringify(item.metadata) === JSON.stringify(sharedAttribution))
    ? sharedAttribution : undefined;
  const canSavePack = selection.value?.items.every(({ media }) => RegistryAssetMediaTypeV1Schema.safeParse(media.mime).success);

  async function savePack(form: HTMLFormElement) {
    if (!selection.value || busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    const licence = String(data.get('licence') ?? '').trim();
    const formKey = JSON.stringify([name, licence, data.get('type')]);
    const previous = pendingPack.current;
    const attempt = previous?.selection === selection.value && previous.form === formKey
      ? previous : { selection: selection.value, form: formKey, packs: [] };
    pendingPack.current = attempt;
    const { packs } = attempt;
    try {
      const itemType = RegistryAssetItemTypeV1Schema.parse(data.get('type'));
      const groups = new Map<string, { metadata: DesignAssetImportMetadataV1 | undefined; items: DesignAssetPackSaveInputV1['items'][number][] }>();
      for (const { media, prepared, metadata } of selection.value.items) {
        const key = JSON.stringify(metadata) ?? '';
        let group = groups.get(key);
        if (!group) { group = { metadata, items: [] }; groups.set(key, group); }
        group.items.push({ label: media.label, mime: RegistryAssetMediaTypeV1Schema.parse(media.mime),
          bytes: prepared.asset?.bytes ?? new TextEncoder().encode(serializeDesignMarkup(prepared.layerTree, { syntax: 'xml' })),
        });
      }
      let index = 0;
      let groupIndex = 0;
      for (const { metadata, items } of groups.values()) {
        const importedLicence = metadata?.licence;
        const packName = groups.size === 1 ? name : `${name} — ${metadata?.author?.text ?? metadata?.licence?.label ?? ++index}`;
        if (groupIndex++ < packs.length) continue;
        const input = createDesignAssetPackArtifactInput({
          name: packName,
          itemType, items,
          ...(licence ? { licence: importedLicence?.label === licence ? importedLicence : { label: licence } }
            : importedLicence ? { licence: importedLicence } : {}),
          ...(metadata?.author ? { author: metadata.author } : {}),
        });
        const created = await executeAction('artifact.create', input, { signal });
        if (signal.aborted) return;
        if (isPluginActionApprovalRequestCreated(created)) throw new Error(say('plugins.design.ui.approveTheRequestToFinish', 'Approve the request to finish saving the Asset Pack.'));
        if (!isRecord(created) || typeof created.artifactId !== 'string') throw new Error(say('plugins.design.ui.theSavedAssetPackCould', 'The saved Asset Pack could not be confirmed.'));
        packs.push({ artifactId: created.artifactId, name: packName });
      }
      pendingPack.current = undefined;
      setNotice(say('plugins.design.ui.savedToYourLibrary', '{name} saved to Your library.', { name }));
      setPicked(undefined);
    } catch (reason) {
      if (!signal.aborted) setError(errorMessage(reason, say('plugins.design.ui.theAssetPackCouldNot', 'The Asset Pack could not be saved.')));
    } finally {
      if (!signal.aborted) {
        setSavedPacks([...packs]);
        setBusy(false);
      }
    }
  }

  async function openPack(artifactId: string) {
    if (!onOpenPack || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await onOpenPack(artifactId, signal);
    } catch (reason) {
      if (signal.aborted) return;
      const message = await failureText(reason, say('plugins.design.ui.theItemCouldNotBe', 'The item could not be opened.'), presentFailure, signal);
      if (!signal.aborted) setError(message);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  const pick = (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = event.currentTarget.files ? [...event.currentTarget.files] : [];
    event.currentTarget.value = '';
    if (files.length > 0) void read(files, event.currentTarget === folderInput.current);
  };
  return <>
    <input ref={fileInput} type="file" aria-label={say('plugins.design.ui.importAssets', 'Import assets')} accept={[...DESIGN_IMAGE_MIME_TYPES, '.zip', '.json', '.tgz', '.tar.gz'].join(',')} multiple hidden onChange={pick} />
    <input ref={folderInput} type="file" aria-label={say('plugins.design.ui.importSvgFolder', 'Import SVG folder')} {...{ webkitdirectory: '' }} multiple hidden onChange={pick} />
    <div>
      <button type="button" className="dce-btn ghost" disabled={busy} onClick={() => fileInput.current?.click()}>{say('plugins.design.ui.chooseFiles', 'Choose files')}</button>
      <button type="button" className="dce-btn ghost" disabled={busy} onClick={() => folderInput.current?.click()}>{say('plugins.design.ui.chooseSvgFolder', 'Choose SVG folder')}</button>
    </div>
    {hasSvg ? <fieldset disabled={busy}>
      <legend>{say('plugins.design.ui.svgFiles', 'SVG files')}</legend>
      <label><input type="radio" name={radioGroup} value="editable" checked={mode === 'editable'} onChange={() => setMode('editable')} />{say('plugins.design.ui.editableLayers', 'Editable layers')}</label>
      <label><input type="radio" name={radioGroup} value="keep-original" checked={mode === 'keep-original'} onChange={() => setMode('keep-original')} />{say('plugins.design.ui.keepOriginal', 'Keep original')}</label>
    </fieldset> : null}
    {selection.value ? <div aria-label={say('plugins.design.ui.importPreview', 'Import preview')}>
      {picked?.diagnostics.length ? <ul role="status" aria-label={say('plugins.design.ui.filesSkipped', 'Files skipped')}>{picked.diagnostics.map(({ path, code }, index) => <li key={index}>
        {path} {diagnosticMessages[code]}.
      </li>)}</ul> : null}
      {issueCount ? <p role="status">{sayCount(issueCount, ['plugins.design.ui.1UnsupportedFeatureWillBe', '1 unsupported feature will be dropped. Choose Keep original to retain the artwork as an image.'],
        ['plugins.design.ui.unsupportedFeaturesWillBeDropped', '{count} unsupported features will be dropped. Choose Keep original to retain the artwork as an image.'])}</p> : null}
      <ul>{selection.value.items.map(({ media, issues, prepared }, index) => <li key={index}>
        {media.label} <span>{prepared.asset ? media.mime === 'image/svg+xml' ? say('plugins.design.ui.originalSvg', 'Original SVG') : say('plugins.design.ui.image', 'Image') : say('plugins.design.ui.editableLayers', 'Editable layers')}</span>
        {issues.length ? <details><summary>{say('plugins.design.ui.dropped', '{count} dropped', { count: issues.length })}</summary>
          <ul>{issues.map((message, itemIndex) => <li key={itemIndex}>{message}</li>)}</ul>
        </details> : null}
      </li>)}</ul>
      <button type="button" className="dce-btn primary" disabled={busy} aria-busy={busy} onClick={() => void confirm()}>{say('plugins.design.ui.importIntoWork', 'Import into design')}</button>
      {canSavePack ? <DesignForm aria-label={say('plugins.design.ui.saveAssetPack', 'Save Asset Pack')} onSubmit={form => void savePack(form)}>
        <fieldset disabled={busy}>
          <legend>{say('plugins.design.ui.saveToYourLibrary', 'Save to Your library')}</legend>
          <label>{say('plugins.design.ui.packName', 'Pack name')} <input name="name" defaultValue={selection.value.title} required /></label>
          <label>{say('plugins.design.ui.licence', 'Licence')} <input name="licence" defaultValue={packAttribution?.licence?.label} /></label>
          <label>{say('plugins.design.ui.packType', 'Type')} <select name="type" defaultValue={hasSvg ? 'illustration' : 'photo'}>
            {RegistryAssetItemTypeV1Schema.options.map(type => <option value={type} key={type}>{type}</option>)}
          </select></label>
          <button type="submit" className="dce-btn ghost">{say('plugins.design.ui.saveAsAssetPack', 'Save as Asset Pack')}</button>
        </fieldset>
      </DesignForm> : <p>{say('plugins.design.ui.gifFilesCanBeImported', 'GIF files can be imported into a design. Choose PNG, JPEG, WebP or SVG files to save an Asset Pack.')}</p>}
    </div> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {onOpenPack ? savedPacks.map(pack => (
      <button key={pack.artifactId} type="button" className="dce-btn secondary" disabled={busy} onClick={() => void openPack(pack.artifactId)}>
        {say('plugins.design.ui.openPack', 'Open pack')}{savedPacks.length > 1 ? ` · ${pack.name}` : null}
      </button>
    )) : null}
    {error || selection.error ? <p role="alert">{error ?? selection.error}</p> : null}
  </>;
}
