import { useId, useRef, useState } from 'react';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import { ProjectsListOutputV1Schema } from '@happier-dev/plugin-sdk/actions';
import { DesignForm } from '../DesignForm.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';

type ExecuteAction = (
  actionId: string,
  input: JsonValue,
  options: { signal: AbortSignal },
) => Promise<unknown>;

export type DesignProjectChoice = Readonly<{
  projectKey: string;
  sourceId?: string;
  label: string;
}>;

/** The Projects a Work can be linked to: one row per Project, preferring the listing that carries its Project Source. */
export async function listDesignProjects(
  executeAction: ExecuteAction,
  serverId: string,
  signal: AbortSignal,
) {
  const page = ProjectsListOutputV1Schema.parse(
    await executeAction('projects.list', { serverId }, { signal }),
  );
  const projects = new Map<string, (typeof page.items)[number]>();
  for (const item of page.items) {
    const current = projects.get(item.project.projectKey);
    if (
      !current ||
      (current.sourceId === undefined && item.sourceId !== undefined)
    )
      projects.set(item.project.projectKey, item);
  }
  return {
    complete: page.coverage === 'complete' && !page.truncated,
    projects: [...projects.values()].map((item): DesignProjectChoice => ({
      projectKey: item.project.projectKey,
      label: item.label ?? item.rootPath,
      ...(item.sourceId ? { sourceId: item.sourceId } : {}),
    })),
  };
}

export type DesignWorkPlacement = Readonly<{
  projectKey?: string;
  listProjects(signal: AbortSignal): ReturnType<typeof listDesignProjects>;
  onRename(title: string): void;
  onPlace(project: DesignProjectChoice | null): void;
}>;

/**
 * The Studio band's Work title (Design Lab studio-a): the name with its menu, where the person renames the Work in
 * place and links it to a Project. Without edit access it is the plain name, never a control that does nothing.
 */
export function DesignWorkTitle({
  title,
  place,
}: {
  title: string;
  place?: DesignWorkPlacement;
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
            rows: result.projects,
            ...(result.complete
              ? {}
              : { note: 'Some Projects are unavailable.' }),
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
                : 'Projects could not be listed.',
          });
      },
    );
  };
  const linked = place.projectKey;
  const current = projects.rows.find((row) => row.projectKey === linked);
  return (
    <DesignMenu
      label="Name and Project"
      triggerLabel={`${title}: rename or link to a Project`}
      role="dialog"
      triggerClassName="dce-title"
      menuClassName="dce-workmenu"
      onOpen={load}
      trigger={
        <>
          <span>{title}</span>
          <DesignIcon name="chevD" />
        </>
      }
    >
      {(close) => (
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
              Name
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
          <div className="h">Project</div>
          <div role="menu" aria-label="Project" className="dce-workprojects">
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
              <span className="t">Not linked to a Project</span>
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
          {projects.state === 'loading' ? (
            <div className="dce-worknote" role="status">
              <i className="dce-spin" />
              Loading Projects…
            </div>
          ) : null}
          {projects.state === 'ready' && projects.note ? (
            <div className="dce-worknote" role="status">
              {projects.note}
              <button type="button" className="dce-btn ghost" onClick={load}>
                Retry
              </button>
            </div>
          ) : null}
        </>
      )}
    </DesignMenu>
  );
}
