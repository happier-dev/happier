import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';

import { DesignForm } from '../DesignForm.js';
import { DEFAULT_DESIGN_EXPLORATION_MODE, type DesignExplorationMode, type DesignPanelImproveEngineLabels } from '../../workflows/designPanelResults.js';


import {
  designAddedViewport,
  designEditedViewport,
  designPanelEngineFor,
  designToggledViewport,
  type DesignFormatRow,
  type DesignPanelEngine,
  type DesignPanelProject,
  type DesignViewportsChange,
} from '../designWorkIntents.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import { Segmented } from './designEffectControls.js';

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
      mode: DesignExplorationMode;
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
 * The Session's models, read once for the component that owns them; `listEngines` undefined reads nothing yet. Whatever
 * shows them (a card's names, its Keep improving sheet) takes this one result and its retry instead of reading again.
 */
export function useDesignPanelEngines(
  listEngines: DesignWorkPanel['listEngines'] | undefined,
  onRead?: (rows: readonly DesignPanelEngine[]) => void,
  watchReconnect?: DesignWorkPanel['watchReconnect'],
  project?: DesignPanelProject,
) {
  const [engines, setEngines] = useState<readonly DesignPanelEngine[] | null>(null);
  const [failed, setFailed] = useState<string>();
  const [attempt, setAttempt] = useState(0);
  // The editor draws again whenever a save settles; that must not read the models again or clear why a start failed.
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
  const read = useEffectEvent((rows: readonly DesignPanelEngine[]) => onRead?.(rows));
  useEffect(() => {
    if (!listEngines) return;
    const request = new AbortController();
    setEngines(null);
    setFailed(undefined);
    listEngines(request.signal, project).then(
      (rows) => {
        if (request.signal.aborted) return;
        setEngines(rows);
        read(rows);
      },
      (error: unknown) => {
        if (request.signal.aborted) return;
        setEngines([]);
        setFailed(error instanceof Error && error.message ? error.message : 'The models for this placement could not be listed.');
      },
    );
    return () => request.abort();
  }, [listEngines, attempt, project]);
  return { engines, failed, setFailed, retry: () => setAttempt((n) => n + 1) };
}

/** One read of the Session's models, as `useDesignPanelEngines` keeps it. */
export type DesignPanelModels = Readonly<Pick<ReturnType<typeof useDesignPanelEngines>, 'engines' | 'failed' | 'retry'>>;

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
  const [mode, setMode] = useState<DesignExplorationMode>(DEFAULT_DESIGN_EXPLORATION_MODE);
  const [frameId, setFrameId] = useState(panel.frames[0]?.frameId ?? '');
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [judge, setJudge] = useState(NO_JUDGE);
  const [starting, setStarting] = useState(false);
  const [project, setProject] = useState<DesignPanelProject>();
  const placementRequest = useRef<AbortController | null>(null);
  useEffect(() => () => placementRequest.current?.abort(), []);
  const { engines, failed, setFailed, retry } = useDesignPanelEngines(panel.choosePlacement && !project ? undefined : panel.listEngines, (rows) => {
    const available = rows.filter((row) => !row.disabled).map((row) => row.value);
    setChosen((current) => current.length
      ? current.filter((value) => available.includes(value))
      : available.slice(0, 3));
    setJudge((current) => available.includes(current) ? current : NO_JUDGE);
  }, panel.watchReconnect, project);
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
  const ready = Boolean(brief.trim() && frame && engines?.length && chosen.length && !starting && (!panel.choosePlacement || project));
  const submit = () => {
    if (!ready) return;
    setStarting(true);
    setFailed(undefined);
    panel
      .start({ brief, mode, frameId, engines: chosen, ...(judge ? { judge } : {}), ...(project ? { project } : {}) })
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
            {frame?.title ?? 'this frame'} {where}. A judge can leave feedback.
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
          <div className="dce-fld">
            <span className="dce-lbl">Explore</span>
            <Segmented name="Explore" value={mode} options={[['approaches', 'Approaches'], ['styles', 'Styles']]} onPick={setMode} describedBy={`${ids}-mode`} />
            <span className="dce-none" id={`${ids}-mode`}>{mode === 'styles' ? 'Same structure, different visual treatments.' : 'Different answers to the same problem.'}</span>
          </div>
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
                    onClick={retry}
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

/** Keep improving: how one design goes on in judged rounds (`panel/start` with `improve`). The run owns everything after. */
export type DesignImproveSetup = Readonly<{
  /** The design's name, as its tab shows it. */
  name: string;
  /** The engine that drew the design, as the Panel run accepted it. */
  drewWith?: unknown;
  /** The Session's own model, when its owner says which it is. */
  session?: Readonly<{ value?: string; label: string }>;
  readSessionEngine?(signal: AbortSignal): Promise<Readonly<{ engine: unknown; label?: string }> | undefined>;
  /** The Machine the models run on, when it is already loaded. */
  machine?: string;
  start(request: Readonly<{ engine: string; judge: string; rounds: number; engineLabels?: DesignPanelImproveEngineLabels }>): Promise<void>;
}>;

const IMPROVE_ROUNDS = [1, 2, 3, 5] as const;

/** A model's name and its model, as two weights in a field: "Gemini CLI · Gemini 3 Pro". */
function EngineName({ label }: Readonly<{ label: string }>) {
  const at = label.indexOf(' · ');
  return at < 0 ? <span className="v">{label}</span> : (
    <span className="v"><b>{label.slice(0, at)}</b><em> · {label.slice(at + 3)}</em></span>
  );
}

function EngineField({ label, help, engines, value, onPick, detail, machine }: Readonly<{
  label: string;
  /** Said under the field; nothing when the fact behind it isn't known. */
  help?: string;
  engines: readonly DesignPanelEngine[];
  value: string;
  onPick(value: string): void;
  detail(row: DesignPanelEngine): string | undefined;
  machine?: string;
}>) {
  const ids = useId();
  const chosen = engines.find((row) => row.value === value);
  return (
    <div className="dce-fld">
      <span className="dce-lbl" id={`${ids}-l`}>{label}</span>
      <DesignMenu
        label={machine ? `Models on ${machine}` : label}
        triggerLabel={`${label}: ${chosen?.label ?? 'Choose…'}`}
        role="menu"
        triggerClassName="dce-fbox"
        menuClassName="dce-libdest"
        trigger={<>{chosen ? <EngineName label={chosen.label} /> : <span className="v">Choose…</span>}<DesignIcon name="chevD" size={12} /></>}
      >
        {(close) => (
          <>
            {machine ? <div className="dce-sh" role="presentation">Models on {machine}</div> : null}
            {engines.map((row) => {
              const line = detail(row);
              return (
                <button key={row.value} type="button" role="menuitemradio" aria-checked={row.value === value} disabled={row.disabled}
                  className="dce-mi2" onClick={() => { close(); onPick(row.value); }}>
                  {line ? <span className="t dce-mit"><b>{row.label}</b><em>{line}</em></span> : <span className="t">{row.label}</span>}
                  {row.value === value ? <DesignIcon name="check" size={14} /> : null}
                </button>
              );
            })}
          </>
        )}
      </DesignMenu>
      {help ? <span className="dce-hint">{help}</span> : null}
    </div>
  );
}

/**
 * Keep improving (Design Lab r8 · improve · setup): which model redraws, which one reviews and at most how many rounds.
 * It opens on the model that drew the design and the Session's own model as the reviewer; the review decides when to
 * stop sooner, so the rounds are a ceiling, not a count.
 */
export function DesignImproveSheet({ setup, models, onClose }: Readonly<{
  setup: DesignImproveSetup;
  /** The models the card that opened this sheet already read: the sheet reads none of its own. */
  models: DesignPanelModels;
  onClose(): void;
}>) {
  const ids = useId();
  const { engines, retry } = models;
  const [picked, setEngine] = useState('');
  const [pickedJudge, setJudge] = useState('');
  const [rounds, setRounds] = useState<(typeof IMPROVE_ROUNDS)[number]>(3);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState<string>();
  const readSessionEngine = setup.readSessionEngine;
  const [sessionEngine, setSessionEngine] = useState<Awaited<ReturnType<NonNullable<DesignImproveSetup['readSessionEngine']>>> | null>(null);
  useEffect(() => {
    if (!readSessionEngine) return;
    const request = new AbortController();
    const settle = (engine: typeof sessionEngine) => {
      if (!request.signal.aborted) setSessionEngine(engine);
    };
    void readSessionEngine(request.signal).then(settle, () => settle(undefined));
    return () => request.abort();
  }, [readSessionEngine]);
  const failed = startFailed ?? models.failed;
  // Until the person picks, the sheet opens on the model that drew the design and the Session's own as the reviewer.
  const usable = engines?.filter((row) => !row.disabled) ?? [];
  const pick = (value?: string) => usable.find((row) => row.value === value)?.value ?? usable[0]?.value ?? '';
  const drew = engines ? designPanelEngineFor(engines, setup.drewWith) : undefined;
  const engine = picked || pick(drew?.value);
  const sessionRow = engines && sessionEngine ? designPanelEngineFor(engines, sessionEngine.engine) : undefined;
  const sessionValue = sessionRow?.value ?? setup.session?.value;
  const sessionLabel = sessionEngine?.label ?? sessionRow?.label ?? setup.session?.label;
  const judge = pickedJudge || pick(sessionValue);
  const detail = (row: DesignPanelEngine) => row.disabled ? row.description
    : row.value === drew?.value ? 'Drew this design' : row.value === sessionValue ? 'This session’s agent' : undefined;
  const ready = Boolean(engine && judge && !starting && (!readSessionEngine || sessionEngine !== null));
  const submit = () => {
    if (!ready) return;
    setStarting(true);
    setStartFailed(undefined);
    const improveLabel = usable.find(row => row.value === engine)?.label;
    const judgeLabel = usable.find(row => row.value === judge)?.label;
    const engineLabels = improveLabel && judgeLabel ? { improve: improveLabel, judge: judgeLabel } : undefined;
    setup.start({ engine, judge, rounds, engineLabels }).then(onClose, (error: unknown) => {
      setStarting(false);
      setStartFailed(error instanceof Error && error.message ? error.message : 'Keep improving could not be started.');
    });
  };
  const start = rounds === 1 ? 'Start 1 round' : `Start ${rounds} rounds`;
  return (
    <div className="dce-libmodal dce-improve" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`}
      onKeyDown={(event) => { if (event.key === 'Escape') onClose(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
      <form className="dce-libsave" onSubmit={(event) => { event.preventDefault(); submit(); }}>
        <div className="dce-libsave-head">
          <h2 id={`${ids}-title`}>Keep improving {setup.name}?</h2>
          <p>Each round redraws the best version so far, and the review compares the two. Every round stays in the card.</p>
          <button type="button" className="dce-ib" aria-label="Close" onClick={onClose}><DesignIcon name="x" /></button>
        </div>
        <div className="dce-libsave-body">
          {engines === null ? (
            <span className="dce-fbox quiet"><i className="dce-spin" />Reading the Session's models…</span>
          ) : engines.length ? (
            <>
              <EngineField label="Improve with" engines={engines} value={engine} onPick={setEngine} detail={detail} machine={setup.machine}
                help={!drew ? undefined : engine === drew.value ? 'Drew this design' : `Another model than the one that drew it (${drew.label})`} />
              <EngineField label="Review with" engines={engines} value={judge} onPick={setJudge} detail={detail} machine={setup.machine}
                help="Sees each round rendered and leaves its notes on the design" />
              <div className="dce-fld">
                <span className="dce-lbl">Rounds, at most</span>
                <Segmented name="Rounds, at most" value={String(rounds)} options={IMPROVE_ROUNDS.map((n) => [String(n), String(n)] as const)}
                  onPick={(value) => setRounds(Number(value) as (typeof IMPROVE_ROUNDS)[number])} describedBy={`${ids}-rounds`} />
                <span className="dce-hint" id={`${ids}-rounds`}>The review can stop sooner when it has nothing left to push.</span>
              </div>
            </>
          ) : !failed ? (
            <span className="dce-fbox quiet">No models are set up for this Session yet.</span>
          ) : null}
          {failed ? (
            <p className="dce-liberr" role="alert">
              {failed}
              {engines?.length === 0 ? <>{' '}<button type="button" className="dce-btn ghost" onClick={retry}>Retry</button></> : null}
            </p>
          ) : null}
        </div>
        <div className="dce-libsave-foot">
          {sessionLabel ? <span className="note">Your session stays on {sessionLabel}</span> : <span className="sp" />}
          <button type="button" className="dce-btn ghost" onClick={onClose}>Cancel</button>
          <button type="submit" className="dce-btn primary" disabled={!ready}>
            {starting ? <i className="dce-spin" /> : <DesignIcon name="improve" />}{start}
          </button>
        </div>
      </form>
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
.dce-fbox .v b{font-weight:var(--dce-medium)}
.dce-fbox .v em{font-style:normal;color:var(--dce-text2)}
.dce-improve .dce-seg button{flex:1}
.dce-improve .dce-libsave-foot .sp{flex:1}
@media (max-width:520px){
.dce-libmodal.dce-improve{place-items:end stretch;padding:0}
.dce-improve > .dce-libsave{width:100%;border-radius:20px 20px 0 0}
.dce-improve .dce-libsave-head{padding:20px 40px 4px}
.dce-improve .dce-libsave-head h2{font-size:22px;line-height:28px}
.dce-improve .dce-libsave-body{padding:16px 20px 8px}
.dce-improve .dce-libsave-foot{flex-direction:column;align-items:stretch;gap:8px;padding:12px 20px 20px}
.dce-improve .dce-libsave-foot .note{text-align:center}
.dce-improve .dce-libsave-foot .primary{order:1;justify-content:center;height:44px}
.dce-improve .dce-libsave-foot .ghost{order:2;justify-content:center;height:40px}
}
`;
