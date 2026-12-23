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
  createDesignMediaLayers,
  DESIGN_IMAGE_MIME_TYPES,
  designImageMimeFromFilename,
  type DesignMediaSourceIntakeItem,
  type DesignSvgImportMode,
} from '../artifacts/designMediaImport.js';
import { serializeDesignMarkup } from '../artifacts/designCode.js';
import { DesignForm } from './DesignForm.js';
import { errorMessage, failureText, type PresentDesignFailure } from './designMessages.js';

export type DesignAssetImportSelection = Readonly<{
  title: string;
  items: readonly Readonly<{
    media: DesignMediaSourceIntakeItem;
    prepared: ReturnType<typeof createDesignMediaLayers>;
    issues: readonly string[];
    metadata?: DesignAssetImportMetadataV1;
    originalFile?: File;
  }>[];
}>;

type PickedFile = DesignAssetImportFileV1 & Readonly<{ originalFile?: File }>;

const diagnosticMessages: Record<DesignAssetImportDiagnosticV1['code'], string> = {
  invalid_iconify_icon: 'could not be read as an Iconify icon',
  invalid_iconify_json: 'could not be read as an Iconify collection',
  unsupported_selection: 'is not a supported image or asset package',
};

export type DesignAssetImportExecuteAction = (action: 'artifact.create', input: JsonValue,
  options: { signal: AbortSignal }) => Promise<unknown>;

type Props = Readonly<{
  signal: AbortSignal;
  defaultMode: DesignSvgImportMode;
  executeAction: DesignAssetImportExecuteAction;
  presentFailure?: PresentDesignFailure;
  onImport(selection: DesignAssetImportSelection): Promise<boolean | void>;
}>;

export function DesignAssetImportPicker({ signal, defaultMode, executeAction, presentFailure, onImport }: Props) {
  const fileInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  const radioGroup = useId();
  const [picked, setPicked] = useState<Readonly<{
    title: string;
    images: readonly PickedFile[];
    diagnostics: readonly DesignAssetImportDiagnosticV1[];
  }>>();
  const [mode, setMode] = useState(defaultMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const selection = useMemo(() => {
    if (!picked) return {};
    try {
      return { value: { title: picked.title, items: picked.images.map(item => {
        const issues: string[] = [];
        const media: DesignMediaSourceIntakeItem = { label: item.path, mime: item.mime, bytes: item.bytes, svgMode: mode,
          ...(item.metadata?.author ? { credit: item.metadata.author } : {}),
          ...(item.metadata?.licence ? { rights: item.metadata.licence } : {}) };
        const prepared = createDesignMediaLayers(media, (_offset, message) => issues.push(message));
        return { media, prepared, issues, metadata: item.metadata, originalFile: item.originalFile };
      }) } };
    } catch (reason) {
      return { error: errorMessage(reason, 'The assets could not be read.') };
    }
  }, [picked, mode]);
  const issueCount = selection.value?.items.reduce((count, item) => count + item.issues.length, 0) ?? 0;
  const hasSvg = picked?.images.some(item => item.mime === 'image/svg+xml') ?? false;

  async function read(files: readonly File[], folder: boolean) {
    setBusy(true);
    setPicked(undefined);
    setError(undefined);
    setNotice(undefined);
    try {
      const inputs = folder ? files.filter(file => designImageMimeFromFilename(file.name)) : files;
      if (inputs.length === 0) throw new Error('The selected folder has no supported images.');
      const selected = await Promise.all(inputs.map(async file => ({ file, filename: file.webkitRelativePath || file.name,
        mime: file.type, bytes: new Uint8Array(await file.arrayBuffer()) })));
      const result = await readDesignAssetImportSelectionV1(selected, signal);
      if (signal.aborted) return;
      const fileByBytes = new Map<Uint8Array, File>(selected.map(input => [input.bytes, input.file]));
      const title = folder ? files[0]?.webkitRelativePath?.split('/')[0] : files.length === 1 ? files[0]?.name.replace(/\.(?:tar\.gz|[^.]+)$/iu, '') : undefined;
      setPicked({ title: title || 'Imported assets', diagnostics: result.diagnostics,
        images: result.files.map(image => ({ ...image, ...(image.source === 'selected' ? { originalFile: fileByBytes.get(image.bytes) } : {}) })) });
    } catch (reason) {
      if (!signal.aborted) setError(errorMessage(reason, 'The assets could not be read.'));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  async function confirm() {
    if (!selection.value || busy) return;
    setBusy(true);
    setError(undefined);
    try {
      if (await onImport(selection.value) !== false && !signal.aborted) setPicked(undefined);
    } catch (reason) {
      if (signal.aborted) return;
      const message = await failureText(reason, 'The assets could not be imported.', presentFailure, signal);
      if (!signal.aborted) setError(message);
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
      for (const { metadata, items } of groups.values()) {
        const importedLicence = metadata?.licence;
        const input = createDesignAssetPackArtifactInput({
          name: groups.size === 1 ? name : `${name} — ${metadata?.author?.text ?? metadata?.licence?.label ?? ++index}`,
          itemType, items,
          ...(licence ? { licence: importedLicence?.label === licence ? importedLicence : { label: licence } }
            : importedLicence ? { licence: importedLicence } : {}),
          ...(metadata?.author ? { author: metadata.author } : {}),
        });
        const created = await executeAction('artifact.create', input, { signal });
        if (signal.aborted) return;
        if (isPluginActionApprovalRequestCreated(created)) throw new Error('Approve the request to finish saving the Asset Pack.');
        if (!isRecord(created) || typeof created.artifactId !== 'string') throw new Error('The saved Asset Pack could not be confirmed.');
      }
      setNotice(`${name} saved to Your library.`);
      setPicked(undefined);
    } catch (reason) {
      if (!signal.aborted) setError(errorMessage(reason, 'The Asset Pack could not be saved.'));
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
    <input ref={fileInput} type="file" aria-label="Import assets" accept={[...DESIGN_IMAGE_MIME_TYPES, '.zip', '.json', '.tgz', '.tar.gz'].join(',')} multiple hidden onChange={pick} />
    <input ref={folderInput} type="file" aria-label="Import SVG folder" {...{ webkitdirectory: '' }} multiple hidden onChange={pick} />
    <div>
      <button type="button" className="dce-btn ghost" disabled={busy} onClick={() => fileInput.current?.click()}>Choose files</button>
      <button type="button" className="dce-btn ghost" disabled={busy} onClick={() => folderInput.current?.click()}>Choose SVG folder</button>
    </div>
    {hasSvg ? <fieldset disabled={busy}>
      <legend>SVG files</legend>
      <label><input type="radio" name={radioGroup} value="editable" checked={mode === 'editable'} onChange={() => setMode('editable')} />Editable layers</label>
      <label><input type="radio" name={radioGroup} value="keep-original" checked={mode === 'keep-original'} onChange={() => setMode('keep-original')} />Keep original</label>
    </fieldset> : null}
    {selection.value ? <div aria-label="Import preview">
      {picked?.diagnostics.length ? <ul role="status" aria-label="Files skipped">{picked.diagnostics.map(({ path, code }, index) => <li key={index}>
        {path} {diagnosticMessages[code]}.
      </li>)}</ul> : null}
      {issueCount ? <p role="status">{issueCount} unsupported {issueCount === 1 ? 'feature' : 'features'} will be dropped. Choose Keep original to retain the artwork as an image.</p> : null}
      <ul>{selection.value.items.map(({ media, issues, prepared }, index) => <li key={index}>
        {media.label} <span>{prepared.asset ? media.mime === 'image/svg+xml' ? 'Original SVG' : 'Image' : 'Editable layers'}</span>
        {issues.length ? <details><summary>{issues.length} dropped</summary>
          <ul>{issues.map((message, itemIndex) => <li key={itemIndex}>{message}</li>)}</ul>
        </details> : null}
      </li>)}</ul>
      <button type="button" className="dce-btn primary" disabled={busy} aria-busy={busy} onClick={() => void confirm()}>Import into Work</button>
      {canSavePack ? <DesignForm aria-label="Save Asset Pack" onSubmit={form => void savePack(form)}>
        <fieldset disabled={busy}>
          <legend>Save to Your library</legend>
          <label>Pack name <input name="name" defaultValue={selection.value.title} required /></label>
          <label>Licence <input name="licence" defaultValue={packAttribution?.licence?.label} /></label>
          <label>Type <select name="type" defaultValue={hasSvg ? 'illustration' : 'photo'}>
            {RegistryAssetItemTypeV1Schema.options.map(type => <option value={type} key={type}>{type}</option>)}
          </select></label>
          <button type="submit" className="dce-btn ghost">Save as Asset Pack</button>
        </fieldset>
      </DesignForm> : <p>GIF files can be imported into a Work. Choose PNG, JPEG, WebP or SVG files to save an Asset Pack.</p>}
    </div> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {error || selection.error ? <p role="alert">{error ?? selection.error}</p> : null}
  </>;
}
