import { useId, useRef, useState } from 'react';

import { DesignForm } from '../DesignForm.js';
import type { DesignProjectChoice, listDesignProjects } from '../designProjects.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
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
  /** Add a Google Fonts family to this Work (`fonts/add`) from the Typography font field; absent when it cannot write. */
  addFont?(family: string): void;
}>;

/**
 * The Studio band's Work title (Design Lab studio-a): the name with its menu, where the person renames the Work in
 * place and links it to a Project. Without edit access it is the plain name, never a control that does nothing.
 */
export function DesignWorkTitle({
  title,
  place,
  onViewports,
}: {
  title: string;
  place?: DesignWorkPlacement;
  /** A phone opens the sizes in its sheet, the designs still in view above it, instead of inside this menu. */
  onViewports?(): void;
}) {
  const [projects, setProjects] = useState<
    Readonly<{
      state: 'idle' | 'loading' | 'ready';
      rows: readonly DesignProjectChoice[];
      note?: string;
    }>
  >({ state: 'idle', rows: [] });
  const request = useRef<AbortController>(undefined);
  const nameId = useId();
  const [page, setPage] = useState<'work' | 'viewports'>('work');
  const [panelOpen, setPanelOpen] = useState(false);
  if (!place)
    return (
      <span className="dce-title">
        <span>{title}</span>
      </span>
    );
  const load = () => {
    if (projects.state === 'loading') return;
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
  const linked = place.projectKey;
  const current = projects.rows.find((row) => row.projectKey === linked);
  return (
    <>
    <DesignStylesheet css={DESIGN_WORK_CONTROLS_CSS} />
    <DesignMenu
      label={say('plugins.design.ui.nameAndProject', 'Name and Project')}
      triggerLabel={say('plugins.design.ui.renameOrLinkToA', '{title}: rename or link to a Project', { title })}
      role="dialog"
      triggerClassName="dce-title"
      menuClassName="dce-workmenu"
      onOpen={() => { setPage('work'); load(); }}
      trigger={
        <>
          <span>{title}</span>
          <DesignIcon name="chevD" />
        </>
      }
    >
      {(close) => page === 'viewports' && place.formats ? (
        <DesignViewportsPage viewports={place.formats} onBack={() => setPage('work')} />
      ) : (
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
                autoFocus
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
                  <button type="button" role="menuitem" className="dce-mi2" onClick={() => { if (!onViewports) return setPage('viewports'); close(); onViewports(); }}>
                    <DesignIcon name="viewport" size={14} />
                    <span className="t">{say('plugins.design.ui.viewports2', 'Viewports…')}</span>
                  </button>
                ) : null}
                {place.panel ? (
                  <button type="button" role="menuitem" className="dce-mi2"
                    onClick={() => { close(); setPanelOpen(true); }}>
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
      )}
    </DesignMenu>
    {panelOpen && place.panel ? <DesignPanelStartSheet panel={place.panel} onClose={() => setPanelOpen(false)} /> : null}
    </>
  );
}
