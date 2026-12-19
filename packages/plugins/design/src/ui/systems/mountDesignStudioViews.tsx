/**
 * The Studio page's design-system views (hosted): a saved system's Soul preview (`system/<id>`), importing a
 * DESIGN.md into a previewed system (`import`), and a Project's system flows (`project/<flow>`). Each composes for
 * the host's current appearance and unmounts when the page's signal aborts or the page leaves the view.
 */
import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';

import {
  computeSha256HexDigest,
  isRecord,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { HostedWebArtifactBinaryClient } from '@happier-dev/plugin-sdk/ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { prepareDesignImageWork } from '../../artifacts/designWorkCreation.js';
import { chooseDesignArtifactFolder, fileDesignArtifact, type DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { createDesignSystemArtifact, createHostedDesignWork } from '../designArtifactWrites.js';
import { importDesignFigmaFile } from '../designFigmaImport.js';
import { DESIGN_IMAGE_MIME_TYPES } from '../../artifacts/designMediaImport.js';
import type { DesignEvidenceV1 } from '../../sources/designEvidenceV1.js';
import { extractDesignEvidence } from '../../sources/extractDesignEvidence.js';
import {
  useDesignAppearance,
  type DesignAppearanceSource,
} from '../designAppearance.js';
import {
  readDesignSystemDocument,
  type DesignArtifactBinary,
} from '../designArtifactReads.js';
import { failureText, type PresentDesignFailure } from '../designMessages.js';
import { DesignStoreUpdate, type DesignStoreUpdatePresentation } from '../DesignStoreUpdate.js';
import type {
  DesignProjectSystemFlow,
  DesignStudioProject,
} from '../designStudioRoutes.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignCheckoutPicker, type DesignCheckoutChoice } from './DesignCheckoutPicker.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import { DesignSystemLibrary } from './DesignSystemLibrary.js';
import {
  blendDesignReferences,
  readDesignSourceEvidence,
  type DesignBlendOutcome,
  type ExecuteDesignAction,
} from './DesignSystemCreate.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import {
  designMarkdownSections,
  savedDesignSystemOutcome,
} from './designSystemsModel.js';
import { ProjectDesignSystemFlow } from './ProjectDesignSystemFlow.js';

type StudioViewBase = Readonly<{
  executeAction: ExecuteDesignAction;
  signal: AbortSignal;
  appearance: DesignAppearanceSource;
  folderHost?: DesignArtifactFolderHost;
  presentFailure?: PresentDesignFailure;
  onBack(): void;
}>;

function Shell({
  phone,
  children,
}: Readonly<{ phone: boolean; children: React.ReactNode }>) {
  return (
    <div className={`dce dss${phone ? ' ph' : ''}`}>
      <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_SYSTEMS_CSS} />
      {children}
    </div>
  );
}

function Waiting({
  phone,
  error,
  label,
  onBack,
}: Readonly<{
  phone: boolean;
  error?: string;
  label: string;
  onBack(): void;
}>) {
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          Back to Design
        </button>
        <p role={error ? 'alert' : 'status'}>{error ?? label}</p>
      </div>
    </Shell>
  );
}

type SavedSystemActions = Readonly<{
  signedInLink?: boolean;
  onShare?(): Promise<unknown>;
  onDuplicate?(source: { title: string; revision: ArtifactRevisionV1 }, signal: AbortSignal): Promise<void>;
  serverId: string;
  onStoreReplace(): void;
  onStoreCopy(artifactId: string): void;
}>;

function SavedSystem({
  executeAction,
  signal,
  presentFailure,
  appearance,
  binary,
  artifactId,
  systemTab,
  onBack,
  onShare,
  signedInLink,
  onDuplicate,
  serverId,
  onStoreReplace,
  onStoreCopy,
}: StudioViewBase &
  Readonly<{
    binary?: DesignArtifactBinary;
    artifactId: string;
    systemTab?: 'components';
  }> & SavedSystemActions) {
  const { phone, mode, theme } = useDesignAppearance(appearance);
  const [opened, setOpened] = useState<{
    title: string;
    outcome: DesignBlendOutcome;
    owned: boolean;
    readOnly: boolean;
    revision: ArtifactRevisionV1;
    document: Awaited<ReturnType<typeof readDesignSystemDocument>>;
  }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    void readDesignSystemDocument(
      executeAction,
      binary,
      artifactId,
      { includeAssets: true },
      { signal },
    )
      .then(document => {
        const { title, system, access, revision } = document;
        if (!signal.aborted)
          setOpened({ title, outcome: savedDesignSystemOutcome(system), owned: access === 'owner', readOnly: access === 'view', revision, document });
      })
      .catch(async (reason) => {
        const text = await failureText(reason, 'The design system could not be opened.', presentFailure, signal);
        if (!signal.aborted) setError(text);
      });
  }, [artifactId, binary, executeAction, presentFailure, signal]);
  if (!opened) return <Waiting phone={phone} label="Loading design system…" onBack={onBack} {...(error ? { error } : {})} />;
  const copy = opened.document.storeCopy;
  const preview = (storeUpdate?: DesignStoreUpdatePresentation) => (
      <DesignSoulPreview
        title={opened.title}
        outcome={opened.outcome}
        executeAction={executeAction}
        signal={signal}
        presentFailure={presentFailure}
        phone={phone}
        initialMode={mode}
        initialTab={systemTab}
        renderComponents={appearanceMode => <DesignSystemLibrary document={opened.document} mode={appearanceMode} />}
        saveLabel="Save design system"
        onBack={onBack}
        {...storeUpdate}
        {...(opened.owned && onShare ? { onShare } : {})}
        {...((signedInLink || opened.readOnly) && onDuplicate ? { onDuplicate: () => onDuplicate(opened, signal) } : {})}
      />
  );
  return (
    <Shell phone={phone}>
      {!signedInLink && !opened.readOnly && copy ? <DesignStoreUpdate
        kind="designSystem" copy={copy} artifactId={artifactId} serverId={serverId}
        readSaved={() => ({ body: opened.document.system, copy, revision: opened.revision })}
        executeAction={executeAction} signal={signal} theme={theme}
        onReplaced={onStoreReplace} onCopy={onStoreCopy}>
        {preview}
      </DesignStoreUpdate> : preview()}
    </Shell>
  );
}

/** Import DESIGN.md: read the chosen file, blend it into a proposed system, preview it, and save it on request. */
function ImportFailure({ failure }: Readonly<{ failure?: Readonly<{ text: string; retry?: () => void }> }>) {
  if (!failure) return null;
  return (
    <>
      <p role="alert">{failure.text}</p>
      {failure.retry ? <button type="button" className="dce-btn secondary" onClick={failure.retry}>Retry</button> : null}
    </>
  );
}

function ImportDesign({
  executeAction,
  signal,
  presentFailure,
  appearance,
  serverId,
  onBack,
  onSaved,
  folderHost,
}: StudioViewBase & Readonly<{ serverId: string; onSaved(artifactId: string, folderWarning?: string): void }>) {
  const { phone, mode } = useDesignAppearance(appearance);
  const file = useRef<HTMLInputElement>(null);
  const [choosingCheckout, setChoosingCheckout] = useState(false);
  const [checkout, setCheckout] = useState<DesignCheckoutChoice>();
  const [imported, setImported] = useState<{
    title: string;
    outcome: DesignBlendOutcome;
  }>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Readonly<{ text: string; retry?: () => void }>>();
  async function read(name: string, readEvidence: () => Promise<DesignEvidenceV1>, retry?: () => void) {
    setBusy(true);
    setFailure(undefined);
    try {
      const evidence = await readEvidence();
      if (signal.aborted) return;
      const outcome = await blendDesignReferences(executeAction, [{
        reference: { id: evidence.id, kind: 'repo', name, detail: 'DESIGN.md' },
        evidence,
      }], signal);
      if (signal.aborted) return;
      setImported({
        title: designMarkdownSections(outcome.result.designMarkdown)[0]?.title ?? name,
        outcome,
      });
    } catch (reason) {
      const text = await failureText(reason, 'The DESIGN.md could not be imported.', presentFailure, signal);
      if (!signal.aborted) setFailure({ text, ...(retry ? { retry } : {}) });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function readFile(selected: File) {
    return read(selected.name, async () => {
      const markdown = await selected.text();
      return extractDesignEvidence({
        source: 'repo',
        locator: selected.name,
        revision: computeSha256HexDigest(markdown),
        designMarkdown: markdown,
      });
    }, () => { void readFile(selected); });
  }
  if (imported) {
    return (
      <Shell phone={phone}>
        <DesignSoulPreview
          {...imported}
          executeAction={executeAction}
          signal={signal}
          presentFailure={presentFailure}
          phone={phone}
          initialMode={mode}
          saveLabel="Save design system"
          onBack={() => setImported(undefined)}
          onSave={async (outcome) => {
            const folderId = await chooseDesignArtifactFolder(folderHost, signal);
            if (folderId === undefined) return;
            const created = await createDesignSystemArtifact(executeAction, imported.title, outcome.result.system, signal);
            const warning = await fileDesignArtifact(folderHost, folderId, created.artifactId, signal);
            onSaved(created.artifactId, warning);
          }}
        />
      </Shell>
    );
  }
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          Back to Design
        </button>
        <h1>Import DESIGN.md</h1>
        <p>
          Bring a Project’s tokens, type and voice into a design system you can
          preview before saving.
        </p>
        <input
          ref={file}
          type="file"
          accept=".md,text/markdown"
          hidden
          onChange={(event) => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (selected) void readFile(selected);
          }}
        />
        <button
          type="button"
          className="dce-btn primary"
          disabled={busy}
          aria-busy={busy}
          onClick={() => file.current?.click()}
        >
          Choose DESIGN.md
        </button>
        <button type="button" className="dce-btn secondary" disabled={busy} aria-expanded={choosingCheckout}
          onClick={() => {
            setCheckout(undefined);
            setChoosingCheckout(!choosingCheckout);
          }}>
          Choose Project checkout
        </button>
        {choosingCheckout ? <>
          <DesignCheckoutPicker executeAction={executeAction} serverId={serverId} signal={signal} presentFailure={presentFailure}
            selected={checkout} disabled={busy} onSelect={setCheckout} />
          <button type="button" className="dce-btn primary" disabled={!checkout || busy} aria-busy={busy}
            onClick={() => {
              if (!checkout) return;
              void read(checkout.label, () => readDesignSourceEvidence(executeAction,
                { kind: 'repo', checkout: checkout.checkout, file: 'DESIGN.md' }, { signal }));
            }}>
            Read DESIGN.md
          </button>
        </> : null}
        {busy ? <p role="status">Reading DESIGN.md…</p> : null}
        <ImportFailure failure={failure} />
      </div>
    </Shell>
  );
}

function ImportFigma({
  executeAction,
  signal,
  presentFailure,
  appearance,
  projectKey,
  projectSourceId,
  onBack,
  onImported,
}: StudioViewBase &
  Readonly<{
    projectKey?: string;
    projectSourceId?: string;
    onImported(artifactId: string, diagnostics: readonly unknown[]): void;
  }>) {
  const { phone } = useDesignAppearance(appearance);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Readonly<{ text: string; retry?: () => void }>>();
  async function read(selected: File) {
    setBusy(true);
    setFailure(undefined);
    try {
      const imported = await importDesignFigmaFile(executeAction, selected,
        { ...(projectKey ? { projectKey } : {}), ...(projectSourceId ? { projectSourceId } : {}) }, { signal });
      if (signal.aborted) return;
      if (imported.kind === 'approval') {
        setFailure({ text: imported.message });
        return;
      }
      onImported(imported.artifactId, imported.diagnostics);
    } catch (reason) {
      const text = await failureText(reason, 'The Figma file could not be imported.', presentFailure, signal);
      if (!signal.aborted) setFailure({ text, retry: () => { void read(selected); } });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          Back to Design
        </button>
        <h1>Import from Figma</h1>
        <p>
          A Figma JSON export, as editable layers in a new Design work.
        </p>
        <input
          ref={file}
          type="file"
          aria-label="Import Figma"
          accept=".fig,.json"
          hidden
          onChange={(event) => {
            const selected = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            if (selected) void read(selected);
          }}
        />
        <button
          type="button"
          className="dce-btn primary"
          disabled={busy}
          aria-busy={busy}
          onClick={() => file.current?.click()}
        >
          {busy ? 'Importing…' : 'Choose Figma file'}
        </button>
        <ImportFailure failure={failure} />
      </div>
    </Shell>
  );
}

function ImportAssets({
  executeAction,
  signal,
  presentFailure,
  appearance,
  binary,
  projectKey,
  projectSourceId,
  onBack,
  onImported,
}: StudioViewBase &
  Readonly<{
    binary?: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload'>;
    projectKey?: string;
    projectSourceId?: string;
    onImported(artifactId: string): void;
  }>) {
  const { phone } = useDesignAppearance(appearance);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Readonly<{ text: string; retry?: () => void }>>();
  async function read(selectedFiles: readonly File[]) {
    setBusy(true);
    setFailure(undefined);
    try {
      if (!binary) throw new Error('Artifact transfer is unavailable on this surface.');
      const inputs = selectedFiles.map(item => {
        const mime = DESIGN_IMAGE_MIME_TYPES.find(type => type === item.type);
        if (!mime) {
          throw new Error('Choose PNG, JPEG, WebP, GIF, or SVG images.');
        }
        return { item, mime };
      });
      const title = selectedFiles.length === 1
        ? selectedFiles[0]!.name.replace(/\.[^.]+$/u, '') || 'Imported assets'
        : 'Imported assets';
      const images = await Promise.all(inputs.map(async ({ item, mime }) => ({
        mime, label: item.name, bytes: new Uint8Array(await item.arrayBuffer()),
      })));
      signal.throwIfAborted();
      const { work, media } = prepareDesignImageWork(title, images);
      const created = await createHostedDesignWork(binary, executeAction, { title, projectKey, projectSourceId, work, media }, signal);
      if (signal.aborted) return;
      if (isPluginActionApprovalRequestCreated(created)) {
        setFailure({ text: 'Approve the request to finish importing assets.' });
        return;
      }
      if (!isRecord(created) || typeof created.artifactId !== 'string') {
        throw new Error('Design work could not be created.');
      }
      onImported(created.artifactId);
    } catch (reason) {
      const text = await failureText(reason, 'The assets could not be imported.', presentFailure, signal);
      if (!signal.aborted) setFailure({ text, retry: () => { void read(selectedFiles); } });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          Back to Design
        </button>
        <h1>Import assets</h1>
        <p>
          Choose PNG, JPEG, WebP, GIF, or SVG assets to start a new Design work with them.
        </p>
        <input
          ref={file}
          type="file"
          aria-label="Import assets"
          accept={DESIGN_IMAGE_MIME_TYPES.join(',')}
          multiple
          hidden
          onChange={(event) => {
            const selected = event.currentTarget.files ? [...event.currentTarget.files] : [];
            event.currentTarget.value = '';
            if (selected.length > 0) void read(selected);
          }}
        />
        <button
          type="button"
          className="dce-btn primary"
          disabled={busy}
          aria-busy={busy}
          onClick={() => file.current?.click()}
        >
          {busy ? 'Importing…' : 'Choose images or SVGs'}
        </button>
        <ImportFailure failure={failure} />
      </div>
    </Shell>
  );
}

function ProjectFlow({
  appearance,
  ...props
}: Omit<StudioViewBase, 'onBack'> &
  Readonly<{
    serverId: string;
    project?: DesignStudioProject;
    flow: DesignProjectSystemFlow;
    initialRepoEvidence?: DesignEvidenceV1;
    onSaved(artifactId: string, folderWarning?: string): void;
    onLeave(): void;
  }>) {
  const { phone, mode } = useDesignAppearance(appearance);
  return <ProjectDesignSystemFlow {...props} phone={phone} mode={mode} />;
}

export type DesignStudioView =
  | Readonly<{
      kind: 'system';
      artifactId: string;
      systemTab?: 'components';
      binary?: DesignArtifactBinary;
      onBack(): void;
    }> & SavedSystemActions
  | Readonly<{
      kind: 'import';
      serverId: string;
      onBack(): void;
      onSaved(artifactId: string, folderWarning?: string): void;
    }>
  | Readonly<{
      kind: 'import-figma';
      projectKey?: string;
      projectSourceId?: string;
      onBack(): void;
      onImported(artifactId: string, diagnostics: readonly unknown[]): void;
    }>
  | Readonly<{
      kind: 'import-assets';
      binary?: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload'>;
      projectKey?: string;
      projectSourceId?: string;
      onBack(): void;
      onImported(artifactId: string): void;
    }>
  | Readonly<{
      kind: 'project';
      serverId: string;
      project?: DesignStudioProject;
      flow: DesignProjectSystemFlow;
      initialRepoEvidence?: DesignEvidenceV1;
      onSaved(artifactId: string, folderWarning?: string): void;
      onLeave(): void;
    }>;

export function mountDesignStudioView(
  input: Readonly<{
    element: HTMLElement;
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    appearance: DesignAppearanceSource;
    folderHost?: DesignArtifactFolderHost;
    presentFailure?: PresentDesignFailure;
    view: DesignStudioView;
  }>,
): () => void {
  const { element, view, ...base } = input;
  const lifetime = new AbortController();
  const signal = AbortSignal.any([base.signal, lifetime.signal]);
  const root = createRoot(element);
  const props = { ...base, signal };
  root.render(
    view.kind === 'system' ? (
      <SavedSystem {...props} {...view} />
    ) : view.kind === 'import' ? (
      <ImportDesign {...props} {...view} />
    ) : view.kind === 'import-figma' ? (
      <ImportFigma {...props} {...view} />
    ) : view.kind === 'import-assets' ? (
      <ImportAssets {...props} {...view} />
    ) : (
      <ProjectFlow {...props} {...view} />
    ),
  );
  let mounted = true;
  const unmount = () => {
    if (mounted) {
      mounted = false;
      base.signal.removeEventListener('abort', unmount);
      lifetime.abort();
      root.unmount();
    }
  };
  if (base.signal.aborted) unmount();
  else base.signal.addEventListener('abort', unmount, { once: true });
  return unmount;
}
