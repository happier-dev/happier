import { useEffect, useId, useRef, useState } from 'react';

import { DesignForm } from '../DesignForm.js';


import {
  designAddedViewport,
  designEditedViewport,
  designToggledViewport,
  type DesignFormatRow,
  type DesignPanelEngine,
  type DesignPanelProject,
  type DesignViewportsChange,
} from '../designWorkIntents.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';

/** The Work menu's Viewports page: the sizes every frame of this Work comes in (`viewports/update`). */
export type DesignWorkViewports = Readonly<{
  rows: readonly DesignFormatRow[];
  onUpdate(change: DesignViewportsChange): void;
}>;

/** Start a Design panel (`panel/start`) from the Work menu. */
export type DesignWorkPanel = Readonly<{
  sessionTitle?: string;
  frames: readonly Readonly<{ frameId: string; title: string }>[];
  choosePlacement?(signal: AbortSignal): Promise<DesignPanelProject | null>;
  listEngines(signal: AbortSignal, project?: DesignPanelProject): Promise<readonly DesignPanelEngine[]>;
  watchReconnect?(refresh: () => void, signal: AbortSignal): Promise<{ dispose(): void | Promise<void> } | undefined>;
  start(
    request: Readonly<{
      brief: string;
      frameId: string;
      engines: readonly string[];
      judge?: string;
      project?: DesignPanelProject;
    }>,
  ): Promise<void>;
}>;

function SizeForm({
  label,
  submit,
  initial,
  onSubmit,
  onCancel,
}: {
  label: string;
  submit: string;
  initial?: Readonly<{ name: string; width: number; height: number }>;
  onSubmit(
    size: Readonly<{ name: string; width: number; height: number }>,
  ): void;
  onCancel?(): void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [width, setWidth] = useState(initial ? String(initial.width) : '');
  const [height, setHeight] = useState(initial ? String(initial.height) : '');
  const size = {
    name: name.trim(),
    width: Number(width),
    height: Number(height),
  };
  const valid =
    Boolean(size.name) &&
    Number.isSafeInteger(size.width) &&
    size.width > 0 &&
    Number.isSafeInteger(size.height) &&
    size.height > 0;
  return (
    <DesignForm
      className="dce-vpform"
      aria-label={label}
      onSubmit={() => {
        if (!valid) return;
        onSubmit(size);
        if (!initial) {
          setName('');
          setWidth('');
          setHeight('');
        }
      }}
    >
      <input
        className="dce-fbox"
        aria-label="Viewport name"
        placeholder="Name"
        value={name}
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <input
        className="dce-fbox num"
        aria-label="Width"
        placeholder="W"
        inputMode="numeric"
        value={width}
        onChange={(event) => setWidth(event.currentTarget.value.trim())}
      />
      <span aria-hidden="true">×</span>
      <input
        className="dce-fbox num"
        aria-label="Height"
        placeholder="H"
        inputMode="numeric"
        value={height}
        onChange={(event) => setHeight(event.currentTarget.value.trim())}
      />
      {onCancel ? (
        <button type="button" className="dce-btn ghost" onClick={onCancel}>
          Cancel
        </button>
      ) : null}
      <button type="submit" className="dce-btn secondary" disabled={!valid}>
        {submit}
      </button>
    </DesignForm>
  );
}

/** Presets on or off, the Work's own sizes renamed, resized or deleted, and a new size added; one write each. */
export function DesignViewportsPage({
  viewports,
  onBack,
}: {
  viewports: DesignWorkViewports;
  onBack(): void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const presets = viewports.rows.filter((row) => !row.custom);
  const custom = viewports.rows.filter((row) => row.custom);
  return (
    <div className="dce-vppage">
      <div className="dce-vphead">
        <button
          type="button"
          className="dce-ib"
          aria-label="Back"
          onClick={onBack}
        >
          <DesignIcon name="back" />
        </button>
        <span className="x">
          <b>Viewports</b>
          <span>Every frame in this Work comes in these sizes</span>
        </span>
      </div>
      <div className="h">Presets</div>
      <div role="menu" aria-label="Presets" className="dce-workprojects">
        {presets.map((row) => {
          const size = `${row.width} × ${row.height}`;
          return (
            <button
              key={row.id}
              type="button"
              role="menuitemcheckbox"
              aria-checked={row.on}
              aria-label={`${row.name} · ${size}`}
              aria-disabled={row.kept || undefined}
              title={
                row.kept
                  ? 'A frame is drawn in this size, so it stays.'
                  : undefined
              }
              className={`dce-mi2${row.on ? ' on' : ''}`}
              onClick={() => {
                if (!row.kept)
                  viewports.onUpdate(designToggledViewport(row.id));
              }}
            >
              <DesignIcon name="viewport" size={14} />
              <span className="t">{row.name}</span>
              <span className="c">{size}</span>
              {row.on ? <DesignIcon name="check" size={14} /> : null}
            </button>
          );
        })}
      </div>
      <div className="h">Custom</div>
      <div className="dce-workprojects" role="list" aria-label="Custom sizes">
        {custom.map((row) =>
          editing === row.id ? (
            <SizeForm
              key={row.id}
              label={`Edit ${row.name}`}
              submit="Save"
              initial={row}
              onCancel={() => setEditing(null)}
              onSubmit={(size) => {
                viewports.onUpdate(designEditedViewport(row.id, size));
                setEditing(null);
              }}
            />
          ) : (
            <div key={row.id} role="listitem" className="dce-mi2 dce-vprow">
              <DesignIcon name="viewport" size={14} />
              <span className="t">{row.name}</span>
              <span className="c">
                {row.width} × {row.height}
              </span>
              <button
                type="button"
                className="dce-ib"
                aria-label={`Edit ${row.name}`}
                onClick={() => setEditing(row.id)}
              >
                <DesignIcon name="pen" size={14} />
              </button>
              <button
                type="button"
                className="dce-ib"
                aria-label={`Delete ${row.name}`}
                disabled={row.kept}
                title={
                  row.kept
                    ? 'A frame is drawn in this size, so it stays.'
                    : undefined
                }
                onClick={() =>
                  viewports.onUpdate(designToggledViewport(row.id))
                }
              >
                <DesignIcon name="trash" size={14} />
              </button>
            </div>
          ),
        )}
      </div>
      <SizeForm
        label="Add a size"
        submit="Add"
        onSubmit={(size) => viewports.onUpdate(designAddedViewport(size))}
      />
    </div>
  );
}

const NO_JUDGE = '';

/**
 * Start a Design panel (Design Lab 7 · work · panel): the brief, the frame, the models that each design a variant and
 * the judge. The models are the Session's enabled backends; one `panel/start` runs it as a Workflow in the Session.
 */
export function DesignPanelStartSheet({
  panel,
  onClose,
}: {
  panel: DesignWorkPanel;
  onClose(): void;
}) {
  const ids = useId();
  const [brief, setBrief] = useState('');
  const [frameId, setFrameId] = useState(panel.frames[0]?.frameId ?? '');
  const [engines, setEngines] = useState<readonly DesignPanelEngine[] | null>(
    null,
  );
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [judge, setJudge] = useState(NO_JUDGE);
  const [failed, setFailed] = useState<string>();
  const [starting, setStarting] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [project, setProject] = useState<DesignPanelProject>();
  const placementRequest = useRef<AbortController | null>(null);
  useEffect(() => () => placementRequest.current?.abort(), []);
  // The editor draws again whenever a save settles; that must not read the models again or clear why a start failed.
  const { listEngines, watchReconnect } = panel;
  useEffect(() => {
    if (!watchReconnect) return;
    const controller = new AbortController();
    void watchReconnect(() => setAttempt((current) => current + 1), controller.signal).then(watch => {
      if (!watch) return;
      if (controller.signal.aborted) void watch.dispose();
      else controller.signal.addEventListener('abort', () => void watch.dispose(), { once: true });
    }).catch(() => undefined);
    return () => controller.abort();
  }, [watchReconnect]);
  useEffect(() => {
    if (panel.choosePlacement && !project) return;
    const request = new AbortController();
    setEngines(null);
    setFailed(undefined);
    listEngines(request.signal, project).then(
      (rows) => {
        if (request.signal.aborted) return;
        setEngines(rows);
        const available = rows.filter((row) => !row.disabled).map((row) => row.value);
        setChosen((current) => current.length
          ? current.filter((value) => available.includes(value))
          : available.slice(0, 3));
        setJudge((current) => available.includes(current) ? current : NO_JUDGE);
      },
      (error: unknown) => {
        if (!request.signal.aborted) {
          setEngines([]);
          setFailed(
            error instanceof Error && error.message
              ? error.message
              : 'The models for this placement could not be listed.',
          );
        }
      },
    );
    return () => request.abort();
  }, [listEngines, project, attempt]);
  async function choosePlacement() {
    if (!panel.choosePlacement || placementRequest.current) return;
    const request = new AbortController();
    placementRequest.current = request;
    setFailed(undefined);
    try {
      const choice = await panel.choosePlacement(request.signal);
      if (request.signal.aborted || choice === null) return;
      setChosen([]);
      setJudge(NO_JUDGE);
      setEngines(null);
      setProject(choice);
    } catch (error) {
      if (!request.signal.aborted) {
        setFailed(error instanceof Error ? error.message : 'The Run placement could not be selected.');
      }
    } finally {
      placementRequest.current = null;
    }
  }
  const frame = panel.frames.find((candidate) => candidate.frameId === frameId);
  const judgeLabel =
    engines?.find((row) => row.value === judge)?.label ?? 'No judge';
  const ready = Boolean(brief.trim() && frame && engines?.length && chosen.length && !starting);
  const submit = () => {
    if (!ready) return;
    setStarting(true);
    setFailed(undefined);
    panel
      .start({ brief, frameId, engines: chosen, ...(judge ? { judge } : {}), ...(project ? { project } : {}) })
      .then(onClose, (error: unknown) => {
        setStarting(false);
        setFailed(
          error instanceof Error && error.message
            ? error.message
            : 'The Design panel could not be started.',
        );
      });
  };
  const where = panel.choosePlacement
    ? project ? `in ${project.directory}` : 'as a detached Run'
    : panel.sessionTitle ? `in ${panel.sessionTitle}` : 'in this Session';
  return (
    <div
      className="dce-libmodal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={`${ids}-title`}
      onKeyDown={(event) => {
        if (event.key === 'Escape') onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <DesignForm className="dce-libsave" onSubmit={submit}>
        <div className="dce-libsave-head">
          <h2 id={`${ids}-title`}>Start a Design panel</h2>
          <p>
            Several models each design a variant of{' '}
            {frame?.title ?? 'this frame'} {where}. A judge can rank them.
          </p>
          <button
            type="button"
            className="dce-ib"
            aria-label="Close"
            onClick={onClose}
          >
            <DesignIcon name="x" />
          </button>
        </div>
        <div className="dce-libsave-body">
          <label className="dce-fld">
            <span className="dce-lbl">Brief</span>
            <textarea
              className="dce-fbox dce-brief"
              rows={3}
              value={brief}
              required
              autoFocus
              placeholder="What should the variants try?"
              onChange={(event) => setBrief(event.currentTarget.value)}
            />
          </label>
          {panel.frames.length > 1 ? (
            <div className="dce-fld">
              <span className="dce-lbl">Frame</span>
              <DesignMenu
                label="Frame"
                triggerLabel={`Frame: ${frame?.title ?? 'Choose…'}`}
                role="menu"
                triggerClassName="dce-fbox"
                menuClassName="dce-libdest"
                trigger={
                  <>
                    <span className="v">{frame?.title ?? 'Choose…'}</span>
                    <DesignIcon name="chevD" size={12} />
                  </>
                }
              >
                {(close) =>
                  panel.frames.map((row) => (
                    <button
                      key={row.frameId}
                      type="button"
                      role="menuitemradio"
                      aria-checked={row.frameId === frameId}
                      className="dce-mi2"
                      onClick={() => {
                        close();
                        setFrameId(row.frameId);
                      }}
                    >
                      <span className="t">{row.title}</span>
                    </button>
                  ))
                }
              </DesignMenu>
            </div>
          ) : null}
          {panel.choosePlacement ? (
            <button type="button" className="dce-btn ghost" disabled={starting} onClick={() => void choosePlacement()}>
              {project ? `Change placement: ${project.directory}` : 'Choose where it runs'}
            </button>
          ) : null}
          {!panel.choosePlacement || project ? <div className="dce-fld">
            <span className="dce-lbl dce-libcount">
              Models
              <span>
                {chosen.length} variant{chosen.length === 1 ? '' : 's'}
              </span>
            </span>
            {engines === null ? (
              <span className="dce-fbox quiet">
                <i className="dce-spin" />
                Reading available models…
              </span>
            ) : engines.length ? (
              <div className="dce-libparams" role="group" aria-label="Models">
                {engines.map((row) => {
                  const on = chosen.includes(row.value);
                  return (
                    <button
                      key={row.value}
                      type="button"
                      role="checkbox"
                      aria-checked={on}
                      disabled={row.disabled}
                      className={`dce-mi2${on ? ' on' : ''}`}
                      title={row.description}
                      onClick={() =>
                        setChosen((current) =>
                          on
                            ? current.filter((value) => value !== row.value)
                            : [...current, row.value],
                        )
                      }
                    >
                      <span className="t">{row.label}</span>
                      {row.disabled && row.description ? (
                        <span className="c">{row.description}</span>
                      ) : null}
                      {on ? <DesignIcon name="check" size={14} /> : null}
                    </button>
                  );
                })}
              </div>
            ) : !failed ? (
              <span className="dce-fbox quiet">
                No models are set up for this placement yet.
              </span>
            ) : null}
          </div> : null}
          {engines?.length ? (
            <div className="dce-fld">
              <span className="dce-lbl">Judge</span>
              <DesignMenu
                label="Judge"
                triggerLabel={`Judge: ${judgeLabel}`}
                role="menu"
                triggerClassName="dce-fbox"
                menuClassName="dce-libdest"
                trigger={
                  <>
                    <span className="v">{judgeLabel}</span>
                    <DesignIcon name="chevD" size={12} />
                  </>
                }
              >
                {(close) =>
                  [
                    { value: NO_JUDGE, label: 'No judge' },
                    ...engines.filter((row) => !row.disabled),
                  ].map((row) => (
                    <button
                      key={row.value || 'none'}
                      type="button"
                      role="menuitemradio"
                      aria-checked={row.value === judge}
                      className="dce-mi2"
                      onClick={() => {
                        close();
                        setJudge(row.value);
                      }}
                    >
                      <span className="t">{row.label}</span>
                    </button>
                  ))
                }
              </DesignMenu>
            </div>
          ) : null}
          {failed ? (
            <p className="dce-liberr" role="alert">
              {failed}
              {engines?.length === 0 ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className="dce-btn ghost"
                    onClick={() => setAttempt((n) => n + 1)}
                  >
                    Retry
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="dce-libsave-foot">
          <span className="note">
            {panel.choosePlacement ? 'Follow the results in Workflow Runs.' : "Results land on the Session's Design panel."}
          </span>
          <button type="button" className="dce-btn ghost" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="dce-btn primary" disabled={!ready}>
            {starting ? <i className="dce-spin" /> : null}Start panel
          </button>
        </div>
      </DesignForm>
    </div>
  );
}

/** Viewports page and the Design panel sheet reuse the Studio menu and flow-sheet metrics; only their rows are new. */
export const DESIGN_WORK_CONTROLS_CSS = `
.dce-workmenu:has(.dce-vppage){width:360px}
.dce-vphead{display:flex;align-items:center;gap:6px;padding:0 4px 6px}
.dce-vphead .x{display:flex;flex-direction:column;min-width:0}
.dce-vphead .x b{font-weight:var(--dce-semi)}
.dce-vphead .x span{color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-vprow{padding-right:2px}
.dce-vprow .dce-ib{width:24px;height:24px}
.dce-vpform{display:flex;align-items:center;gap:6px;padding:6px 4px 2px}
.dce-vpform .dce-fbox{height:28px;padding:0 8px;font-size:var(--dce-label-size)}
.dce-vpform .dce-fbox.num{width:56px;flex:none;font-variant-numeric:tabular-nums}
.dce-vpform > span{color:var(--dce-text3)}
.dce-vpform .dce-btn{height:28px;padding:0 10px;flex:none}
.dce-brief{height:auto;min-height:72px;padding:8px 12px;resize:vertical}
`;
