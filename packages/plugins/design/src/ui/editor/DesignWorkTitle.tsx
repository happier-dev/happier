import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';

import { DesignForm } from '../DesignForm.js';
import type { DesignProjectChoice, listDesignProjects } from '../designProjects.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DesignSheet } from './designEditorParts.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import type { DesignSystemFonts, DesignSystemFontSource } from './DesignFontPicker.js';
import {
  DESIGN_WORK_CONTROLS_CSS, DesignPanelStartSheet, DesignViewportsPage, type DesignWorkPanel, type DesignWorkViewports,
} from './DesignWorkControls.js';
import { say } from '../designText.js';

export type DesignWorkPlacement = Readonly<{
  projectKey?: string;
  listProjects(signal: AbortSignal): ReturnType<typeof listDesignProjects>;
  onRename(title: string): void;
  onPlace(project: DesignProjectChoice | null): void;
  /** Duplicate Work (`work/duplicate`): a new Work with every page, frame and token. */
  onDuplicate?(): void;
  /** Copy to repo (`work/copy-to-repo`): a separate Work kept as files in a Project's checkout. */
  onCopyToRepo?(): void;
  /** Add Dark mode (`modes/update`); absent once the Work has one. */
  onAddDarkMode?(): void;
  /** Viewports: the social presets and the Work's own sizes, each change one `viewports/update`. */
  formats?: DesignWorkViewports;
  /** Start a Design panel (`panel/start`); absent outside a Session. */
  panel?: DesignWorkPanel;
  /** The Typography field adds a family to this Work through `fonts/add`. */
  addFont?(family: string, onAdded: () => void, system?: DesignSystemFontSource): void;
  readSystemFonts?(): Promise<DesignSystemFonts | undefined>;
}>;

/** The Projects a Work can be linked to, read each time its menu opens. */
function useWorkProjects(place: DesignWorkPlacement | undefined) {
  const [projects, setProjects] = useState<
    Readonly<{
      state: 'idle' | 'loading' | 'ready';
      rows: readonly DesignProjectChoice[];
      note?: string;
    }>
  >({ state: 'idle', rows: [] });
  const request = useRef<AbortController>(undefined);
  const load = () => {
    if (!place || projects.state === 'loading') return;
    request.current?.abort();
    const current = new AbortController();
    request.current = current;
    setProjects((previous) => ({
      ...previous,
      state: 'loading',
      note: undefined,
    }));
    place.listProjects(current.signal).then(
      (result) => {
        if (!current.signal.aborted)
          setProjects({
            state: 'ready',
            // Link only to a Project the person added, as the host's Project list offers it.
            rows: result.projects.filter((project) => project.listed),
            ...(result.complete
              ? {}
              : { note: say('plugins.design.ui.someProjectsAreUnavailable', 'Some Projects are unavailable.') }),
          });
      },
      (reason: unknown) => {
        if (!current.signal.aborted)
          setProjects({
            state: 'ready',
            rows: [],
            note:
              reason instanceof Error && reason.message
                ? reason.message
                : say('plugins.design.ui.projectsCouldNotBeListed', 'Projects could not be listed.'),
          });
      },
    );
  };
  return { projects, load };
}

/** Rename in place, the Project the Work is linked to, then what can be done with it: one body for the menu and the sheet. */
function DesignWorkMenuBody({ title, place, projects, load, close, focusName, onViewports, onPanel }: ReturnType<typeof useWorkProjects> & {
  title: string;
  place: DesignWorkPlacement;
  close(): void;
  focusName: boolean;
  onViewports(): void;
  onPanel(): void;
}) {
  const nameId = useId();
  const linked = place.projectKey;
  const current = projects.rows.find((row) => row.projectKey === linked);
  return (
    <>
      <DesignForm
        className="dce-workname"
        onSubmit={(form) => {
          const next = String(new FormData(form).get('title') ?? '').trim();
          if (next && next !== title) place.onRename(next);
          close();
        }}
      >
        <label className="h" htmlFor={nameId}>
          {say('plugins.design.ui.name2', 'Name')}
        </label>
        <span className="dce-f">
          <input
            id={nameId}
            name="title"
            defaultValue={title}
            required
            autoFocus={focusName}
            onFocus={(event) => event.currentTarget.select()}
          />
        </span>
      </DesignForm>
      <div className="h">{say('plugins.design.ui.project', 'Project')}</div>
      <div role="menu" aria-label={say('plugins.design.ui.project', 'Project')} className="dce-workprojects">
        <button
          type="button"
          role="menuitemradio"
          aria-checked={!linked}
          className={`dce-mi2${linked ? '' : ' on'}`}
          onClick={() => {
            if (linked) place.onPlace(null);
            close();
          }}
        >
          <DesignIcon name="lock" size={14} />
          <span className="t">{say('plugins.design.ui.notLinkedToAProject', 'Not linked to a Project')}</span>
          {linked ? null : <DesignIcon name="check" size={14} />}
        </button>
        {linked && !current && projects.state !== 'loading' ? (
          <button
            type="button"
            role="menuitemradio"
            aria-checked
            className="dce-mi2 on"
            onClick={close}
          >
            <DesignIcon name="repo" size={14} />
            <span className="t">{linked}</span>
            <DesignIcon name="check" size={14} />
          </button>
        ) : null}
        {projects.rows.map((row) => (
          <button
            key={row.projectKey}
            type="button"
            role="menuitemradio"
            aria-checked={row.projectKey === linked}
            className={`dce-mi2${row.projectKey === linked ? ' on' : ''}`}
            onClick={() => {
              if (row.projectKey !== linked) place.onPlace(row);
              close();
            }}
          >
            <DesignIcon name="repo" size={14} />
            <span className="t">{row.label}</span>
            {row.projectKey === linked ? (
              <DesignIcon name="check" size={14} />
            ) : null}
          </button>
        ))}
      </div>
      {place.onDuplicate || place.onAddDarkMode || place.formats || place.panel ? (
        <>
          <div className="h">{say('plugins.design.ui.work', 'Design')}</div>
          <div role="menu" aria-label={say('plugins.design.ui.work', 'Design')} className="dce-workprojects">
            {place.onDuplicate ? (
              <button type="button" role="menuitem" className="dce-mi2"
                onClick={() => { close(); place.onDuplicate?.(); }}>
                <DesignIcon name="copy" size={14} />
                <span className="t">{say('plugins.design.ui.copyTo', 'Copy to')}</span>
              </button>
            ) : null}
            {place.onCopyToRepo ? (
              <button type="button" role="menuitem" className="dce-mi2"
                onClick={() => { close(); place.onCopyToRepo?.(); }}>
                <DesignIcon name="code" size={14} />
                <span className="t">{say('plugins.design.ui.saveACopyToA', 'Save a copy to a repository…')}</span>
              </button>
            ) : null}
            {place.onAddDarkMode ? (
              <button type="button" role="menuitem" className="dce-mi2"
                onClick={() => { close(); place.onAddDarkMode?.(); }}>
                <DesignIcon name="moon" size={14} />
                <span className="t">{say('plugins.design.ui.addDarkMode', 'Add Dark mode')}</span>
              </button>
            ) : null}
            {place.formats ? (
              <button type="button" role="menuitem" className="dce-mi2" onClick={onViewports}>
                <DesignIcon name="viewport" size={14} />
                <span className="t">{say('plugins.design.ui.viewports2', 'Viewports…')}</span>
              </button>
            ) : null}
            {place.panel ? (
              <button type="button" role="menuitem" className="dce-mi2"
                onClick={() => { close(); onPanel(); }}>
                <DesignIcon name="sparkle" size={14} />
                <span className="t">{say('plugins.design.ui.startADesignPanel2', 'Start a Design panel…')}</span>
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      {projects.state === 'loading' ? (
        <div className="dce-worknote" role="status">
          <i className="dce-spin" />
          {say('plugins.design.ui.loadingProjects', 'Loading Projects…')}
        </div>
      ) : null}
      {projects.state === 'ready' && projects.note ? (
        <div className="dce-worknote" role="status">
          {projects.note}
          <button type="button" className="dce-btn ghost" onClick={load}>
            {say('plugins.design.ui.retry', 'Retry')}
          </button>
        </div>
      ) : null}
    </>
  );
}

/**
 * The Studio band's Work title (Design Lab studio-a): the name with its menu, where the person renames the Work in
 * place and links it to a Project. Without edit access it is the plain name, never a control that does nothing.
 */
export function DesignWorkTitle({
  title,
  place,
  sheet,
}: {
  title: string;
  place?: DesignWorkPlacement;
  /** A phone opens the same menu as the editor's bottom sheet (`DesignWorkSheet`) instead of a popover. */
  sheet?: Readonly<{ open: boolean; onOpen(): void }>;
}) {
  const { projects, load } = useWorkProjects(place);
  const [page, setPage] = useState<'work' | 'viewports'>('work');
  const [panelOpen, setPanelOpen] = useState(false);
  if (!place)
    return (
      <span className="dce-title">
        <span>{title}</span>
      </span>
    );
  const triggerLabel = say('plugins.design.ui.renameOrLinkToA', '{title}: rename or link to a Project', { title });
  const trigger = (
    <>
      <span>{title}</span>
      <DesignIcon name="chevD" />
    </>
  );
  return (
    <>
    <DesignStylesheet css={DESIGN_WORK_CONTROLS_CSS} />
    {sheet ? (
      <button type="button" className="dce-title" aria-label={triggerLabel} aria-haspopup="dialog" aria-expanded={sheet.open}
        onClick={sheet.onOpen}>{trigger}</button>
    ) : <DesignMenu
      label={say('plugins.design.ui.nameAndProject', 'Name and Project')}
      triggerLabel={triggerLabel}
      role="dialog"
      triggerClassName="dce-title"
      menuClassName="dce-workmenu"
      onOpen={() => { setPage('work'); load(); }}
      trigger={trigger}
    >
      {(close) => page === 'viewports' && place.formats ? (
        <DesignViewportsPage viewports={place.formats} onBack={() => setPage('work')} />
      ) : (
        <DesignWorkMenuBody title={title} place={place} projects={projects} load={load} close={close} focusName
          onViewports={() => setPage('viewports')} onPanel={() => setPanelOpen(true)} />
      )}
    </DesignMenu>}
    {panelOpen && place.panel ? <DesignPanelStartSheet panel={place.panel} onClose={() => setPanelOpen(false)} /> : null}
    </>
  );
}

/** The Work title's menu on a phone. Its sizes and the panel form open in its place, the designs still in view above. */
export function DesignWorkSheet({ title, place, onClose, onViewports, onPanel }: {
  title: string;
  place: DesignWorkPlacement;
  onClose(): void;
  onViewports(): void;
  onPanel(): void;
}) {
  const { projects, load } = useWorkProjects(place);
  useEffect(load, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, as the sheet opens
  // Closing gives focus back to the title that opened it, as the menu does.
  useLayoutEffect(() => {
    const opener = document.activeElement;
    return () => { if (opener instanceof HTMLElement) opener.focus({ preventScroll: true }); };
  }, []);
  return (
    <DesignSheet label={say('plugins.design.ui.nameAndProject', 'Name and Project')} detent="fit" onClose={onClose}>
      <div className="dce-worksheet">
        <DesignWorkMenuBody title={title} place={place} projects={projects} load={load} close={onClose} focusName={false}
          onViewports={onViewports} onPanel={onPanel} />
      </div>
    </DesignSheet>
  );
}
