/**
 * Extract from sources or a registry listing, preview the result, then save it.
 * The native Project tab supplies the Project facts for attaching the saved System.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  isPluginActionApprovalRequestCreated,
  PROJECT_SOURCE_READ_ACTION_ID_V1,
  SESSION_INPUT_HANDOFF_ACTION_ID_V1,
  type ProjectSourceV1,
} from '@happier-dev/plugin-sdk/actions';

import { DesignPreferencesSchema } from '../../actions/designWorkBreakpoints.js';
import { isRecord } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { DesignArtifactFolderHost } from '../designArtifactFolder.js';
import { designHandoffDefaults } from '../designWorkIntents.js';
import { DESIGN_ACTION_IDS } from '../../actions/designActionIds.js';
import type { DesignEvidenceV1 } from '../../sources/designEvidenceV1.js';
import type { RegistryDesignImport } from '../../sources/readRegistryDesignEvidence.js';
import { adoptPublishedDesignSystem, createDesignSystemArtifact, type DesignTeamOwner } from '../designArtifactWrites.js';
import { readDesignHandoff, errorMessage, type PresentDesignFailure } from '../designMessages.js';
import { designStudioProjectCheckoutAddress, type DesignProjectSystemFlow, type DesignStudioProject } from '../designStudioRoutes.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DESIGN_EDITOR_CSS } from '../editor/designEditorCss.js';
import { DesignRegistryBrowser, type DesignRegistryHost } from './DesignRegistryBrowser.js';
import { DesignSoulPreview, type DesignSystemOwnerChoice } from './DesignSoulPreview.js';
import {
  DesignSystemCreate,
  blendDesignReferences,
  repoReference,
  type DesignBlendOutcome,
  type ExecuteDesignAction,
} from './DesignSystemCreate.js';
import { DESIGN_SYSTEMS_CSS } from './designSystemsCss.js';
import { savedDesignSystemOutcome, type DesignReference } from './designSystemsModel.js';
import { say } from '../designText.js';

type PublishedDesignSource = Extract<RegistryDesignImport, { kind: 'published' }>['source'];

type FlowView =
  | Readonly<{ kind: 'create'; references?: readonly DesignReference[] }>
  | Readonly<{ kind: 'registry'; addUrl?: boolean }>
  | Readonly<{ kind: 'blending'; error?: string }>
  | Readonly<{ kind: 'preview'; outcome: DesignBlendOutcome; publication?: PublishedDesignSource }>;

export type ProjectDesignSystemFlowProps = Readonly<{
  executeAction: ExecuteDesignAction;
  presentFailure?: PresentDesignFailure;
  registryHost?: DesignRegistryHost;
  folderHost?: DesignArtifactFolderHost;
  ownership?: DesignSystemOwnerChoice;
  signal: AbortSignal;
  serverId: string;
  project?: DesignStudioProject;
  flow: DesignProjectSystemFlow;
  /** Validated repo evidence already extracted by Refresh from repo, avoiding a second checkout extraction. */
  initialRepoEvidence?: DesignEvidenceV1;
  phone: boolean;
  mode: 'light' | 'dark';
  /** The saved system's Artifact, once it is saved (and attached to the Project when it has a Project Source). */
  onSaved(artifactId: string, folderId?: string): void | Promise<void>;
  /** Returns the admitted Project attachment to the open library save form. */
  onAttached?(attachment: Readonly<{ artifactId: string; title: string; source: ProjectSourceV1 }>): void;
  /** The person closed the flow without saving. */
  onLeave(): void;
}>;

export function ProjectDesignSystemFlow(props: ProjectDesignSystemFlowProps) {
  const { executeAction, signal, serverId, project, phone, initialRepoEvidence } = props;
  const options = useMemo(() => ({ signal }), [signal]);
  const checkout = useMemo(
    () => project ? designStudioProjectCheckoutAddress(project) : undefined,
    [project],
  );
  const repoRef = useMemo(
    () => project ? repoReference(project.name, checkout) : undefined,
    [checkout, project?.name],
  );
  const start: FlowView =
    props.flow === 'registry'
      ? { kind: 'registry' }
      : props.flow === 'registry-add'
        ? { kind: 'registry', addUrl: true }
        : props.flow === 'create-repo' && repoRef
          ? {
              kind: 'create',
              references: [repoRef],
            }
          : { kind: 'create' };
  const carriedRepoEvidence = repoRef && props.flow === 'create-repo' ? initialRepoEvidence : undefined;
  const [view, setView] = useState<FlowView>(
    carriedRepoEvidence ? { kind: 'blending' } : start,
  );
  const sourceId = project?.sourceId;
  const projectName = project?.name;
  const title = projectName ? say('plugins.design.ui.designSystem2', '{projectName} design system', { projectName }) : say('plugins.design.ui.newDesignSystem', 'New design system');
  /** The copy an earlier press already made of this result for the same owner: saving again attaches that one. */
  const savedCopy = useRef<Readonly<{ outcome: DesignBlendOutcome; teamId: string | undefined; created: Awaited<ReturnType<typeof createDesignSystemArtifact>> }> | null>(null);
  /** The page says that it will belong to the Team; only then is Save the person's yes to that. */
  const [saysTeam, setSaysTeam] = useState(project?.team === true);
  const save = async (outcome: DesignBlendOutcome, owner?: DesignTeamOwner, folderId?: string) => {
    const onSaved = (artifactId: string) => folderId === undefined
      ? props.onSaved(artifactId)
      : props.onSaved(artifactId, folderId);
    const publication = view.kind === 'preview' ? view.publication : undefined;
    const create = (destination?: DesignTeamOwner) => publication
      ? adoptPublishedDesignSystem(executeAction, publication, signal, destination)
      : createDesignSystemArtifact(executeAction, title, outcome.result.system, signal, destination);
    const waitingToSave = () => ({
      waiting: say('plugins.design.ui.approveTheRequestToFinishSaving', 'Approve the request to finish saving the design system.'),
    });
    if (!project) {
      const created = await create(owner);
      if (isPluginActionApprovalRequestCreated(created)) return waitingToSave();
      await onSaved(created.artifactId);
      return;
    }
    let targetSource: ProjectSourceV1 | undefined;
    if (sourceId) {
      const read = await executeAction(PROJECT_SOURCE_READ_ACTION_ID_V1, { serverId, sourceId }, options);
      if (isPluginActionApprovalRequestCreated(read)) {
        throw new Error(say('plugins.design.ui.approveReadingTheProjectBefore', 'Approve reading the Project before saving the design system.'));
      }
      const result = read as { ok?: boolean; source?: ProjectSourceV1 } | null;
      if (!result?.ok || !result.source) {
        throw new Error(say('plugins.design.ui.couldNotReadToAttach', 'Could not read {projectName} to attach the design system. Try saving again.', { projectName: projectName ?? '' }));
      }
      targetSource = result.source;
      // The Project went to a Team while this page was open: say it first, the next press saves.
      if (targetSource.owner?.kind === 'team' && !saysTeam) {
        setSaysTeam(true);
        return;
      }
    }
    // A Team's Project keeps its design system when the person who made it leaves.
    const team = targetSource?.owner?.kind === 'team' ? targetSource.owner : undefined;
    const created = savedCopy.current?.outcome === outcome && savedCopy.current.teamId === team?.teamId
      ? savedCopy.current.created
      : await create(team);
    if (isPluginActionApprovalRequestCreated(created)) return waitingToSave();
    savedCopy.current = { outcome, teamId: team?.teamId, created };
    if (targetSource) {
      const attached = await executeAction(
        DESIGN_ACTION_IDS.attach,
        {
          serverId,
          sourceId: targetSource.id,
          artifactId: created.artifactId,
          expectedRevision: targetSource.revision,
          revision: {
            kind: 'published',
            bodyVersion: created.revision.bodyVersion,
          },
        },
        options,
      ).catch((error: unknown) => {
        throw isPluginError(error) && error.code === 'design_source_approval_required'
          ? new Error(say('plugins.design.ui.approveTheRequestThenSaveAgain', 'Approve the request, then save again.'))
          : error;
      });
      if (isPluginActionApprovalRequestCreated(attached)) {
        return { waiting: say('plugins.design.ui.approveTheDesignSystemAttachment', 'Approve the Design System attachment to finish saving.') };
      }
      const source = (attached as { source?: ProjectSourceV1 } | null)?.source;
      if (!source)
        throw new Error(say('plugins.design.ui.theSavedDesignSystemAttachment', 'The saved Design System attachment is unavailable.'));
      if (signal.aborted) return;
      props.onAttached?.({ artifactId: created.artifactId, title: (publication && outcome.references[0]?.name) || title, source });
    }
    await onSaved(created.artifactId);
  };
  const blendOne = useCallback(
    async (reference: DesignReference, evidence: DesignEvidenceV1) => {
      const outcome = await blendDesignReferences(executeAction, [{ reference, evidence }], signal);
      if (signal.aborted) return;
      setView({ kind: 'preview', outcome });
    },
    [executeAction, signal],
  );

  const blendCarriedRepo = useCallback(() => {
    if (!repoRef || !carriedRepoEvidence) return;
    setView({ kind: 'blending' });
    void blendOne(repoRef, carriedRepoEvidence).catch((error) => {
      if (!signal.aborted) {
        setView({
          kind: 'blending',
          error: errorMessage(error, say('plugins.design.ui.theDesignSystemCouldNotBeSynthesized', 'The design system could not be synthesized.')),
        });
      }
    });
  }, [blendOne, carriedRepoEvidence, repoRef, signal]);

  useEffect(() => {
    if (!carriedRepoEvidence) return;
    blendCarriedRepo();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- blend carried repo evidence once when opened from Refresh from repo

  return (
    <div className={`dce dss${phone ? ' ph' : ''}`}>
      <DesignStylesheet css={DESIGN_EDITOR_CSS + DESIGN_SYSTEMS_CSS} />
      {view.kind === 'blending' ? (
        <div className="dss-col">
          <button
            type="button"
            className="dce-btn ghost"
            onClick={() => setView(start)}
          >
            {say('plugins.design.ui.reReadRepo', 'Re-read repo')}
          </button>
          <p role={view.error ? 'alert' : 'status'}>
            {view.error ?? say('plugins.design.ui.blendingRepositoryDesignSystem', 'Blending repository design system…')}
          </p>
          {view.error ? (
            <button
              type="button"
              className="dce-btn primary"
              onClick={blendCarriedRepo}
            >
              {say('plugins.design.ui.retry', 'Retry')}
            </button>
          ) : null}
        </div>
      ) : view.kind === 'preview' ? (
        <DesignSoulPreview
          outcome={view.outcome}
          executeAction={executeAction}
          signal={signal}
          presentFailure={props.presentFailure}
          title={title}
          projectName={projectName}
          phone={phone}
          initialMode={props.mode}
          saveLabel={
            sourceId ? say('plugins.design.ui.saveTo3', 'Save to {projectName}', { projectName: projectName ?? '' }) : say('plugins.design.ui.saveDesignSystem', 'Save design system')
          }
          {...(sourceId && saysTeam ? { notice: <p className="dss-pvnote" role="status">
            {say('plugins.design.ui.itWillBelongToTheTeam', 'It will belong to the Project’s Team.')}
          </p> } : {})}
          onBack={() => setView(start)}
          ownership={project ? undefined : props.ownership}
          folderHost={props.folderHost}
          onSave={save}
          onRefine={async (request) => {
            const settings = await executeAction(DESIGN_ACTION_IDS.settings, {}, options);
            signal.throwIfAborted();
            const { redesignSessionId } = DesignPreferencesSchema.parse(isRecord(settings) ? settings.preferences : undefined);
            return readDesignHandoff(
              await executeAction(
                SESSION_INPUT_HANDOFF_ACTION_ID_V1,
                {
                  v: 1,
                  sessionChoice: { kind: 'configured' },
                  delivery: 'configured',
                  input: {
                    text: `Adjust the ${title}${projectName ? ` for ${projectName}` : ''}: ${request}`,
                  },
                  defaults: designHandoffDefaults(redesignSessionId),
                  idempotencyKey: `design-refine:${globalThis.crypto.randomUUID()}`,
                },
                options,
              ),
            );
          }}
        />
      ) : view.kind === 'registry' ? (
        <DesignRegistryBrowser
          executeAction={executeAction}
          signal={signal}
          projectName={projectName}
          phone={phone}
          initialAddUrl={view.addUrl}
          {...(props.registryHost ? { registryHost: props.registryHost } : {})}
          onBack={props.onAttached ? () => setView(start) : props.onLeave}
          onImported={async (reference, imported) => {
            if (signal.aborted) return;
            if (imported.kind === 'evidence') return blendOne(reference, imported.evidence);
            setView({ kind: 'preview', publication: imported.source,
              outcome: { ...savedDesignSystemOutcome(imported.system), references: [reference] } });
          }}
        />
      ) : (
        <DesignSystemCreate
          executeAction={executeAction}
          {...(props.presentFailure ? { presentFailure: props.presentFailure } : {})}
          signal={signal}
          serverId={serverId}
          projectName={projectName}
          phone={phone}
          {...(project ? { project: { serverId, projectKey: project.projectKey } } : {})}
          {...(checkout ? { checkout } : {})}
          {...(project?.checkout
            ? { machineId: project.checkout.machineId }
            : {})}
          {...(view.references ? { initialReferences: view.references } : {})}
          onClose={props.onLeave}
          {...(props.onAttached ? { onBrowseRegistry: () => setView({ kind: 'registry' }) } : {})}
          onBlended={(outcome) => setView({ kind: 'preview', outcome })}
        />
      )}
    </div>
  );
}
