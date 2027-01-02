/**
 * The Studio page's design-system views (hosted): a saved system's Soul preview (`system/<id>`), importing a
 * DESIGN.md into a previewed system (`import`), and a Project's system flows (`project/<flow>`). Each composes for
 * the host's current appearance and unmounts when the page's signal aborts or the page leaves the view.
 */
import { useEffect, useMemo, useRef, useState, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';

import {
  computeSha256HexDigest,
  isPluginError,
  isRecord,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import type { HostedWebArtifactBinaryClient, PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import type { DesignRegistryHost } from './DesignRegistryBrowser.js';
import { usePublishCurrentUiContext } from '@happier-dev/plugin-ui';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import { prepareDesignImportedWork } from '../../artifacts/designWorkCreation.js';
import { DesignAssetImportPicker, type OpenDesignAssetPack } from '../DesignAssetImportPicker.js';
import { createDesignSystemArtifact, createHostedDesignWork } from '../designArtifactWrites.js';
import { importDesignFigmaFile } from '../designFigmaImport.js';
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
import { DesignSystemComments } from './DesignSystemComments.js';
import { failureText, type PresentDesignFailure } from '../designMessages.js';
import { DesignStoreUpdate, type DesignStoreUpdatePresentation } from '../DesignStoreUpdate.js';
import type {
  DesignProjectSystemFlow,
  DesignStudioProject,
  DesignStudioProposal, PublishedDesignSystemScope,
} from '../designStudioRoutes.js';
import { DesignCheckoutPicker, type DesignCheckoutChoice } from './DesignCheckoutPicker.js';
import { DesignSoulPreview, type DesignSystemOwnerChoice } from './DesignSoulPreview.js';
import { DesignSystemsSurface as Shell, SavedDesignSystemPreview } from './SavedDesignSystemPreview.js';
import {
  blendDesignReferences,
  readDesignSourceEvidence,
  type DesignBlendOutcome,
  type ExecuteDesignAction,
} from './DesignSystemCreate.js';
import {
  designMarkdownSections,
} from './designSystemsModel.js';
import { ProjectDesignSystemFlow, type ProjectDesignSystemFlowProps } from './ProjectDesignSystemFlow.js';
import { say } from '../designText.js';
import type { DesignArtifactFolderHost } from '../designArtifactFolder.js';

type StudioViewBase = Readonly<{
  executeAction: ExecuteDesignAction;
  folderHost?: DesignArtifactFolderHost;
  signal: AbortSignal;
  appearance: DesignAppearanceSource;
  presentFailure?: PresentDesignFailure;
  onBack(): void;
}>;

function Waiting({
  phone,
  failure,
  label,
  onBack,
}: Readonly<{
  phone: boolean;
  failure?: Readonly<{ text: string; retry?: () => void }>;
  label: string;
  onBack(): void;
}>) {
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          {say('plugins.design.ui.backToDesign', 'Back to Design')}
        </button>
        <p role={failure ? 'alert' : 'status'}>{failure?.text ?? label}</p>
        {failure?.retry && <button type="button" className="dce-btn secondary" onClick={failure.retry}>
          {say('plugins.design.ui.tryAgain2', 'Try again')}
        </button>}
      </div>
    </Shell>
  );
}

type SavedSystemActions = Readonly<{
  signedInLink?: boolean;
  commentPresentation: ComponentProps<typeof DesignSystemComments>['presentation'];
  commentFocus?: DesignStudioProposal;
  watchDiscussion?: ComponentProps<typeof DesignSystemComments>['watchDiscussion'];
  watchDiscussions?: ComponentProps<typeof DesignSystemComments>['watchDiscussions'];
  onShare?(): Promise<unknown>;
  onDuplicate?(source: { title: string; revision: ArtifactRevisionV1 }, signal: AbortSignal): Promise<void>;
  serverId: string;
  /** Where the page says which system it shows; its tab takes that name. */
  currentUiContextHost?: Pick<PluginUiHostApi, 'publishCurrentUiContext'>;
  onStoreReplace(): void;
  onStoreCopy(artifactId: string): Promise<void>;
}>;

function SavedSystem({
  executeAction,
  signal,
  presentFailure,
  appearance,
  binary,
  artifactId,
  scope,
  systemTab,
  onBack,
  onShare,
  signedInLink,
  commentPresentation,
  commentFocus,
  watchDiscussion,
  watchDiscussions,
  onDuplicate,
  serverId,
  currentUiContextHost,
  onStoreReplace,
  onStoreCopy,
}: StudioViewBase &
  Readonly<{
    binary?: DesignArtifactBinary;
    artifactId: string;
    scope?: PublishedDesignSystemScope;
    systemTab?: 'components';
  }> & SavedSystemActions) {
  const { phone, mode, theme } = useDesignAppearance(appearance);
  const [opened, setOpened] = useState<{
    title: string;
    owned: boolean;
    readOnly: boolean;
    revision: ArtifactRevisionV1;
    document: Awaited<ReturnType<typeof readDesignSystemDocument>>;
  }>();
  const [commentOpen, setCommentOpen] = useState(Boolean(commentFocus));
  const [focus, setFocus] = useState(commentFocus);
  const [failure, setFailure] = useState<ComponentProps<typeof Waiting>['failure']>();
  useEffect(() => {
    const lifetime = new AbortController();
    const readSignal = AbortSignal.any([signal, lifetime.signal]);
    async function read() {
      if (readSignal.aborted) return;
      setFailure(undefined);
      try {
        const document = await readDesignSystemDocument(
          executeAction, binary, artifactId, { includeAssets: true, ...scope }, { signal: readSignal },
        );
        const { title, access, revision } = document;
        if (!readSignal.aborted)
          setOpened({ title, owned: access === 'owner', readOnly: access === 'view', revision, document });
      } catch (reason) {
        if (readSignal.aborted) return;
        const text = await failureText(reason, say('plugins.design.ui.theDesignSystemCouldNot', 'The design system could not be opened.'), presentFailure, readSignal);
        const code = isPluginError(reason) ? reason.code : undefined;
        const permanent = code === 'not_found' || code === 'artifact_not_found' || code === 'artifact_access_forbidden';
        if (!readSignal.aborted) setFailure(permanent ? { text } : { text, retry: () => { void read(); } });
      }
    }
    void read();
    return () => lifetime.abort();
  }, [artifactId, binary, executeAction, presentFailure, scope, signal]);
  const title = opened?.title.trim();
  usePublishCurrentUiContext(currentUiContextHost, useMemo(() => title
    ? { entity: { kind: 'design-system', label: title, reference: { serverId, artifactId } } } : null, [artifactId, serverId, title]));
  if (!opened) return <Waiting phone={phone} label={say('plugins.design.ui.loadingDesignSystem', 'Loading design system…')} onBack={onBack} failure={failure} />;
  const copy = opened.document.storeCopy;
  const preview = (storeUpdate?: DesignStoreUpdatePresentation) => (
      <SavedDesignSystemPreview
        title={opened.title}
        document={opened.document}
        executeAction={executeAction}
        signal={signal}
        presentFailure={presentFailure}
        phone={phone}
        initialMode={mode}
        initialTab={systemTab}
        onBack={onBack}
        {...storeUpdate}
        {...(!scope ? { onComment: () => setCommentOpen(true) } : {})}
        {...(opened.owned && onShare ? { onShare } : {})}
        {...((signedInLink || opened.readOnly) && onDuplicate ? { onDuplicate: () => onDuplicate(opened, signal) } : {})}
      />
  );
  return (
    <Shell phone={phone}>
      {!signedInLink && !opened.readOnly && copy ? <DesignStoreUpdate
        kind="designSystem" copy={copy} artifactId={artifactId} serverId={serverId}
        readSaved={async readSignal => {
          const saved = await readDesignSystemDocument(
            executeAction, binary, artifactId, { includeAssets: true, ...scope }, { signal: readSignal },
          );
          if (saved.storeCopy && saved.access !== 'view') {
            return { body: saved.system, media: saved.media, copy: saved.storeCopy, revision: saved.revision };
          }
        }}
        executeAction={executeAction} signal={signal} theme={theme}
        onReplaced={onStoreReplace} onCopy={onStoreCopy}>
        {preview}
      </DesignStoreUpdate> : preview()}
      {commentOpen ? <DesignSystemComments
        presentation={commentPresentation}
        focus={focus}
        watchDiscussion={watchDiscussion}
        watchDiscussions={watchDiscussions}
        where={title || say('plugins.design.ui.designSystem', 'Design system')}
        target={{ v: 1, ref: { artifactId, serverId }, baseRevision: opened.revision }}
        itemEncryptionMode={opened.document.storageMode}
        executeAction={executeAction}
        signal={signal}
        presentFailure={presentFailure}
        onClose={() => { setCommentOpen(false); setFocus(undefined); }}
      /> : null}
    </Shell>
  );
}

/** Import DESIGN.md: read the chosen file, blend it into a proposed system, preview it, and save it on request. */
type ImportNotice = Readonly<{ text: string; retry?: () => void; waiting?: true }>;
function ImportFailure({ failure }: Readonly<{ failure?: ImportNotice }>) {
  if (!failure) return null;
  return (
    <>
      <p role={failure.waiting ? 'status' : 'alert'}>{failure.text}</p>
      {failure.retry ? <button type="button" className="dce-btn secondary" onClick={failure.retry}>{say('plugins.design.ui.retry', 'Retry')}</button> : null}
    </>
  );
}

function ImportDesign({
  executeAction,
  signal,
  presentFailure,
  appearance,
  ownership,
  folderHost,
  serverId,
  onBack,
  onSaved,
}: StudioViewBase & Readonly<{ serverId: string; ownership?: DesignSystemOwnerChoice; onSaved(artifactId: string, folderId?: string): void | Promise<void> }>) {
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
      const text = await failureText(reason, say('plugins.design.ui.theDesignMdCouldNot', 'The DESIGN.md could not be imported.'), presentFailure, signal);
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
          saveLabel={say('plugins.design.ui.saveDesignSystem', 'Save design system')}
          onBack={() => setImported(undefined)}
          ownership={ownership}
          folderHost={folderHost}
          onSave={async (outcome, owner, folderId) => {
            const created = await createDesignSystemArtifact(executeAction, imported.title, outcome.result.system, signal, owner);
            await onSaved(created.artifactId, folderId);
          }}
        />
      </Shell>
    );
  }
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          {say('plugins.design.ui.backToDesign', 'Back to Design')}
        </button>
        <h1>{say('plugins.design.ui.importDesignMd', 'Import DESIGN.md')}</h1>
        <p>
          {say('plugins.design.ui.bringAProjectsTokensType', 'Bring a Project’s tokens, type and voice into a design system you can preview before saving.')}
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
          {say('plugins.design.ui.chooseDesignMd', 'Choose DESIGN.md')}
        </button>
        <button type="button" className="dce-btn secondary" disabled={busy} aria-expanded={choosingCheckout}
          onClick={() => {
            setCheckout(undefined);
            setChoosingCheckout(!choosingCheckout);
          }}>
          {say('plugins.design.ui.chooseProjectCheckout', 'Choose Project checkout')}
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
            {say('plugins.design.ui.readDesignMd', 'Read DESIGN.md')}
          </button>
        </> : null}
        {busy ? <p role="status">{say('plugins.design.ui.readingDesignMd', 'Reading DESIGN.md…')}</p> : null}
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
  const [failure, setFailure] = useState<ImportNotice>();
  async function read(selected: File) {
    setBusy(true);
    setFailure(undefined);
    try {
      const imported = await importDesignFigmaFile(executeAction, selected,
        { ...(projectKey ? { projectKey } : {}), ...(projectSourceId ? { projectSourceId } : {}) }, { signal });
      if (signal.aborted) return;
      if (imported.kind === 'approval') {
        setFailure({ text: imported.message, waiting: true });
        return;
      }
      onImported(imported.artifactId, imported.diagnostics);
    } catch (reason) {
      const text = await failureText(reason, say('plugins.design.ui.theFigmaFileCouldNot', 'The Figma file could not be imported.'), presentFailure, signal);
      if (!signal.aborted) setFailure({ text, retry: () => { void read(selected); } });
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          {say('plugins.design.ui.backToDesign', 'Back to Design')}
        </button>
        <h1>{say('plugins.design.ui.importFromFigma', 'Import from Figma')}</h1>
        <p>
          {say('plugins.design.ui.aFigmaJsonExportAs', 'A Figma JSON export, as editable layers in a new Design work.')}
        </p>
        <input
          ref={file}
          type="file"
          aria-label={say('plugins.design.ui.importFigma', 'Import Figma')}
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
          {busy ? say('plugins.design.ui.importing', 'Importing…') : say('plugins.design.ui.chooseFigmaFile', 'Choose Figma file')}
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
  onOpenPack,
  onImported,
}: StudioViewBase &
  Readonly<{
    binary?: Pick<HostedWebArtifactBinaryClient, 'withStagedUpload'>;
    projectKey?: string;
    projectSourceId?: string;
    onOpenPack: OpenDesignAssetPack;
    onImported(artifactId: string): void;
  }>) {
  const { phone } = useDesignAppearance(appearance);
  return (
    <Shell phone={phone}>
      <div className="dss-col">
        <button type="button" className="dce-btn ghost" onClick={onBack}>
          {say('plugins.design.ui.backToDesign', 'Back to Design')}
        </button>
        <h1>{say('plugins.design.ui.importAssets', 'Import assets')}</h1>
        <DesignAssetImportPicker signal={signal} defaultMode="keep-original" executeAction={executeAction} presentFailure={presentFailure} onOpenPack={onOpenPack} onImport={async ({ title, items }) => {
          if (!binary) throw new Error(say('plugins.design.ui.artifactTransferIsUnavailableOn', 'Artifact transfer is unavailable on this surface.'));
          const { work, media } = prepareDesignImportedWork(title, items.map(item => item.prepared));
          const created = await createHostedDesignWork(binary, executeAction, { title, projectKey, projectSourceId, work, media }, signal);
          if (signal.aborted) return;
          if (isPluginActionApprovalRequestCreated(created)) throw new Error(say('plugins.design.ui.approveTheRequestToFinishImportingAssets', 'Approve the request to finish importing assets.'));
          if (!isRecord(created) || typeof created.artifactId !== 'string') throw new Error(say('plugins.design.ui.designWorkCouldNotBeCreated', 'Design work could not be created.'));
          onImported(created.artifactId);
        }} />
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
    registryHost?: DesignRegistryHost;
    initialRepoEvidence?: DesignEvidenceV1;
    ownership?: DesignSystemOwnerChoice;
    onSaved(artifactId: string, folderId?: string): void | Promise<void>;
    onLeave(): void;
  }> & Pick<ProjectDesignSystemFlowProps, 'onAttached'>) {
  const { phone, mode } = useDesignAppearance(appearance);
  return <ProjectDesignSystemFlow {...props} phone={phone} mode={mode} />;
}

export type DesignStudioView =
  | Readonly<{
      kind: 'system';
      artifactId: string;
      scope?: PublishedDesignSystemScope;
      systemTab?: 'components';
      binary?: DesignArtifactBinary;
      onBack(): void;
    }> & SavedSystemActions
  | Readonly<{
      kind: 'import';
      serverId: string;
      ownership?: DesignSystemOwnerChoice;
      onBack(): void;
      onSaved(artifactId: string, folderId?: string): void | Promise<void>;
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
      onOpenPack: OpenDesignAssetPack;
      onImported(artifactId: string): void;
    }>
  | Readonly<{
      kind: 'project';
      serverId: string;
      project?: DesignStudioProject;
      flow: DesignProjectSystemFlow;
      initialRepoEvidence?: DesignEvidenceV1;
      ownership?: DesignSystemOwnerChoice;
      onSaved(artifactId: string, folderId?: string): void | Promise<void>;
      onLeave(): void;
    }> & Pick<ProjectDesignSystemFlowProps, 'onAttached'>;

export function mountDesignStudioView(
  input: Readonly<{
    element: HTMLElement;
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    appearance: DesignAppearanceSource;
    presentFailure?: PresentDesignFailure;
    registryHost?: DesignRegistryHost;
    folderHost?: DesignArtifactFolderHost;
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
