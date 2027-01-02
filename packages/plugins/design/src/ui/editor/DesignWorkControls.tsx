import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import type { JsonValue } from '@happier-dev/plugin-sdk';

import { DesignForm } from '../DesignForm.js';
import { DEFAULT_DESIGN_EXPLORATION_MODE, type DesignExplorationMode, type DesignPanelImproveEngineLabels } from '../../workflows/designPanelResults.js';


import {
  designAddedViewport,
  designEditedViewport,
  designPanelEngineChoices,
  designPanelEngineFor,
  designPanelEngineInput,
  isDesignPanelEngineReady,
  designToggledViewport,
  type DesignFormatRow,
  type DesignPanelEngine,
  type DesignPanelProject,
  type DesignViewportsChange,
  designPresetName,
} from '../designWorkIntents.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';
import { useDesignSheetOpener } from './designEditorParts.js';
import { Segmented } from './designEffectControls.js';
import { refusalText } from '../designMessages.js';
import { say, sayCount } from '../designText.js';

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
      engines: readonly JsonValue[];
      judge?: JsonValue;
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
        aria-label={say('plugins.design.ui.viewportName', 'Viewport name')}
        placeholder={say('plugins.design.ui.name2', 'Name')}
        value={name}
        autoComplete="off"
        onChange={(event) => setName(event.currentTarget.value)}
      />
      <input
        className="dce-fbox num"
        aria-label={say('plugins.design.ui.width', 'Width')}
        placeholder="W"
        inputMode="numeric"
        value={width}
        onChange={(event) => setWidth(event.currentTarget.value.trim())}
      />
      <span aria-hidden="true">×</span>
      <input
        className="dce-fbox num"
        aria-label={say('plugins.design.ui.height', 'Height')}
        placeholder="H"
        inputMode="numeric"
        value={height}
        onChange={(event) => setHeight(event.currentTarget.value.trim())}
      />
      {onCancel ? (
        <button type="button" className="dce-btn ghost" onClick={onCancel}>
          {say('plugins.design.ui.cancel', 'Cancel')}
        </button>
      ) : null}
      <button type="submit" className="dce-btn secondary" disabled={!valid}>
        {submit}
      </button>
    </DesignForm>
  );
}

/** The size's own shape, the longer side filling the box: the fastest way to tell a story from a link card. */
function FormatShape({ row }: { row: DesignFormatRow }) {
  const scale = 24 / Math.max(row.width, row.height);
  return (
    <span className={`dce-fmtshape${row.on ? ' on' : ''}`} aria-hidden="true">
      <i style={{ width: Math.round(row.width * scale), height: Math.round(row.height * scale) }} />
    </span>
  );
}

const sizeLabel = (row: DesignFormatRow) => `${row.width} × ${row.height}`;

/** Where each preset goes (`DESIGN_FRAME_PRESETS`), in the App language. */
const PRESET_USES: Readonly<Record<string, string>> = {
  'social-og-card': say('plugins.design.ui.linkCards', 'Link cards'),
  'social-landscape-post': say('plugins.design.ui.landscapePost', 'Landscape post'),
  'social-instagram-portrait': say('plugins.design.ui.feedPost', 'Feed post'),
  'social-story-reel': say('plugins.design.ui.fullScreenCover', 'Full-screen cover'),
  'social-carousel-square': say('plugins.design.ui.oneSlide', 'One slide'),
  'social-youtube-thumb': say('plugins.design.ui.videoCover', 'Video cover'),
};

/** The social presets as a checklist: shape, name, where it goes and its size. A size in use says why it stays. */
function DesignFormatChecklist({ viewports }: { viewports: DesignWorkViewports }) {
  const [refused, setRefused] = useState<string | null>(null);
  const on = viewports.rows.filter((row) => row.on);
  const kept = viewports.rows.find((row) => row.id === refused && row.kept);
  return (
    <>
      <div role="menu" aria-label={say('plugins.design.ui.presets', 'Presets')} className="dce-fmtlist">
        {viewports.rows.filter((row) => !row.custom).map((row) => (
          <button
            key={row.id}
            type="button"
            role="menuitemcheckbox"
            aria-checked={row.on}
            aria-label={`${designPresetName(row)} · ${sizeLabel(row)}`}
            aria-disabled={row.kept || undefined}
            className="dce-fmtrow"
            onClick={() => {
              setRefused(row.kept ? row.id : null);
              if (!row.kept) viewports.onUpdate(designToggledViewport(row.id));
            }}
          >
            <FormatShape row={row} />
            <span className="x">
              <b>{designPresetName(row)}</b>
              <span>{PRESET_USES[row.id] ?? row.use} · <span className="num">{sizeLabel(row)}</span></span>
            </span>
            <span className={`dce-fmtcheck${row.on ? ' on' : ''}`} aria-hidden="true">
              {row.on ? <DesignIcon name="check" size={12} /> : null}
            </span>
          </button>
        ))}
      </div>
      <p className="dce-fmtnote" role="status">
        {kept
          ? on.length === 1 ? say('plugins.design.ui.keepAtLeastOneFormat', 'Keep at least one format.') : say('plugins.design.ui.aFrameIsDrawnOnly', 'A frame is drawn only in {name}, so it stays.', { name: designPresetName(kept) })
          : ''}
      </p>
    </>
  );
}

/** How many sizes the Work comes in, as the frame bar and the sheet say it. */
function designFormatCount(viewports: DesignWorkViewports): string {
  const count = viewports.rows.filter((row) => row.on).length;
  return sayCount(count, ['plugins.design.ui.1Format', '1 format'], ['plugins.design.ui.formats2', '{count} formats']);
}

/** The list's width, which the canvas keeps its frames clear of while it is open. */
export const DESIGN_FORMATS_POPOVER_WIDTH = 340;

/** Social formats (Design Lab `social-formats`): one template, each size it goes out in. The popover's body. */
function DesignSocialFormats({ viewports, onOpenChange }: { viewports: DesignWorkViewports; onOpenChange(open: boolean): void }) {
  useEffect(() => {
    onOpenChange(true);
    return () => onOpenChange(false);
  }, [onOpenChange]);
  return (
    <div className="dce-fmts">
      <div className="dce-fmthead">
        <b>{say('plugins.design.ui.socialFormats', 'Social formats')}</b>
        <span>{say('plugins.design.ui.oneTemplateEverySizePick', 'One template, every size. Pick where this goes.')}</span>
      </div>
      <DesignFormatChecklist viewports={viewports} />
      <div className="dce-fmtfoot">
        <DesignIcon name="link" size={14} />
        <span>{say('plugins.design.ui.anEditToTheDesign', 'An edit to the design reaches every size.')}</span>
      </div>
    </div>
  );
}

/** The canvas's frame bar: how many sizes a social Work comes in, and the list that changes them. */
export function DesignFrameBar({ viewports, right, onOpenChange }: {
  viewports: DesignWorkViewports;
  right: number;
  /** While the list is open the canvas fits its frames beside it, so a format turned on is seen. */
  onOpenChange(open: boolean): void;
}) {
  return (
    <div className="dce-flt dce-framebar" role="group" aria-label={say('plugins.design.ui.formats', 'Formats')} style={{ right: right + 12 }}>
      <span className="n">{designFormatCount(viewports)}</span>
      <DesignMenu
        label={say('plugins.design.ui.socialFormats', 'Social formats')}
        role="dialog"
        align="end"
        triggerClassName="dce-btn ghost"
        menuClassName="dce-socialmenu"
        trigger={<><DesignIcon name="viewport" />{say('plugins.design.ui.socialFormats2', 'Social formats…')}</>}
      >
        {() => <DesignSocialFormats viewports={viewports} onOpenChange={onOpenChange} />}
      </DesignMenu>
    </div>
  );
}

/** The bar is for a Work that goes out in social sizes; every other Work keeps its sizes in the Work menu. */
export function designSocialViewports(viewports: DesignWorkViewports | undefined, linkedFrame: boolean): DesignWorkViewports | undefined {
  // Frames pinned to one size each don't follow the list, so a bar over them would switch nothing on the canvas.
  return linkedFrame && viewports?.rows.some((row) => row.on && !row.custom) ? viewports : undefined;
}

/** Presets on or off, the Work's own sizes renamed, resized or deleted, and a new size added; one write each. */
export function DesignViewportsPage({
  viewports,
  onBack,
}: {
  viewports: DesignWorkViewports;
  /** Absent in the phone sheet, which has its own way out. */
  onBack?(): void;
}) {
  const [editing, setEditing] = useState<string | null>(null);
  const custom = viewports.rows.filter((row) => row.custom);
  return (
    <div className="dce-vppage">
      <div className="dce-vphead">
        {onBack ? (
          <button
            type="button"
            className="dce-ib"
            aria-label={say('plugins.design.ui.back', 'Back')}
            onClick={onBack}
          >
            <DesignIcon name="back" />
          </button>
        ) : null}
        <span className="x">
          <b>{say('plugins.design.ui.viewports', 'Viewports')}</b>
          <span>{say('plugins.design.ui.everyFrameComesInThese', 'Every frame comes in these sizes')}</span>
        </span>
        <em>{designFormatCount(viewports)}</em>
      </div>
      <div className="h">{say('plugins.design.ui.socialFormats', 'Social formats')}</div>
      <DesignFormatChecklist viewports={viewports} />
      <div className="h">{say('plugins.design.ui.custom', 'Custom')}</div>
      <div className="dce-workprojects" role="list" aria-label={say('plugins.design.ui.customSizes', 'Custom sizes')}>
        {custom.map((row) =>
          editing === row.id ? (
            <SizeForm
              key={row.id}
              label={say('plugins.design.ui.edit', 'Edit {name}', { name: row.name })}
              submit={say('plugins.design.ui.save', 'Save')}
              initial={row}
              onCancel={() => setEditing(null)}
              onSubmit={(size) => {
                viewports.onUpdate(designEditedViewport(row.id, size));
                setEditing(null);
              }}
            />
          ) : (
            <div key={row.id} role="listitem" className="dce-mi2 dce-vprow">
              <FormatShape row={row} />
              <span className="t">{row.name}</span>
              <span className="c num">{sizeLabel(row)}</span>
              <button
                type="button"
                className="dce-ib"
                aria-label={say('plugins.design.ui.edit', 'Edit {name}', { name: row.name })}
                onClick={() => setEditing(row.id)}
              >
                <DesignIcon name="pen" size={14} />
              </button>
              <button
                type="button"
                className="dce-ib"
                aria-label={say('plugins.design.ui.delete2', 'Delete {name}', { name: row.name })}
                disabled={row.kept}
                title={
                  row.kept
                    ? say('plugins.design.ui.aFrameIsDrawnIn', 'A frame is drawn in this size, so it stays.')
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
        label={say('plugins.design.ui.addASize', 'Add a size')}
        submit={say('plugins.design.ui.add', 'Add')}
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
      async (error: unknown) => {
        const message = await refusalText(error, say('plugins.design.ui.theModelsForThisPlacement', 'The models for this placement could not be listed.'));
        if (request.signal.aborted) return;
        setEngines([]);
        setFailed(message);
      },
    );
    return () => request.abort();
  }, [listEngines, attempt, project]);
  return { engines, failed, setFailed, retry: () => setAttempt((n) => n + 1) };
}

/** The rows of a model list, in Start a Design panel and in Keep improving: the choices, then quietly what can't be chosen. */
function EngineRows({ engines, role, isOn, onPick, detail }: Readonly<{
  engines: readonly DesignPanelEngine[];
  role: 'checkbox' | 'menuitemradio';
  isOn(row: DesignPanelEngine): boolean;
  onPick(row: DesignPanelEngine): void;
  detail(row: DesignPanelEngine): string | undefined;
}>) {
  const ids = useId();
  const { usable, alone, shared } = designPanelEngineChoices(engines);
  const draw = (row: DesignPanelEngine, line?: string) => {
    const on = isOn(row);
    return (
      <button key={row.value} type="button" role={role} aria-checked={on} disabled={row.disabled}
        className={`dce-mi2${on ? ' on' : ''}`} onClick={() => onPick(row)}>
        {line ? <span className="t dce-mit"><b>{row.label}</b><em>{line}</em></span> : <span className="t">{row.label}</span>}
        {on ? <DesignIcon name="check" size={14} /> : null}
      </button>
    );
  };
  return (
    <div className="dce-engines" role="presentation">
      {[...usable, ...alone].map((row) => draw(row, detail(row)))}
      {shared.map(({ reason, rows }, at) => (
        <div key={reason} className="dce-engines-off" role="group" aria-labelledby={`${ids}-${at}`}>
          <span className="dce-hint" id={`${ids}-${at}`}>{reason}</span>
          <div role="presentation">{rows.map((row) => draw(row))}</div>
        </div>
      ))}
    </div>
  );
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
      : rows.filter(isDesignPanelEngineReady).slice(0, 3).map((row) => row.value));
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
      const message = await refusalText(error, say('plugins.design.ui.theRunPlacementCouldNot', 'The Run placement could not be selected.'));
      if (!request.signal.aborted) setFailed(message);
    } finally {
      placementRequest.current = null;
    }
  }
  const frame = panel.frames.find((candidate) => candidate.frameId === frameId);
  const judgeLabel =
    engines?.find((row) => row.value === judge)?.label ?? say('plugins.design.ui.noJudge', 'No judge');
  const ready = Boolean(brief.trim() && frame && engines?.length && chosen.length && !starting && (!panel.choosePlacement || project));
  const submit = () => {
    if (!ready) return;
    setStarting(true);
    setFailed(undefined);
    panel
      .start({ brief, mode, frameId, engines: chosen.map((value) => designPanelEngineInput(engines ?? [], value)),
        ...(judge ? { judge: designPanelEngineInput(engines ?? [], judge) } : {}), ...(project ? { project } : {}) })
      .then(onClose, async (error: unknown) => {
        const message = await refusalText(error, say('plugins.design.ui.theDesignPanelCouldNot', 'The Design panel could not be started.'));
        setStarting(false);
        setFailed(message);
      });
  };
  const where = panel.choosePlacement
    ? project ? say('plugins.design.ui.in', 'in {place}', { place: project.directory }) : say('plugins.design.ui.inANewSession', 'in a new Session')
    : panel.sessionTitle ? say('plugins.design.ui.in', 'in {place}', { place: panel.sessionTitle }) : say('plugins.design.ui.inThisSession', 'in this Session');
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
          <h2 id={`${ids}-title`}>{say('plugins.design.ui.startADesignPanel', 'Start a Design panel')}</h2>
          <p>
            {say('plugins.design.ui.severalModelsEachDesignA', 'Several models each design a variant of {frame} {where}. A judge can leave feedback.', { frame: frame?.title ?? say('plugins.design.ui.thisFrame', 'this frame'), where })}
          </p>
          <button
            type="button"
            className="dce-ib"
            aria-label={say('plugins.design.ui.close', 'Close')}
            onClick={onClose}
          >
            <DesignIcon name="x" />
          </button>
        </div>
        <div className="dce-libsave-body">
          <label className="dce-fld">
            <span className="dce-lbl">{say('plugins.design.text.brief', 'Brief')}</span>
            <textarea
              className="dce-fbox dce-brief"
              rows={3}
              value={brief}
              required
              autoFocus
              placeholder={say('plugins.design.ui.whatShouldTheVariantsTry', 'What should the variants try?')}
              onChange={(event) => setBrief(event.currentTarget.value)}
            />
          </label>
          <div className="dce-fld">
            <span className="dce-lbl">{say('plugins.design.ui.explore', 'Explore')}</span>
            <Segmented name={say('plugins.design.ui.explore', 'Explore')} value={mode} options={[['approaches', say('plugins.design.ui.approaches', 'Approaches')], ['styles', say('plugins.design.ui.styles', 'Styles')]]} onPick={setMode} describedBy={`${ids}-mode`} />
            <span className="dce-none" id={`${ids}-mode`}>{mode === 'styles' ? say('plugins.design.ui.sameStructureDifferentVisualTreatments', 'Same structure, different visual treatments.') : say('plugins.design.ui.differentAnswersToTheSame', 'Different answers to the same problem.')}</span>
          </div>
          {panel.frames.length > 1 ? (
            <div className="dce-fld">
              <span className="dce-lbl">{say('plugins.design.ui.frame', 'Frame')}</span>
              <DesignMenu
                label={say('plugins.design.ui.frame', 'Frame')}
                triggerLabel={say('plugins.design.ui.frame2', 'Frame: {Choose}', { Choose: frame?.title ?? say('plugins.design.ui.choose', 'Choose…') })}
                role="menu"
                triggerClassName="dce-fbox"
                menuClassName="dce-libdest"
                trigger={
                  <>
                    <span className="v">{frame?.title ?? say('plugins.design.ui.choose', 'Choose…')}</span>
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
            <button type="button" className="dce-btn ghost dce-placement" disabled={starting} onClick={() => void choosePlacement()}>
              {project ? say('plugins.design.ui.changePlacement', 'Change placement: {directory}', { directory: project.directory }) : say('plugins.design.ui.chooseWhereItRuns', 'Choose where it runs')}
            </button>
          ) : null}
          {!panel.choosePlacement || project ? <div className="dce-fld">
            <span className="dce-lbl dce-libcount">
              {say('plugins.design.ui.models', 'Models')}
              <span>
                {sayCount(chosen.length, ['plugins.design.ui.1Variant', '1 variant'], ['plugins.design.ui.variants', '{count} variants'])}
              </span>
            </span>
            {engines === null ? (
              <span className="dce-fbox quiet">
                <i className="dce-spin" />
                {say('plugins.design.ui.readingAvailableModels', 'Reading available models…')}
              </span>
            ) : engines.length ? (
              <div className="dce-libparams" role="group" aria-label={say('plugins.design.ui.models', 'Models')}>
                <EngineRows engines={engines} role="checkbox" isOn={(row) => chosen.includes(row.value)} detail={(row) => row.description}
                  onPick={({ value }) => setChosen((current) => current.includes(value)
                    ? current.filter((other) => other !== value) : [...current, value])} />
              </div>
            ) : !failed ? (
              <span className="dce-fbox quiet">
                {say('plugins.design.ui.noModelsAreSetUp', 'No models are set up for this placement yet.')}
              </span>
            ) : null}
          </div> : null}
          {engines?.length ? (
            <div className="dce-fld">
              <span className="dce-lbl">{say('plugins.design.ui.judge', 'Judge')}</span>
              <DesignMenu
                label={say('plugins.design.ui.judge', 'Judge')}
                triggerLabel={say('plugins.design.ui.judge2', 'Judge: {judgeLabel}', { judgeLabel })}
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
                    { value: NO_JUDGE, label: say('plugins.design.ui.noJudge', 'No judge') },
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
                    {say('plugins.design.ui.retry', 'Retry')}
                  </button>
                </>
              ) : null}
            </p>
          ) : null}
        </div>
        <div className="dce-libsave-foot">
          <span className="note">
            {panel.choosePlacement ? say('plugins.design.ui.designsAppearOnTheNewSessions', "The designs appear on the new Session's Board.") : say('plugins.design.ui.resultsLandOnTheSessions', "Results land on the Session's Design panel.")}
          </span>
          <button type="button" className="dce-btn ghost" onClick={onClose}>
            {say('plugins.design.ui.cancel', 'Cancel')}
          </button>
          <button type="submit" className="dce-btn primary" disabled={!ready}>
            {starting ? <i className="dce-spin" /> : null}{say('plugins.design.ui.startPanel', 'Start panel')}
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
  /** The Machine the models run on, when it is already loaded. */
  machine?: string;
  start(request: Readonly<{ engine: JsonValue; judge: JsonValue; rounds: number; engineLabels?: DesignPanelImproveEngineLabels }>): Promise<void>;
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
        label={machine ? say('plugins.design.ui.modelsOn', 'Models on {machine}', { machine }) : label}
        triggerLabel={`${label}: ${chosen?.label ?? say('plugins.design.ui.choose', 'Choose…')}`}
        role="menu"
        triggerClassName="dce-fbox"
        menuClassName="dce-libdest"
        trigger={<>{chosen ? <EngineName label={chosen.label} /> : <span className="v">{say('plugins.design.ui.choose', 'Choose…')}</span>}<DesignIcon name="chevD" size={12} /></>}
      >
        {(close) => (
          <>
            {machine ? <div className="dce-sh" role="presentation">{say('plugins.design.ui.modelsOn', 'Models on {machine}', { machine })}</div> : null}
            <EngineRows engines={engines} role="menuitemradio" isOn={(row) => row.value === value} detail={detail}
              onPick={(row) => { close(); onPick(row.value); }} />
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
  const dialog = useRef<HTMLDivElement>(null);
  useDesignSheetOpener(true);
  useEffect(() => { dialog.current?.focus({ preventScroll: true }); }, []);
  const { engines, retry } = models;
  const [picked, setEngine] = useState('');
  const [pickedJudge, setJudge] = useState('');
  const [rounds, setRounds] = useState<(typeof IMPROVE_ROUNDS)[number]>(3);
  const [starting, setStarting] = useState(false);
  const [startFailed, setStartFailed] = useState<string>();
  const failed = startFailed ?? models.failed;
  // Keep explicit picks while they are usable. During a reload, neither role has a current model.
  const usable = engines?.filter((row) => !row.disabled) ?? [];
  const retryModels = engines !== null && usable.length === 0
    ? <button type="button" className="dce-btn ghost" onClick={retry}>{say('plugins.design.ui.retry', 'Retry')}</button> : null;
  const findUsable = (value?: string) => usable.find((row) => row.value === value);
  const fallback = usable.find(isDesignPanelEngineReady) ?? usable[0];
  const drew = engines ? designPanelEngineFor(engines, setup.drewWith) : undefined;
  const sessionRow = engines?.find((row) => row.session);
  const engine = findUsable(picked) ?? findUsable(drew?.value ?? sessionRow?.value) ?? fallback;
  const judge = findUsable(pickedJudge) ?? findUsable(sessionRow?.value) ?? fallback;
  const detail = (row: DesignPanelEngine) => row.description ? row.description
    : row.value === drew?.value ? say('plugins.design.ui.drewThisDesign', 'Drew this design') : row.session ? say('plugins.design.ui.thisSessionsAgent', 'This session’s agent') : undefined;
  const ready = engine && judge && !starting;
  const submit = () => {
    if (!ready) return;
    setStarting(true);
    setStartFailed(undefined);
    setup.start({
      engine: designPanelEngineInput(usable, engine.value),
      judge: designPanelEngineInput(usable, judge.value),
      rounds,
      engineLabels: { improve: engine.label, judge: judge.label },
    }).then(onClose, async (error: unknown) => {
      const message = await refusalText(error, say('plugins.design.ui.keepImprovingCouldNotBe', 'Keep improving could not be started.'));
      setStarting(false);
      setStartFailed(message);
    });
  };
  const dismiss = () => { if (!starting) onClose(); };
  const start = sayCount(rounds, ['plugins.design.ui.start1Round', 'Start 1 round'], ['plugins.design.ui.startRounds', 'Start {count} rounds']);
  return (
    <div ref={dialog} tabIndex={-1} className="dce-libmodal dce-improve" role="dialog" aria-modal="true" aria-labelledby={`${ids}-title`}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        dismiss();
      }}
      onClick={(event) => { if (event.target === event.currentTarget) dismiss(); }}>
      <DesignForm className="dce-libsave" onSubmit={submit}>
        <div className="dce-libsave-head">
          <h2 id={`${ids}-title`}>{say('plugins.design.ui.keepImproving2', 'Keep improving {name}?', { name: setup.name })}</h2>
          <p>{say('plugins.design.ui.eachRoundRedrawsTheBest', 'Each round redraws the best version so far, and the review compares the two. Every round stays in the card.')}</p>
          <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} disabled={starting} onClick={dismiss}><DesignIcon name="x" /></button>
        </div>
        <div className="dce-libsave-body">
          {engines === null ? (
            <span className="dce-fbox quiet"><i className="dce-spin" />{say('plugins.design.ui.readingTheSessionsModels', "Reading the Session's models…")}</span>
          ) : engines.length ? (
            <>
              <EngineField label={say('plugins.design.text.improveWith', 'Improve with')} engines={engines} value={engine?.value ?? ''} onPick={setEngine} detail={detail} machine={setup.machine}
                help={!drew ? undefined : engine?.value === drew.value ? say('plugins.design.ui.drewThisDesign', 'Drew this design') : say('plugins.design.ui.anotherModelThanTheOne', 'Another model than the one that drew it ({label})', { label: drew.label })} />
              <EngineField label={say('plugins.design.text.reviewWith', 'Review with')} engines={engines} value={judge?.value ?? ''} onPick={setJudge} detail={detail} machine={setup.machine}
                help={say('plugins.design.ui.seesEachRoundRenderedAnd', 'Sees each round rendered and leaves its notes on the design')} />
              <div className="dce-fld">
                <span className="dce-lbl">{say('plugins.design.text.roundsAtMost', 'Rounds, at most')}</span>
                <Segmented name={say('plugins.design.text.roundsAtMost', 'Rounds, at most')} value={String(rounds)} options={IMPROVE_ROUNDS.map((n) => [String(n), String(n)] as const)}
                  onPick={(value) => setRounds(Number(value) as (typeof IMPROVE_ROUNDS)[number])} describedBy={`${ids}-rounds`} />
                <span className="dce-hint" id={`${ids}-rounds`}>{say('plugins.design.ui.theReviewCanStopSooner', 'The review can stop sooner when it has nothing left to push.')}</span>
              </div>
            </>
          ) : !failed ? (
            <span className="dce-fbox quiet">{say('plugins.design.ui.noModelsAreSetUpFor', 'No models are set up for this Session yet.')}</span>
          ) : null}
          {failed ? (
            <p className="dce-liberr" role="alert">
              {failed}
              {retryModels ? <>{' '}{retryModels}</> : null}
            </p>
          ) : retryModels}
        </div>
        <div className="dce-libsave-foot">
          {sessionRow ? <span className="note">{say('plugins.design.ui.yourSessionStaysOn', 'Your session stays on {label}', { label: sessionRow.label })}</span> : <span className="sp" />}
          <button type="button" className="dce-btn ghost" disabled={starting} onClick={dismiss}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
          <button type="submit" className="dce-btn primary" disabled={!ready}>
            {starting ? <i className="dce-spin" /> : <DesignIcon name="improve" />}{start}
          </button>
        </div>
      </DesignForm>
    </div>
  );
}

/** Viewports page and the Design panel sheet reuse the Studio menu and flow-sheet metrics; only their rows are new. */
export const DESIGN_WORK_CONTROLS_CSS = `
.dce-workmenu:has(.dce-vppage){width:360px;max-height:min(640px,calc(100vh - 80px));overflow:auto}
.dce-vphead{display:flex;align-items:center;gap:6px;padding:0 4px 6px}
.dce-vphead .x{display:flex;flex-direction:column;flex:1;min-width:0}
.dce-vphead em{flex:none;align-self:flex-start;font-style:normal;color:var(--dce-text3);font-size:var(--dce-meta-size);line-height:var(--dce-label-line);font-variant-numeric:tabular-nums}
.dce-vprow{height:36px}
.dce-vppage .num,.dce-fmts .num{font-variant-numeric:tabular-nums}
.dce-framebar{top:12px;height:40px;border-radius:20px;display:flex;align-items:center;padding:0 4px 0 14px;gap:6px}
.dce-framebar .n{color:var(--dce-text3);font-size:var(--dce-label-size);white-space:nowrap;font-variant-numeric:tabular-nums}
.dce-framebar .dce-btn{height:32px;border-radius:16px}
.dce-framebar .dce-btn[aria-expanded=true]{background:var(--dce-row-sel)}
.dce-socialmenu{width:${DESIGN_FORMATS_POPOVER_WIDTH}px;margin:8px -4px 0 0;padding:0;border-radius:16px}
.dce-fmthead{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 8px;padding:14px 16px 8px}
.dce-fmthead b{flex:1;font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dce-fmthead span{flex-basis:100%;color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-fmtlist{display:flex;flex-direction:column}
.dce-fmts .dce-fmtlist{padding:0 6px}
.dce-fmtrow{display:flex;align-items:center;gap:12px;min-height:48px;padding:4px 10px;border-radius:10px;text-align:left}
.dce-fmtrow:hover{background:var(--dce-row-sel)}
.dce-fmtrow:focus-visible{outline:var(--dce-focus-w) solid var(--dce-sel);outline-offset:-2px}
.dce-fmtrow .x{display:flex;flex-direction:column;flex:1;min-width:0}
.dce-fmtrow .x b{font-size:var(--dce-body-size);line-height:var(--dce-body-line);font-weight:var(--dce-semi)}
.dce-fmtrow .x > span{color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-fmtshape{width:24px;height:24px;display:grid;place-items:center;flex:none}
.dce-fmtshape i{box-sizing:border-box;border:1.5px solid var(--dce-text3);border-radius:3px}
.dce-fmtshape.on i{border-color:var(--dce-text);background:color-mix(in srgb,var(--dce-text) 10%,transparent)}
.dce-fmtcheck{width:18px;height:18px;border-radius:5px;display:grid;place-items:center;flex:none;box-sizing:border-box;border:1.5px solid color-mix(in srgb,var(--dce-text) 28%,transparent)}
.dce-fmtcheck.on{border-color:transparent;background:var(--dce-accent)}
.dce-fmtcheck svg{color:var(--dce-on-accent)}
.dce-fmtrow[aria-disabled=true] .dce-fmtcheck{opacity:.45}
.dce-fmtnote{margin:0;padding:4px 16px 8px;color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-fmtnote:empty{padding:0}
.dce-vppage .dce-fmtnote{padding-inline:10px}
.dce-fmtfoot{display:flex;gap:8px;margin-top:6px;padding:10px 16px 12px;border-top:1px solid var(--dce-divider);color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dce-fmtfoot svg{color:var(--dce-text3);flex:none}
.dce-sheet .dce-vppage{overflow:auto;padding-bottom:calc(16px + env(safe-area-inset-bottom,0px))}
.dce-sheet .dce-vppage .h{padding:10px 4px 4px;font-size:var(--dce-meta-size);color:var(--dce-text3);font-weight:var(--dce-medium)}
.dce-sheet .dce-vphead .x b{font-size:17px;line-height:22px}
.dce-sheet .dce-vphead em{line-height:22px;font-size:var(--dce-label-size)}
.dce-sheet .dce-fmtrow{min-height:56px;padding-inline:4px}
.dce-sheet .dce-vprow{height:44px;padding-inline:4px 0}
.dce-sheet .dce-vprow .dce-ib{width:44px;height:44px}
.dce-sheet .dce-vpform .dce-fbox,.dce-sheet .dce-vpform .dce-btn{height:44px}
.dce-sheet .dce-vpform .dce-fbox{font-size:16px}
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
/* a model list: the choices as rows, then the models that share one reason as names under it, quiet and compact */
.dce-engines{display:flex;flex-direction:column;gap:1px}
.dce-engines .dce-mit :is(b,em){white-space:normal;overflow-wrap:anywhere}
/* quiet but readable: the name steps back, its reason keeps the reading grey */
.dce-engines .dce-mi2:disabled{opacity:1;color:var(--dce-text3)}
.dce-engines .dce-mi2:disabled em{color:var(--dce-text2)}
.dce-engines-off{display:flex;flex-direction:column;gap:2px;margin-top:8px;padding-top:10px;border-top:1px solid var(--dce-divider)}
.dce-engines-off .dce-hint{padding-inline:10px}
.dce-engines-off > div{display:flex;flex-wrap:wrap}
.dce-engines-off .dce-mi2{min-height:0;max-width:100%;height:24px}
.dce-improve .dce-seg button{flex:1}
.dce-improve .dce-libsave-foot .sp{flex:1}
.dce-btn.dce-placement{height:auto;min-height:36px;max-width:100%;padding-block:8px;white-space:normal;overflow-wrap:anywhere;text-align:start;justify-content:flex-start}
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
