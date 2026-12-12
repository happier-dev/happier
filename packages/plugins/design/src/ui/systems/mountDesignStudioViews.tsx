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
  type JsonValue,
} from '@happier-dev/plugin-sdk';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { ArtifactRevisionV1Schema, DESIGN_SYSTEM_ARTIFACT_KIND_V1, type ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';

import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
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
import { errorMessage } from '../designMessages.js';
import { DesignStoreUpdate } from '../DesignStoreUpdate.js';
import type {
  DesignProjectSystemFlow,
  DesignStudioProject,
} from '../designStudioRoutes.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignSoulPreview } from './DesignSoulPreview.js';
import {
  readBlendResult,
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
  appearance,
  binary,
  artifactId,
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
  }> & SavedSystemActions) {
  const { phone, mode } = useDesignAppearance(appearance);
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
      {},
      { signal },
    )
      .then(document => {
        const { title, system, access, revision } = document;
        if (!signal.aborted)
          setOpened({ title, outcome: savedDesignSystemOutcome(system), owned: access === 'owner', readOnly: access === 'view', revision, document });
      })
      .catch((reason) => {
        if (!signal.aborted)
          setError(
            errorMessage(reason, 'The design system could not be opened.'),
          );
      });
  }, [artifactId, binary, executeAction, signal]);
  return opened ? (
    <Shell phone={phone}>
      {!signedInLink && !opened.readOnly && opened.document.storeCopy ? <DesignStoreUpdate
        kind="designSystem" copy={opened.document.storeCopy} artifactId={artifactId} serverId={serverId}
        readSaved={() => ({ body: opened.document.system, copy: opened.document.storeCopy!, revision: opened.revision })}
        executeAction={executeAction} signal={signal}
        onReplaced={onStoreReplace} onCopy={onStoreCopy}
      /> : null}
      <DesignSoulPreview
        title={opened.title}
        outcome={opened.outcome}
        executeAction={executeAction}
        signal={signal}
        phone={phone}
        initialMode={mode}
        saveLabel="Save design system"
        onBack={onBack}
        {...(opened.owned && onShare ? { onShare } : {})}
        {...((signedInLink || opened.readOnly) && onDuplicate ? { onDuplicate: () => onDuplicate(opened, signal) } : {})}
      />
    </Shell>
  ) : (
    <Waiting
      phone={phone}
      label="Loading design system…"
      onBack={onBack}
      {...(error ? { error } : {})}
    />
  );
}

/** Import DESIGN.md: read the chosen file, blend it into a proposed system, preview it, and save it on request. */
function ImportDesign({
  executeAction,
  signal,
  appearance,
  onBack,
  onSaved,
}: StudioViewBase & Readonly<{ onSaved(artifactId: string): void }>) {
  const { phone, mode } = useDesignAppearance(appearance);
  const file = useRef<HTMLInputElement>(null);
  const [imported, setImported] = useState<{
    title: string;
    outcome: DesignBlendOutcome;
  }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function read(selected: File) {
    setBusy(true);
    setError(undefined);
    try {
      const markdown = await selected.text();
      const evidence = extractDesignEvidence({
        source: 'repo',
        locator: selected.name,
        revision: computeSha256HexDigest(markdown),
        designMarkdown: markdown,
      });
      const result = readBlendResult(
        await executeAction(
          DESIGN_ACTION_IDS.blend,
          { evidence: [evidence] as unknown as JsonValue },
          { signal },
        ),
      );
      if (signal.aborted) return;
      setImported({
        title:
          designMarkdownSections(result.designMarkdown)[0]?.title ??
          selected.name,
        outcome: savedDesignSystemOutcome(result.system, selected.name),
      });
    } catch (reason) {
      if (!signal.aborted)
        setError(errorMessage(reason, 'The DESIGN.md could not be imported.'));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  if (imported) {
    return (
      <Shell phone={phone}>
        <DesignSoulPreview
          {...imported}
          executeAction={executeAction}
          signal={signal}
          phone={phone}
          initialMode={mode}
          saveLabel="Save design system"
          onBack={() => setImported(undefined)}
          onSave={async (outcome) => {
            const created = await executeAction(
              'artifact.create',
              {
                header: {
                  kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1,
                  title: imported.title,
                },
                body: JSON.stringify(outcome.result.system),
              },
              { signal },
            );
            if (isPluginActionApprovalRequestCreated(created))
              throw new Error(
                'Approve the request to finish saving the design system.',
              );
            if (!isRecord(created) || typeof created.artifactId !== 'string')
              throw new Error('The design system could not be saved.');
            onSaved(created.artifactId);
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
          {busy ? 'Reading…' : 'Choose DESIGN.md'}
        </button>
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </Shell>
  );
}

function ImportFigma({
  executeAction,
  signal,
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
  const [error, setError] = useState<string>();
  async function read(selected: File) {
    setBusy(true);
    setError(undefined);
    try {
      const source: JsonValue = selected.name.toLowerCase().endsWith('.fig')
        ? { kind: 'fig-file', base64: encodeBase64(new Uint8Array(await selected.arrayBuffer())) }
        : { kind: 'figma-rest-json', text: await selected.text() };
      if (signal.aborted) return;
      const result = await executeAction(
        DESIGN_ACTION_IDS.importFigma,
        {
          source,
          ...(projectKey ? { projectKey } : {}),
          ...(projectSourceId ? { projectSourceId } : {}),
        },
        { signal },
      );
      if (signal.aborted) return;
      if (isPluginActionApprovalRequestCreated(result)) {
        throw new Error('Approve the request to finish importing from Figma.');
      }
      if (!isRecord(result) || typeof result.artifactId !== 'string' || !Array.isArray(result.diagnostics)) {
        throw new Error('The imported Design work could not be opened.');
      }
      onImported(result.artifactId, result.diagnostics);
    } catch (reason) {
      if (!signal.aborted) {
        setError(errorMessage(reason, 'The Figma file could not be imported.'));
      }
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
          Choose a Figma export (.fig or Figma REST JSON) to import frames into a new Design work.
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
        {error ? <p role="alert">{error}</p> : null}
      </div>
    </Shell>
  );
}

function ImportAssets({
  executeAction,
  signal,
  appearance,
  serverId,
  projectKey,
  projectSourceId,
  onBack,
  onImported,
}: StudioViewBase &
  Readonly<{
    serverId: string;
    projectKey?: string;
    projectSourceId?: string;
    onImported(artifactId: string): void;
  }>) {
  const { phone } = useDesignAppearance(appearance);
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function read(selectedFiles: readonly File[]) {
    setBusy(true);
    setError(undefined);
    try {
      for (const item of selectedFiles) {
        if (!DESIGN_IMAGE_MIME_TYPES.some((type) => type === item.type)) {
          throw new Error('Choose PNG, JPEG, WebP, GIF, or SVG images.');
        }
      }
      const title = selectedFiles.length === 1
        ? selectedFiles[0]!.name.replace(/\.[^.]+$/u, '') || 'Imported assets'
        : 'Imported assets';
      const created = await executeAction(
        DESIGN_ACTION_IDS.create,
        {
          title,
          ...(projectKey ? { projectKey } : {}),
          ...(projectSourceId ? { projectSourceId } : {}),
        },
        { signal },
      );
      if (signal.aborted) return;
      if (isPluginActionApprovalRequestCreated(created)) {
        throw new Error('Approve the request to finish creating your design.');
      }
      if (!isRecord(created) || typeof created.artifactId !== 'string') {
        throw new Error('Design work could not be created.');
      }
      const parsedRevision = ArtifactRevisionV1Schema.safeParse(created.revision);
      let expectedRevision = parsedRevision.success ? parsedRevision.data : { headerVersion: 1, bodyVersion: 1 };
      for (const item of selectedFiles) {
        const bytes = new Uint8Array(await item.arrayBuffer());
        if (signal.aborted) return;
        const added = await executeAction(
          DESIGN_ACTION_IDS.assetsAdd,
          {
            ref: { serverId, artifactId: created.artifactId },
            expectedRevision,
            mime: item.type,
            data: encodeBase64(bytes),
            ...(item.type === 'image/svg+xml' ? { svgMode: 'keep-original' } : {}),
          },
          { signal },
        );
        if (signal.aborted) return;
        if (isPluginActionApprovalRequestCreated(added)) {
          throw new Error('Approve the request to finish importing assets.');
        }
        const nextRevision = isRecord(added) ? ArtifactRevisionV1Schema.safeParse(added.revision) : { success: false as const };
        if (nextRevision.success) expectedRevision = nextRevision.data;
      }
      onImported(created.artifactId);
    } catch (reason) {
      if (!signal.aborted) {
        setError(errorMessage(reason, 'The assets could not be imported.'));
      }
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
        {error ? <p role="alert">{error}</p> : null}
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
    onSaved(artifactId: string): void;
    onLeave(): void;
  }>) {
  const { phone, mode } = useDesignAppearance(appearance);
  return <ProjectDesignSystemFlow {...props} phone={phone} mode={mode} />;
}

export type DesignStudioView =
  | Readonly<{
      kind: 'system';
      artifactId: string;
      binary?: DesignArtifactBinary;
      onBack(): void;
    }> & SavedSystemActions
  | Readonly<{
      kind: 'import';
      onBack(): void;
      onSaved(artifactId: string): void;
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
      serverId: string;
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
      onSaved(artifactId: string): void;
      onLeave(): void;
    }>;

export function mountDesignStudioView(
  input: Readonly<{
    element: HTMLElement;
    executeAction: ExecuteDesignAction;
    signal: AbortSignal;
    appearance: DesignAppearanceSource;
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
