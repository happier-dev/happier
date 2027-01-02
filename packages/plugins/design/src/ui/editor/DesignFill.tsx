/**
 * Fill: a parameterised Work as a form. Single fills one row and previews every format with it; Bulk takes rows from a
 * CSV or JSON file, previews one slide per row and refuses a row the way `template/apply` will. Both preview through
 * `applyDesignParameters` (the owner `template/apply` runs), so what is drawn is what Create makes.
 */
import {
  useDeferredValue,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { designFormatRows, designPresetName, type DesignCaptureAltScene } from '../designWorkIntents.js';
import { encodeBase64 } from '@happier-dev/plugin-sdk/protocol';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { DesignBulkOutputRow as DesignBulkRowOutcome } from '../../actions/designRepoContracts.js';
import { errorMessage, refusalText, readableDesignMessage } from '../designMessages.js';

import {
  applyDesignParameters,
  designFillParameters,
  projectDesignFill,
  fillDesignFrames,
  designParameterDefaultValue as defaultOf,
  type DesignParameterBatchInput,
  type DesignParameterMedia,
} from '../../artifacts/designParameters.js';
import { isDesignColorValue, isDesignParameterRangeValue } from '../../artifacts/designParameterSchema.js';
import { DESIGN_RASTER_MIME_TYPES } from '../../artifacts/designMediaImport.js';
import type {
  DesignLayerEditV1,
  DesignParameterV1,
  DesignWorkV1,
} from '../../artifacts/designWorkV1.js';
import { rasterizeMountedDesignFrame } from '../../render/mountedDesignRender.js';
import { resolveDesignRenderScene } from '../../render/resolveDesignRenderScene.js';
import { designPngArchive, saveDesignFile } from './designDownload.js';
import type { DesignFontFace } from '../../render/renderDesignFrame.js';
import { DesignFramePreview, designImageResolver } from '../designPanelCard.js';
import {
  designBulkMapping,
  designBulkRow,
  parseDesignBulkRows,
  type DesignBulkMapping,
  type DesignBulkRecord,
  type DesignBulkRow,
  type DesignParameterValue,
  type DesignBulkSource,
} from './designBulkRows.js';
import { DesignColorWell } from './designColorControls.js';
import { DesignLiveRange, DesignSheet, DesignTouchTopBar } from './designEditorParts.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DesignSwitch, Segmented } from './designEffectControls.js';
import { Field } from './designField.js';
import { DesignIcon } from './designIcons.js';
import { DesignExport, DesignExportMenu, type DesignRenderExports } from './DesignExport.js';
import { DesignMenu } from './DesignMenu.js';
import { useDesignRowWindow } from './designRowWindow.js';
import { designFramePlacements, designFrameViewports, type DesignViewport } from './designWorkProjection.js';
import { say, sayCount, inSentence } from '../designText.js';

/** One `template/apply` call: the new Work's title, its rows and, for Bulk, the one format each row becomes. */
export type DesignFillCreateRequest = Readonly<{
  title: string;
  rows: readonly DesignBulkRow[];
  frameIds?: readonly string[];
  viewportId?: string;
  output?: 'per-row';
  destination?: DesignParameterBatchInput['destination'];
}>;
export type DesignFilledFormat = Readonly<{
  target: Readonly<{ frameId: string; frameRevision: number; viewportId: string; modeId?: string }>;
  scene: DesignCaptureAltScene;
}>;
type DesignFillBatch = Readonly<{
  outcomes: readonly DesignBulkRowOutcome[];
  work: DesignWorkV1;
  media: DesignParameterMedia | undefined;
  fonts: readonly DesignFontFace[] | undefined;
  filledExports: DesignFillControls['filledExports'];
  retry(request: DesignFillCreateRequest): Promise<readonly DesignBulkRowOutcome[] | void>;
}>;
/** What the mount gives Fill: the Work's packaged media (images the parameters point at) and Create. */
export type DesignFillControls = Readonly<{
  draft: DesignFillDraft;
  media?: DesignParameterMedia;
  canCreatePerRow?: boolean;
  onAddFormat?(frameId: string, viewport: DesignWorkV1['viewports'][number]): Promise<void>;
  onSendToSocial?(source: DesignWorkV1, formats: readonly DesignFilledFormat[], values: DesignBulkRow['values']): Promise<void>;
  onAskAgent?(frameId: string): void;
  /** What the Export panel reads for these values; `frameIds` are the filled frames, all of them when left out. */
  filledExports(values: DesignBulkRow['values'], frameIds?: readonly string[]): FilledExports;
  onCreate(request: DesignFillCreateRequest): Promise<DesignFillBatch | void>;
}>;

type FilledExports = Readonly<{
  renderExports: DesignRenderExports;
  presentFailure(error: unknown): Promise<string | undefined>;
}> & Pick<Parameters<typeof DesignExport>[0], 'readCode'>;

type AppliedFrame = Readonly<{ sourceFrameId: string; frameId: string }>;
type Applied =
  | Readonly<{
      ok: true;
      work: DesignWorkV1;
      media?: DesignParameterMedia;
      frames: readonly AppliedFrame[];
    }>
  | Readonly<{ ok: false; key: string; reason: string }>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

/** What to do about a value the owner refused, in the person's words. Nothing if the value itself is fine. */
function rowValueAdvice(work: DesignWorkV1, row: DesignBulkRow, key: string): string | undefined {
  const parameter = work.parameters?.find(candidate => candidate.key === key);
  if (!parameter) return undefined;
  const value = Object.hasOwn(row.values, key) ? row.values[key] : defaultOf(parameter);
  if (parameter.kind === 'image') return say('plugins.design.ui.chooseAPngJpegWebpOr', 'Choose a PNG, JPEG, WebP, or GIF image.');
  if (value === undefined || (typeof value === 'string' && !value.trim())) return say('plugins.design.ui.fillInThisField', 'Fill in this field.');
  if (parameter.kind === 'range' && !(typeof value === 'number' && isDesignParameterRangeValue(parameter, value))) {
    const { min, max, step } = parameter;
    return step === undefined ? say('plugins.design.ui.enterANumberFromTo', 'Enter a number from {min} to {max}.', { min, max })
      : say('plugins.design.ui.enterANumberFromToInSteps', 'Enter a number from {min} to {max}, in steps of {step}.', { min, max, step });
  }
  if (parameter.kind === 'color' && !(typeof value === 'string' && isDesignColorValue(value))) {
    return say('plugins.design.ui.enterAColorLike', 'Enter a color, like #1A73E8.');
  }
  if (parameter.kind === 'mode' || (parameter.kind === 'enum' && !parameter.options.some(option => option === value))) {
    return say('plugins.design.ui.chooseOneOfTheOptions', 'Choose one of the options.');
  }
  if (parameter.kind === 'boolean' && typeof value !== 'boolean') return say('plugins.design.ui.enterTrueOrFalse', 'Enter true or false.');
  return undefined;
}

/** One row through the owner; its refusal carries the parameter, and this says what to do about it. */
function applyRow(
  work: DesignWorkV1,
  media: DesignParameterMedia | undefined,
  row: DesignBulkRow,
  frameIds?: readonly string[],
): Applied {
  try {
    const [result] = applyDesignParameters(work, media, {
      rows: [row],
      ...(frameIds ? { frameIds: [...frameIds] } : {}),
    });
    return {
      ok: true,
      work: result!.work,
      ...(result!.media ? { media: result!.media } : {}),
      frames: result!.frames,
    };
  } catch (error) {
    if (
      isPluginError(error) &&
      error.code === 'design_template_invalid_values' &&
      isRecord(error.details)
    ) {
      const key = typeof error.details.key === 'string' ? error.details.key : '';
      return {
        ok: false,
        key,
        reason: rowValueAdvice(work, row, key) ?? say('plugins.design.ui.thisRowCannotBeApplied', 'This row cannot be applied.'),
      };
    }
    return {
      ok: false,
      key: '',
      reason:
        errorMessage(error, say('plugins.design.ui.thisRowCannotBeApplied', 'This row cannot be applied.')),
    };
  }
}

/**
 * What a row the owner refused looks like: its own values, with a required text it left blank drawn empty. The
 * template's words there would read as the row's. A row refused for anything else has no such picture.
 */
function applyBlankRow(work: DesignWorkV1, media: DesignParameterMedia | undefined, row: DesignBulkRow, frameId: string) {
  const parameters = work.parameters?.map(parameter => parameter.kind === 'text' && parameter.required
    ? { ...parameter, required: false } : parameter);
  const applied = applyRow({ ...work, parameters }, media, row, [frameId]);
  return applied.ok ? applied : null;
}

const sourceFrames = (work: DesignWorkV1): readonly AppliedFrame[] =>
  Object.keys(work.frames).map((frameId) => ({
    sourceFrameId: frameId,
    frameId,
  }));

function fillPlacements(work: DesignWorkV1, frames: readonly AppliedFrame[]) {
  return frames.flatMap(frame => designFrameViewports(work, frame.sourceFrameId)
    .map(viewport => ({ ...frame, viewport, key: JSON.stringify([frame.sourceFrameId, viewport.id]) })));
}

type FillPlacement = ReturnType<typeof fillPlacements>[number];

/** A text value for the new Work's title: the row's first non-empty text parameter. */
function rowTitle(
  parameters: readonly DesignParameterV1[],
  values: Readonly<Record<string, DesignParameterValue>>,
  start: ReturnType<typeof projectDesignFill>['values'],
) {
  for (const parameter of parameters) {
    if (parameter.kind !== 'text') continue;
    const value = values[parameter.key] ?? start.get(parameter.key);
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

/* ───────── previews ───────── */

function FramePreview(props: {
  applied: Readonly<{ work: DesignWorkV1; media?: DesignParameterMedia }>;
  media?: DesignParameterMedia | undefined;
  frameId: string;
  viewport: DesignViewport;
  modeId: string | null;
  width: number;
  resolveAsset?: (assetId: string) => string | null;
  fonts?: readonly DesignFontFace[];
}) {
  const { viewport, applied, media, resolveAsset } = props;
  const appliedMedia = applied.media;
  const resolvePreviewAsset = useMemo(
    () => appliedMedia && appliedMedia !== media ? designImageResolver(() => appliedMedia.assets) : resolveAsset,
    [appliedMedia, media, resolveAsset],
  );
  const height = Math.round((props.width * viewport.height) / viewport.width);
  return (
    <div className="dcf-frb" style={{ width: props.width, height }}>
      <DesignFramePreview
        work={props.applied.work}
        frameId={props.frameId}
        viewportId={viewport.id}
        modeId={
          props.applied.work.frames[props.frameId]?.modeId ?? props.modeId
        }
        height={height}
        {...(resolvePreviewAsset ? { resolveAsset: resolvePreviewAsset } : {})}
        {...(props.fonts ? { fonts: props.fonts } : {})}
      />
    </div>
  );
}

/** The design Fill shows, in the Export panel of the Studio. In Bulk it is the selected row's one format. */
function FilledExport({ work, media, values, frameId, viewportId, oneFrame, filledExports, modeId, resolveAsset, fonts, copyText }: {
  work: DesignWorkV1;
  media: DesignParameterMedia | undefined;
  values: DesignBulkRow['values'];
  frameId: string;
  viewportId: string;
  oneFrame: boolean;
  copyText?: ((text: string) => Promise<void>) | undefined;
  filledExports: DesignFillControls['filledExports'];
  modeId: string | null;
  resolveAsset?: ((assetId: string) => string | null) | undefined;
  fonts?: readonly DesignFontFace[] | undefined;
}) {
  const filled = useMemo(() => {
    const result = fillDesignFrames(work, media, values, oneFrame ? [frameId] : undefined);
    if (!oneFrame) return result;
    return { ...result, work: { ...result.work, roots: [frameId],
      nodes: { [frameId]: result.work.nodes[frameId]! }, frames: { [frameId]: result.work.frames[frameId]! } } };
  }, [work, media, values, oneFrame, frameId]);
  const exports = useMemo(() => filledExports(values, oneFrame ? [frameId] : undefined),
    [filledExports, values, oneFrame, frameId]);
  const filledAsset = useMemo(() => filled.media && filled.media !== media ? designImageResolver(() => filled.media!.assets) : resolveAsset,
    [filled, media, resolveAsset]);
  const placement = filled.work.roots.flatMap(page => designFramePlacements(filled.work, page))
    .find(candidate => candidate.frameId === frameId && candidate.viewport.id === viewportId);
  return placement ? (
    <DesignExport work={filled.work} placement={placement} modeForFrame={saved => saved ?? modeId ?? work.themeModes[0]?.id}
      readCode={exports.readCode} copyText={copyText} presentFailure={exports.presentFailure} renderExports={exports.renderExports}
      filledPreview sourceNote={say('plugins.design.ui.withYourFillValues', 'With your Fill values')}
      {...(filled.media ? { rasterMedia: filled.media } : {})}
      {...(filledAsset ? { resolveAsset: filledAsset } : {})} {...(fonts ? { fonts } : {})} />
  ) : null;
}

/** The slide of a row the owner refused, drawn only while the strip shows it. */
function RefusedRowPreview({ work, media, row, ...preview }: Omit<Parameters<typeof FramePreview>[0], 'applied'> & {
  work: DesignWorkV1;
  row: DesignBulkRow;
}) {
  const applied = useMemo(() => applyBlankRow(work, media, row, preview.frameId), [work, media, row, preview.frameId]);
  return <FramePreview {...preview} media={media} applied={applied ?? { work }} frameId={applied?.frames[0]?.frameId ?? preview.frameId} />;
}

/** A format's on-screen width: as large as fits a 480 × 270 box, so a story and a banner read at one height. */
function formatWidth(viewport: DesignViewport, box = { width: 480, height: 270 }) {
  return Math.round(
    viewport.width *
      Math.min(box.width / viewport.width, box.height / viewport.height),
  );
}

/* ───────── Single: one field per parameter, in its kind's control ───────── */

export function DesignParameterField(props: {
  parameter: DesignParameterV1;
  work: DesignWorkV1;
  value: DesignParameterValue | undefined;
  error?: string;
  fileName?: string;
  /** A picture is being read: `here` for this field, `elsewhere` for another one, which holds this one too. */
  readingImage?: 'here' | 'elsewhere' | undefined;
  resolveAsset?: (assetId: string) => string | null;
  onValue: (value: DesignParameterValue) => void;
  onImage: (file: File) => void;
  /** Fill previews every keystroke. A mounted placement commits a field once on blur. */
  placement?: boolean;
  /** Stands at the end of the label's line, in place of what the label says there itself. */
  note?: ReactNode;
}) {
  const { parameter, value, note } = props;
  const label = parameter.label;
  const fileInput = useRef<HTMLInputElement>(null);
  const optional = note ? note :
    parameter.kind === 'text' && !parameter.required ? <em>{say('plugins.design.ui.optional', 'Optional')}</em> : null;
  const error = props.error ? (
    <p className="dcf-err" role="alert">
      {props.error}
    </p>
  ) : null;
  switch (parameter.kind) {
    case 'text': {
      const text = typeof value === 'string' ? value : '';
      const textInput = props.placement ? {
        defaultValue: text,
        onBlur: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          if (event.currentTarget.value !== text) props.onValue(event.currentTarget.value);
        },
        onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          if (event.key === 'Escape') event.currentTarget.value = text;
          else if (event.key === 'Enter' && !parameter.multiline) event.currentTarget.blur();
        },
      } : {
        value: text,
        onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => props.onValue(event.target.value),
      };
      return (
        <div className="dcf-fld">
          <span className="l">
            {label}
            {optional}
          </span>
          {parameter.multiline ? (
            <textarea
              className="dcf-in"
              rows={2}
              aria-label={label}
              aria-invalid={Boolean(props.error)}
              key={props.placement ? text : undefined}
              {...textInput}
            />
          ) : (
            <input
              className="dcf-in"
              aria-label={label}
              aria-invalid={Boolean(props.error)}
              autoComplete="off"
              key={props.placement ? text : undefined}
              {...textInput}
            />
          )}
          {error}
        </div>
      );
    }
    case 'boolean':
      return (
        <div className="dcf-fld">
          <div className="dcf-swr">
            <span>{label}</span>
            {note}
            <DesignSwitch
              name={label}
              on={value === true}
              onFlip={() => props.onValue(value !== true)}
            />
          </div>
          {error}
        </div>
      );
    case 'enum':
    case 'mode': {
      const options: ReadonlyArray<readonly [string, string]> =
        parameter.kind === 'enum'
          ? parameter.options.map((option) => [option, option] as const)
          : props.work.themeModes.map((mode) => [mode.id, mode.name] as const);
      const current = typeof value === 'string' ? value : undefined;
      // Two to four short options stay visible; more, or long ones, open a menu.
      const segmented =
        options.length <= 4 && options.every(([, text]) => text.length <= 12)
        && (current === undefined || options.some(([id]) => id === current));
      return (
        <div className="dcf-fld">
          <span className="l">{label}{note}</span>
          {segmented ? (
            <Segmented
              name={label}
              value={current}
              options={options}
              onPick={props.onValue}
            />
          ) : (
            <DesignMenu
              label={label}
              triggerLabel={`${label}: ${options.find(([id]) => id === current)?.[1] ?? current ?? say('plugins.design.ui.none', 'None')}`}
              triggerClassName="dce-f dce-fmtpick"
              menuClassName="dce-fmtmenu"
              trigger={
                <>
                  <span className="v">
                    {options.find(([id]) => id === current)?.[1] ?? current ?? say('plugins.design.ui.none', 'None')}
                  </span>
                  <DesignIcon name="chevD" size={12} />
                </>
              }
            >
              {(close) =>
                options.map(([id, text]) => (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={id === current}
                    className={`dce-mi2${id === current ? ' on' : ''}`}
                    onClick={() => {
                      close();
                      props.onValue(id);
                    }}
                  >
                    {text}
                  </button>
                ))
              }
            </DesignMenu>
          )}
          {error}
        </div>
      );
    }
    case 'color': {
      const colour = typeof value === 'string' ? value : '';
      const declaredSwatches = parameter.swatches;
      const swatches = colour && declaredSwatches?.length && !declaredSwatches.includes(colour)
        ? [colour, ...declaredSwatches] : declaredSwatches;
      return (
        <div className="dcf-fld">
          <span className="l">{label}{note}</span>
          {swatches?.length ? (
            <div className="dcf-acc" role="radiogroup" aria-label={label}>
              {swatches.map((swatch) => (
                <button
                  key={swatch}
                  type="button"
                  role="radio"
                  aria-checked={swatch === colour}
                  aria-label={swatch}
                  title={swatch}
                  className={swatch === colour ? 'on' : ''}
                  style={{ background: swatch }}
                  onClick={() => props.onValue(swatch)}
                />
              ))}
            </div>
          ) : (
            <div className="dce-fpick">
              <DesignColorWell
                name={label}
                colour={colour || null}
                onPick={props.onValue}
              />
              <Field
                lead={null}
                label={label}
                value={colour}
                onCommit={props.onValue}
              />
            </div>
          )}
          {error}
        </div>
      );
    }
    case 'range':
      return (
        <div className="dcf-fld">
          <span className="l">
            {label}
            {note ?? (parameter.unit ? <em>{parameter.unit}</em> : null)}
          </span>
          <div className="dcf-rng">
            <DesignLiveRange
              label={label}
              value={typeof value === 'number' ? value : parameter.min}
              initialReadout={typeof value === 'string' ? value : undefined}
              min={parameter.min}
              max={parameter.max}
              step={parameter.step ?? 1}
              unit=""
              onPreview={() => {}}
              onCommit={(next) => props.onValue(Number(next))}
            />
          </div>
          {error}
        </div>
      );
    case 'image': {
      const inline =
        isRecord(value) &&
        value.kind === 'base64' &&
        typeof value.mime === 'string' &&
        typeof value.data === 'string'
          ? `data:${value.mime};base64,${value.data}`
          : null;
      const assetId =
        isRecord(value) &&
        value.kind === 'asset' &&
        typeof value.assetId === 'string'
          ? value.assetId
          : null;
      const thumb =
        inline ?? (assetId ? (props.resolveAsset?.(assetId) ?? null) : null);
      const reading = props.readingImage === 'here';
      return (
        <div className="dcf-fld">
          <span className="l">{label}{note}</span>
          <div className="dcf-pick">
            {reading ? (
              <span className="ph">
                <i className="dce-spin" />
              </span>
            ) : thumb ? (
              <img src={thumb} alt="" />
            ) : (
              <span className="ph">
                <DesignIcon name="image" />
              </span>
            )}
            <span className="x">
              <b role={reading ? 'status' : undefined}>
                {reading ? say('plugins.design.ui.reading', 'Reading…') : props.fileName ?? (thumb ? (props.placement ? say('plugins.design.ui.currentImage', 'Current image') : say('plugins.design.ui.templateImage', 'Template image')) : say('plugins.design.ui.noImage', 'No image'))}
              </b>
              <span>
                {props.placement ? say('plugins.design.ui.thisPlacement', 'This placement') : props.fileName
                  ? say('plugins.design.ui.replacesItEverywhere', 'Replaces it everywhere')
                  : say('plugins.design.ui.inEveryFormat', 'In every format')}
              </span>
            </span>
            <button
              type="button"
              className="dce-btn secondary"
              disabled={Boolean(props.readingImage)}
              onClick={() => fileInput.current?.click()}
            >
              {say('plugins.design.ui.replace', 'Replace')}
            </button>
            <input
              ref={fileInput}
              type="file"
              hidden
              accept={DESIGN_RASTER_MIME_TYPES.join(',')}
              disabled={Boolean(props.readingImage)}
              aria-label={say('plugins.design.ui.replace2', 'Replace {label}', { label })}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) props.onImage(file);
              }}
            />
          </div>
          {error}
        </div>
      );
    }
  }
}

/* ───────── Bulk: the rows source, the column mapping, the rows ───────── */

type BulkEntry = Readonly<{ row: DesignBulkRow; applied: Applied }>;
type BulkFailureEntry = Extract<Applied, { ok: false }>;
type SingleImageRead = Readonly<{
  key: string;
  request: Promise<ArrayBuffer>;
  status: 'reading' | 'failed';
}>;
type BulkPictureRead = Readonly<{ index: number; column: string; failed?: true }>;
type BulkState = Readonly<{
  source: DesignBulkSource;
  text: string;
  baseRecords: readonly DesignBulkRecord[];
  editedRecords: ReadonlyMap<number, DesignBulkRecord>;
  mapping: DesignBulkMapping;
  pictureRead?: BulkPictureRead | undefined;
}>;
/** One outcome per table row; a row left out for a missing or wrong value has none until it is fixed and sent. */
type SubmittedBulk = Omit<DesignFillBatch, 'outcomes'> & Readonly<{
  request: DesignFillCreateRequest;
  outcomes: BulkOutcomes;
  mapping: DesignBulkMapping;
}>;
type BulkOutcomes = readonly (DesignBulkRowOutcome | undefined)[];
type LoadBulkRows = (text: string, name: string, sourceParameters?: readonly DesignParameterV1[]) => boolean;
type FillDraft = Readonly<{
  kind: 'single' | 'bulk';
  perRow: boolean;
  formatKey: string;
  bulk: BulkState | null;
  bulkImportProblem: string | null;
  creating: boolean;
  submitted: SubmittedBulk | undefined;
  values: Readonly<Record<string, DesignParameterValue>>;
  fileNames: Readonly<Record<string, string>>;
  imageRead: SingleImageRead | undefined;
  sendingSocial: boolean;
  socialError?: string | undefined;
}>;

/** Whether every column that had a field when the file was chosen still has one. */
function bulkColumnsStillFit(text: string, name: string, chosen: readonly DesignParameterV1[], current: readonly DesignParameterV1[]) {
  const { columns } = parseDesignBulkRows(text, name);
  const before = designBulkMapping(columns, chosen);
  const now = designBulkMapping(columns, current);
  return columns.every(column => before[column] === null || now[column] !== null);
}

/** Keep the Work's Fill input and settlement across changes of surface. */
export function createDesignFillDraft(currentParameters: () => DesignWorkV1['parameters']) {
  let draft: FillDraft = { kind: 'single', perRow: false, formatKey: '', bulk: null, bulkImportProblem: null, creating: false, submitted: undefined,
    values: {}, fileNames: {}, imageRead: undefined, sendingSocial: false };
  const listeners = new Set<() => void>();
  let parameters: DesignWorkV1['parameters'];
  let bulkFileRead: Promise<string> | undefined;
  const cancelBulkFileRead = () => { bulkFileRead = undefined; };
  const set = (fields: Partial<FillDraft>) => {
    draft = { ...draft, ...fields };
    for (const listener of listeners) listener();
  };
  const setBulkImportProblem = (problem: string | null) => {
    if (draft.bulkImportProblem !== problem) set({ bulkImportProblem: problem });
  };
  const reportBulkImportProblem = (error: unknown) => {
    setBulkImportProblem(errorMessage(error, say('plugins.design.ui.theseRowsCouldNotBe', 'These rows could not be read.')));
  };
  const loadBulkRows = (text: string, name: string, load: LoadBulkRows, sourceParameters?: readonly DesignParameterV1[]) => {
    try {
      if (load(text, name, sourceParameters)) setBulkImportProblem(null);
    } catch (error) {
      reportBulkImportProblem(error);
    }
  };
  return {
    getSnapshot: () => draft,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    set,
    async sendToSocial(send: () => Promise<void>) {
      if (draft.sendingSocial) return;
      set({ sendingSocial: true, socialError: undefined });
      try {
        await send();
      } catch (error) {
        set({ socialError: await refusalText(error, say('plugins.design.ui.theFormatsCouldNotBe', 'The formats could not be sent to Social.')) });
      } finally {
        set({ sendingSocial: false });
      }
    },
    clearBulkImportProblem: () => setBulkImportProblem(null),
    cancelBulkFileRead,
    retireBulkReadForEdits(edits: readonly DesignLayerEditV1[]) {
      if (edits.some(edit => edit.op === 'rename_parameter' && edit.from !== edit.to)) cancelBulkFileRead();
    },
    async readBulkFile(file: File, load: LoadBulkRows) {
      const chosen = currentParameters() ?? [];
      const read = file.text();
      bulkFileRead = read;
      const result = await read.then(text => ({ text }), (error: unknown) => ({ error }));
      if (bulkFileRead !== read) return;
      bulkFileRead = undefined;
      if ('error' in result) {
        reportBulkImportProblem(result.error);
        return;
      }
      const current = currentParameters() ?? [];
      loadBulkRows(result.text, file.name, (text, name, sourceParameters) => {
        // Somebody else changed the fields during the read: a file that lost a column doesn't replace accepted rows.
        if (draft.bulk && current !== chosen && !bulkColumnsStillFit(text, name, chosen, current)) {
          throw new Error(say('plugins.design.ui.theFieldsChangedWhileThis', 'The fields of this design changed while the file was being read. Choose the file again.'));
        }
        return load(text, name, sourceParameters);
      }, current);
    },
    pasteBulkRows(text: string, load: LoadBulkRows) {
      cancelBulkFileRead();
      loadBulkRows(text, say('plugins.design.ui.pastedRows', 'Pasted rows'), load, currentParameters());
    },
    clearBulk() {
      cancelBulkFileRead();
      set({ bulk: null, submitted: undefined });
    },
    reconcile(next: DesignWorkV1['parameters'], edits: readonly DesignLayerEditV1[] = []) {
      if (parameters === next) return;
      parameters = next;
      const keys = new Set(next?.map(parameter => parameter.key));
      const renames = edits.filter(edit => edit.op === 'rename_parameter');
      const currentKey = (key: string) => {
        for (const edit of renames) {
          if (key === edit.from) key = edit.to;
        }
        return keys.has(key) ? key : undefined;
      };
      // Each entry starts at its original key, so a sequence can swap two values.
      const rekey = <T,>(record: Readonly<Record<string, T>>) => {
        const entries = Object.entries(record);
        if (entries.every(([key]) => currentKey(key) === key)) return record;
        return Object.fromEntries(entries.flatMap(([key, value]) => {
          const target = currentKey(key);
          return target === undefined ? [] : [[target, value] as const];
        }));
      };
      const { bulk, imageRead } = draft;
      const values = rekey(draft.values);
      const fileNames = rekey(draft.fileNames);
      const imageKey = imageRead && currentKey(imageRead.key);
      const nextRead = imageRead && imageKey !== undefined
        ? imageKey === imageRead.key ? imageRead : { ...imageRead, key: imageKey }
        : undefined;
      if (bulk) {
        const entries = Object.entries(bulk.mapping).map(([column, key]) =>
          [column, key === null ? null : currentKey(key) ?? null] as const);
        if (entries.some(([column, key]) => key !== bulk.mapping[column])) {
          const mapping = Object.fromEntries(entries);
          const read = bulk.pictureRead;
          set({
            values, fileNames, imageRead: nextRead,
            bulk: { ...bulk, mapping, pictureRead: read && mapping[read.column] != null ? read : undefined },
          });
          return;
        }
      }
      if (values !== draft.values || fileNames !== draft.fileNames || nextRead !== imageRead) {
        set({ values, fileNames, imageRead: nextRead });
      }
    },
    replaceImage(key: string, file: File) {
      const request = file.arrayBuffer();
      set({ imageRead: { key, request, status: 'reading' } });
      void request.then(bytes => {
        const read = draft.imageRead;
        if (read?.request !== request) return;
        set({
          values: { ...draft.values, [read.key]: fillPictureData(file, bytes) },
          fileNames: { ...draft.fileNames, [read.key]: file.name },
          imageRead: undefined,
        });
      }).catch(() => {
        const read = draft.imageRead;
        if (read?.request === request) set({ imageRead: { ...read, status: 'failed' } });
      });
    },
    /** Changing rows or their mapping replaces a file that is still being read. */
    editBulkRows(bulk: BulkState) {
      cancelBulkFileRead();
      set({ bulk });
    },
    replaceBulkPicture(index: number, column: string, file: File) {
      const bulk = draft.bulk;
      if (!bulk || draft.creating || (bulk.pictureRead && !bulk.pictureRead.failed)) return;
      cancelBulkFileRead();
      const read = { index, column };
      set({ bulk: { ...bulk, pictureRead: read } });
      void file.arrayBuffer().then(bytes => {
        const current = draft.bulk;
        if (current?.pictureRead !== read) return;
        const previous = current.editedRecords.get(index) ?? current.baseRecords[index]!;
        set({ bulk: {
          ...current,
          editedRecords: new Map(current.editedRecords).set(index, { ...previous, [column]: fillPictureData(file, bytes) }),
          pictureRead: undefined,
        } });
      }).catch(() => {
        const current = draft.bulk;
        if (current?.pictureRead === read) set({ bulk: { ...current, pictureRead: { ...read, failed: true } } });
      });
    },
  };
}

type DesignFillDraft = ReturnType<typeof createDesignFillDraft>;

function fillPictureData(file: File, bytes: ArrayBuffer): DesignParameterValue {
  return { kind: 'base64', mime: file.type, data: encodeBase64(new Uint8Array(bytes)) };
}

type BulkComputed = Readonly<{
  baseEntries: readonly BulkEntry[];
  failedByIndex: ReadonlyMap<number, BulkFailureEntry>;
}>;
type BulkOverrides = Readonly<{
  base: BulkComputed;
  editedEntries: ReadonlyMap<number, BulkEntry>;
  failedByIndex: ReadonlyMap<number, BulkFailureEntry>;
}>;

const EMPTY_BULK_COMPUTED: BulkComputed = {
  baseEntries: [],
  failedByIndex: new Map(),
};

function bulkCellText(value: DesignBulkRecord[string]) {
  if (value == null) return '';
  return typeof value === 'string' ? value : JSON.stringify(value);
}

/** An imported table may omit a column that the submitted format needs to finish a row. */
function submittedBulkMapping(mapping: DesignBulkMapping, parameters: readonly DesignParameterV1[]): DesignBulkMapping {
  const mapped = new Set(Object.values(mapping));
  const missing = parameters.filter(parameter => 'required' in parameter && parameter.required && !mapped.has(parameter.key));
  if (!missing.length) return mapping;
  const columns = { ...mapping };
  for (const { key } of missing) {
    let column = key;
    for (let suffix = 2; Object.hasOwn(columns, column); suffix++) column = `${key} (${suffix})`;
    columns[column] = key;
  }
  return columns;
}

function useBulk(work: DesignWorkV1, media: DesignParameterMedia | undefined, draft: DesignFillDraft, bulk: FillDraft['bulk'], frameId: string, submitted: SubmittedBulk | undefined) {
  const parameters = useMemo(() => work.parameters ?? [], [work]);
  const [overrides, setOverrides] = useState<BulkOverrides | null>(null);
  const frameIds = useMemo(() => [frameId], [frameId]);
  const editedRecords = bulk?.editedRecords;
  const editedRecordsRef = useRef({ records: editedRecords, external: editedRecords });
  if (editedRecordsRef.current.records !== editedRecords) {
    editedRecordsRef.current = { records: editedRecords, external: editedRecords };
  }
  const externalEdits = editedRecordsRef.current.external;

  // Inline edits patch one row below. A picture may finish while another surface owns the editor.
  const baseComputed = useMemo<BulkComputed>(() => {
    if (!bulk) return EMPTY_BULK_COMPUTED;
    const baseEntries: BulkEntry[] = new Array(bulk.baseRecords.length);
    const failedByIndex = new Map<number, BulkFailureEntry>();
    for (let index = 0; index < bulk.baseRecords.length; index++) {
      const record =
        bulk.editedRecords.get(index) ?? bulk.baseRecords[index]!;
      const row = submitted?.outcomes[index] ? submitted.request.rows[index]! : designBulkRow(record, bulk.mapping, work);
      const applied = applyRow(work, media, row, frameIds);
      baseEntries[index] = { row, applied };
      if (!applied.ok) failedByIndex.set(index, applied);
    }
    return { baseEntries, failedByIndex };
  }, [bulk?.baseRecords, bulk?.mapping, externalEdits, work, media, frameIds, submitted]); // eslint-disable-line react-hooks/exhaustive-deps -- editedRecords are patched incrementally in `edit`

  const activeOverrides = overrides?.base === baseComputed ? overrides : null;
  const editedEntries = activeOverrides?.editedEntries;
  const failedByIndex =
    activeOverrides?.failedByIndex ?? baseComputed.failedByIndex;
  const length = bulk?.baseRecords.length ?? 0;

  const recordAt = (index: number): DesignBulkRecord | undefined =>
    bulk
      ? (bulk.editedRecords.get(index) ?? bulk.baseRecords[index])
      : undefined;
  const entryAt = (index: number): BulkEntry | undefined =>
    editedEntries?.get(index) ?? baseComputed.baseEntries[index];

  const loadSource = (source: DesignBulkSource, text: string, sourceParameters: readonly DesignParameterV1[] = parameters) => {
    if (draft.getSnapshot().creating) return false;
    const emptyEdits = new Map<number, DesignBulkRecord>();
    setOverrides(null);
    draft.set({ submitted: undefined, bulk: {
      source,
      text,
      baseRecords: source.records,
      editedRecords: emptyEdits,
      mapping: designBulkMapping(source.columns, sourceParameters),
    } });
    return true;
  };
  const edit = (index: number, column: string, value: DesignParameterValue) => {
    const current = draft.getSnapshot();
    if (!bulk || current.bulk?.source !== bulk.source || current.creating) return;
    const previous = current.bulk.editedRecords.get(index) ?? current.bulk.baseRecords[index];
    if (!previous || previous[column] === value ||
        (typeof value === 'string' && bulkCellText(previous[column]) === value)) return;
    const nextRecord: DesignBulkRecord = { ...previous, [column]: value };
    const nextEditedRecords = new Map(current.bulk.editedRecords);
    nextEditedRecords.set(index, nextRecord);
    editedRecordsRef.current.records = nextEditedRecords;
    const row = designBulkRow(nextRecord, bulk.mapping, work);
    const applied = applyRow(work, media, row, frameIds);
    const nextEditedEntries = new Map(activeOverrides?.editedEntries);
    nextEditedEntries.set(index, { row, applied });
    const nextFailedByIndex = new Map(failedByIndex);
    if (applied.ok) nextFailedByIndex.delete(index);
    else nextFailedByIndex.set(index, applied);
    draft.editBulkRows({ ...current.bulk, editedRecords: nextEditedRecords });
    setOverrides({
      base: baseComputed,
      editedEntries: nextEditedEntries,
      failedByIndex: nextFailedByIndex,
    });
  };
  const pictureStatus = bulk?.pictureRead;
  const readingPicture = !!pictureStatus && !pictureStatus.failed;
  const map = (column: string, key: string | null) => {
    if (!bulk || draft.getSnapshot().creating || bulk.mapping[column] === key) return;
    setOverrides(null);
    const mapping = Object.fromEntries(
      Object.entries(bulk.mapping).map(([name, mapped]) => [
        name,
        name === column ? key : key !== null && mapped === key ? null : mapped,
      ] as const),
    );
    const read = bulk.pictureRead;
    draft.editBulkRows({
      ...bulk,
      mapping,
      pictureRead: read && mapping[read.column] === bulk.mapping[read.column] ? read : undefined,
    });
  };
  const addRow = () => {
    if (draft.getSnapshot().creating) return;
    if (bulk) {
      draft.set({ bulk: { ...bulk, baseRecords: [...bulk.baseRecords, {}] } });
    } else {
      const columns = designFillParameters(work).map(parameter => parameter.key);
      loadSource({ name: say('plugins.design.ui.manualRows', 'Manual rows'), columns, records: [{}] }, '');
    }
  };
  const collectRows = () =>
    Array.from({ length }, (_, index) => entryAt(index)!.row);
  return {
    parameters,
    bulk,
    length,
    recordAt,
    entryAt,
    failedByIndex,
    collectRows,
    addRow,
    clear: () => { draft.clearBulk(); setOverrides(null); },
    load: (text: string, name: string, sourceParameters?: readonly DesignParameterV1[]) =>
      loadSource(parseDesignBulkRows(text, name), text, sourceParameters),
    edit,
    map,
    replacePicture: draft.replaceBulkPicture,
    readingPicture,
    pictureStatus,
  };
}

function BulkSourceCard(props: {
  bulk: BulkState | null;
  fillDraft: DesignFillDraft;
  problem: string | null;
  onLoad: LoadBulkRows;
  compact?: boolean;
}) {
  const [pasting, setPasting] = useState(false);
  const [draft, setDraft] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  const load: LoadBulkRows = (text, name, sourceParameters) => {
    if (!props.onLoad(text, name, sourceParameters)) return false;
    setPasting(false);
    setDraft('');
    return true;
  };
  const { bulk } = props;
  const actions = (
    <div className="acts">
      <button
        type="button"
        className="dce-btn secondary"
        onClick={() => fileInput.current?.click()}
      >
        <DesignIcon name="file" />
        {bulk ? say('plugins.design.ui.replaceFile', 'Replace file') : say('plugins.design.ui.chooseFile', 'Choose file')}
      </button>
      <button
        type="button"
        className="dce-btn ghost"
        onClick={() => setPasting(true)}
      >
        {say('plugins.design.ui.pasteRows', 'Paste rows')}
      </button>
      <input
        ref={fileInput}
        type="file"
        hidden
        accept=".csv,.json,text/csv,application/json"
        aria-label={say('plugins.design.ui.chooseARowsFile', 'Choose a rows file')}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void props.fillDraft.readBulkFile(file, load);
        }}
      />
    </div>
  );
  return (
    <div className="dcf-src">
      {bulk ? (
        <div className="h">
          <DesignIcon name="list" />
          <b>{bulk.source.name}</b>
          <span>
            {sayCount(bulk.source.records.length, ['plugins.design.ui.1Row', '1 row'], ['plugins.design.ui.rows2', '{count} rows'])} ·{' '}
            {sayCount(bulk.source.columns.length, ['plugins.design.ui.1Column', '1 column'], ['plugins.design.ui.columns2', '{count} columns'])}
          </span>
        </div>
      ) : (
        <div className="intro">
          <b>{say('plugins.design.ui.rowsFromAFile', 'Rows from a file')}</b>
          <span>
            {say('plugins.design.ui.aCsvOrJsonFile', 'A CSV or JSON file, one row per slide. Columns match parameters by name.')}
          </span>
        </div>
      )}
      {pasting ? (
        <>
          <textarea
            className="dcf-in mono"
            rows={5}
            aria-label={say('plugins.design.ui.rowsToPaste', 'Rows to paste')}
            placeholder={say('plugins.design.ui.headlineSubheadLaunchWeekFaster', 'headline,subhead\nLaunch week,Faster builds')}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="acts">
            <button
              type="button"
              className="dce-btn secondary"
              disabled={!draft.trim()}
              onClick={() => props.fillDraft.pasteBulkRows(draft, load)}
            >
              {say('plugins.design.ui.useRows', 'Use rows')}
            </button>
            <button
              type="button"
              className="dce-btn ghost"
              onClick={() => {
                setPasting(false);
                props.fillDraft.clearBulkImportProblem();
              }}
            >
              {say('plugins.design.ui.cancel', 'Cancel')}
            </button>
          </div>
        </>
      ) : (
        <>
          {bulk && !props.compact ? (
            <pre>{bulk.text.split(/\r?\n/u).slice(0, 4).join('\n')}</pre>
          ) : null}
          {actions}
        </>
      )}
      {props.problem ? <p className="dcf-err" role="alert">{props.problem}</p> : null}
    </div>
  );
}

function BulkMapping(props: {
  bulk: BulkState;
  parameters: readonly DesignParameterV1[];
  onMap: (column: string, key: string | null) => void;
}) {
  const byKey = new Map(
    props.parameters.map((parameter) => [parameter.key, parameter]),
  );
  const columns = Object.entries(props.bulk.mapping);
  const used = columns.filter(([, key]) => key !== null).length;
  const mapped = new Set(
    columns.flatMap(([, key]) => (key === null ? [] : [key])),
  );
  const fromTemplate = props.parameters
    .filter((parameter) => !mapped.has(parameter.key))
    .map((parameter) => parameter.label);
  return (
    <>
      <div className="dcf-fld">
        <span className="l">
          {say('plugins.design.ui.columnsParameters', 'Columns → parameters')}
          <em>
            {say('plugins.design.ui.ofUsed', '{used} of {count} used', { used, count: columns.length })}
          </em>
        </span>
        <div className="dcf-map">
          {columns.map(([column, key]) => {
            const parameter = key === null ? undefined : byKey.get(key);
            return (
              <div key={column} className="r">
                <span className="mono c">{column}</span>
                <span className="to" aria-hidden="true">→</span>
                <DesignMenu
                  label={say('plugins.design.ui.parameterFor', 'Parameter for {column}', { column })}
                  triggerClassName={`dcf-mapv${parameter ? '' : ' none'}`}
                  menuClassName="dce-fmtmenu"
                  trigger={
                    <>
                      {parameter ? <span className="k mono">{`{${parameter.key}}`}</span> : null}
                      <span className="v">
                        {parameter?.label ?? say('plugins.design.ui.notUsed', 'Not used')}
                      </span>
                      <DesignIcon name="chevD" size={12} />
                    </>
                  }
                >
                  {(close) => [
                    <button
                      key=""
                      type="button"
                      role="menuitemradio"
                      aria-checked={!parameter}
                      className={`dce-mi2${parameter ? '' : ' on'}`}
                      onClick={() => {
                        close();
                        props.onMap(column, null);
                      }}
                    >
                      {say('plugins.design.ui.notUsed', 'Not used')}
                    </button>,
                    ...props.parameters.map((option) => (
                      <button
                        key={option.key}
                        type="button"
                        role="menuitemradio"
                        aria-checked={option.key === key}
                        className={`dce-mi2${option.key === key ? ' on' : ''}`}
                        onClick={() => {
                          close();
                          props.onMap(column, option.key);
                        }}
                      >
                        <span className="t">{option.label}</span>
                        <span className="c mono">{option.key}</span>
                      </button>
                    )),
                  ]}
                </DesignMenu>
              </div>
            );
          })}
        </div>
      </div>
      {fromTemplate.length ? (
        <p className="dcf-cap">
          <DesignIcon name="info" size={13} />
          {fromTemplate.length > 3
            ? say('plugins.design.ui.andMoreComeFromThe', '{names} and {count} more come from the template for every row.',
              { names: fromTemplate.slice(0, 3).join(', '), count: fromTemplate.length - 3 })
            : fromTemplate.length === 1
              ? say('plugins.design.ui.comesFromTheTemplateFor', '{name} comes from the template for every row.', { name: fromTemplate[0]! })
              : say('plugins.design.ui.comeFromTheTemplateFor', '{names} come from the template for every row.', { names: fromTemplate.join(', ') })}
        </p>
      ) : null}
    </>
  );
}

function bulkFailure(
  failedByIndex: ReadonlyMap<number, BulkFailureEntry>,
  parameters: readonly DesignParameterV1[],
) {
  if (failedByIndex.size === 0) return { failedCount: 0, message: null };
  let firstIndex = Number.POSITIVE_INFINITY;
  let first: BulkFailureEntry | undefined;
  for (const [index, entry] of failedByIndex) {
    if (index < firstIndex) {
      firstIndex = index;
      first = entry;
    }
  }
  if (!first) return { failedCount: 0, message: null };
  const label = parameters.find(
    (parameter) => parameter.key === first.key,
  )?.label;
  const message = `${say('plugins.design.ui.row', 'Row {row}', { row: firstIndex + 1 })}${label ? ` · ${label}` : ''}: ${first.reason}`;
  return {
    failedCount: failedByIndex.size,
    message:
      failedByIndex.size > 1
        ? `${message} ${sayCount(failedByIndex.size - 1, ['plugins.design.ui.1MoreRowNeedsA', '1 more row needs a fix.'], ['plugins.design.ui.moreRowsNeedAFix', '{count} more rows need a fix.'])}`
        : message,
  };
}

const SLIDE_WIDTH = { studio: 186, touch: 150 } as const;
const SLIDE_GAP = 30;
const ROW_HEIGHT = 42;
const PHONE_ROW_HEIGHT = 52;

/** The slides, one per row, windowed along the strip. */
function BulkStrip(props: {
  work: DesignWorkV1;
  media?: DesignParameterMedia;
  format: FillPlacement;
  length: number;
  entryAt: (index: number) => BulkEntry | undefined;
  selected: number;
  onSelect: (index: number) => void;
  width: number;
  modeId: string | null;
  resolveAsset?: (assetId: string) => string | null;
  fonts?: readonly DesignFontFace[];
  className: string;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const extent = props.width + SLIDE_GAP;
  const { range, onScroll } = useDesignRowWindow(scrollRef, extent, 'x');
  const { viewport, sourceFrameId } = props.format;
  const height = Math.round((props.width * viewport.height) / viewport.width);
  const end = Math.min(props.length, range.start + range.count);
  const visible: ReactNode[] = [];
  for (let index = range.start; index < end; index++) {
    const entry = props.entryAt(index);
    if (!entry) continue;
    const applied = entry.applied.ok ? entry.applied : null;
    const preview = {
      viewport,
      modeId: props.modeId,
      width: props.width,
      media: props.media,
      ...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {}),
      ...(props.fonts ? { fonts: props.fonts } : {}),
    };
    visible.push(
      <button
        key={index}
        type="button"
        className={`dcf-slide${index === props.selected ? ' on' : ''}${applied ? '' : ' err'}`}
        style={{ left: index * extent, width: props.width }}
        aria-label={say('plugins.design.ui.slide', 'Slide {value}', { value: index + 1 })}
        aria-pressed={index === props.selected}
        onClick={() => props.onSelect(index)}
      >
        <span className="cap">
          <b>{say('plugins.design.ui.slide', 'Slide {value}', { value: index + 1 })}</b>
          <span>
            {viewport.width} × {viewport.height}
          </span>
        </span>
        {applied
          ? <FramePreview applied={applied} frameId={applied.frames[0]!.frameId} {...preview} />
          : <RefusedRowPreview work={props.work} row={entry.row} frameId={sourceFrameId} {...preview} />}
      </button>,
    );
  }
  return (
    <div
      ref={scrollRef}
      className={`dcf-strip ${props.className}`}
      onScroll={onScroll}
      aria-label={say('plugins.design.ui.slides', 'Slides')}
    >
      <div
        className="win"
        style={{ width: props.length * extent, height: height + 28 }}
      >
        {visible}
      </div>
    </div>
  );
}

function bulkRowResult(outcomes: BulkOutcomes | undefined, index: number, leftOut?: BulkFailureEntry | null) {
  if (!outcomes) return undefined;
  const outcome = outcomes[index];
  if (!outcome) return leftOut?.reason;
  if (outcome.status === 'created') return say('plugins.design.ui.created', 'Created');
  const reason = outcome.status === 'unknown'
    ? say('plugins.design.ui.checkWhetherThisDesign', 'Check whether this design was created before trying again.')
    : readableDesignMessage(outcome.failure.message) ?? say('plugins.design.ui.thisWorkCouldNotBe', 'This design could not be created.');
  return say('plugins.design.ui.row2', 'Row {value} · {reason}', { value: outcome.rowIndex + 1, reason });
}

/** The rows table, windowed: a cell press edits it in place; Enter or leaving it writes the row. */
type BulkPictureControls = Readonly<{
  fillStart: ReturnType<typeof projectDesignFill>['values'];
  work: DesignWorkV1;
  resolveAsset?: ((assetId: string) => string | null) | undefined;
  replacePicture: (index: number, column: string, file: File) => void;
  pictureStatus: { index: number; column: string; failed?: true } | undefined;
  readingPicture: boolean;
}>;

function BulkPictureCell(props: BulkPictureControls & {
  index: number;
  column: string;
  parameter: DesignParameterV1;
  value: DesignParameterValue | undefined;
  disabled?: boolean;
}) {
  const { index, column, parameter, pictureStatus } = props;
  const label = say('plugins.design.ui.row3', 'Row {value} {column}', { value: index + 1, column });
  const own = pictureStatus?.index === index && pictureStatus.column === column ? pictureStatus : undefined;
  return <fieldset className="dcf-row-picture" aria-label={label} disabled={props.disabled || props.readingPicture}>
    <DesignParameterField
      parameter={{ ...parameter, label }}
      work={props.work}
      value={props.value ?? props.fillStart.get(parameter.key)}
      {...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {})}
      {...(own ? own.failed ? { error: say('plugins.design.ui.couldNotBeRead2', 'Could not be read') } : { readingImage: 'here' } : {})}
      onValue={() => {}}
      onImage={file => props.replacePicture(index, column, file)}
    />
  </fieldset>;
}

function BulkTextCellInput(props: {
  source: DesignBulkSource;
  className: string;
  name: string;
  text: string;
  disabled?: boolean;
  onChange: () => void;
  onEdit: (value: string) => void;
  onFinish?: () => void;
}) {
  const pending = useRef<{ source: DesignBulkSource; value: string } | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const handOffEdit = () => {
    const current = pending.current;
    pending.current = null;
    if (current?.source === latest.current.source) latest.current.onEdit(current.value);
  };
  useLayoutEffect(() => handOffEdit, []);
  const commit = () => {
    handOffEdit();
    props.onFinish?.();
  };
  return <input
    className={props.className}
    aria-label={props.name}
    defaultValue={props.text}
    disabled={props.disabled}
    autoFocus={!!props.onFinish}
    onChange={event => {
      props.onChange();
      pending.current = { source: props.source, value: event.currentTarget.value };
    }}
    onBlur={commit}
    onKeyDown={event => {
      if (event.key === 'Enter') {
        event.preventDefault();
        commit();
      }
      if (event.key === 'Escape' && props.onFinish) {
        pending.current = null;
        props.onFinish();
      }
    }}
  />;
}

function BulkTable(props: BulkPictureControls & {
  bulk: BulkState;
  length: number;
  recordAt: (index: number) => DesignBulkRecord | undefined;
  entryAt: (index: number) => BulkEntry | undefined;
  parameters: readonly DesignParameterV1[];
  /** What the chosen format asks for; a column of another format stays, without its star. */
  formatParameters: readonly DesignParameterV1[];
  selected: number;
  onSelect: (index: number) => void;
  onCellChange: () => void;
  onEdit: (index: number, column: string, value: string) => void;
  onAddRow: () => void;
  outcomes: BulkOutcomes | undefined;
  creating: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { range, onScroll } = useDesignRowWindow(scrollRef, ROW_HEIGHT);
  const [editing, setEditing] = useState<{
    index: number;
    column: string;
    source: BulkState['source'];
  } | null>(null);
  const byKey = new Map(
    props.parameters.map((parameter) => [parameter.key, parameter]),
  );
  const columns = Object.entries(props.bulk.mapping).flatMap(
    ([column, key]) => {
      const parameter = key === null ? undefined : byKey.get(key);
      return parameter ? [{ column, parameter }] : [];
    },
  );
  // Each column keeps room for its content (a picture beside its button); what doesn't fit scrolls sideways with its header.
  const widths = [...columns.map(({ parameter }) => parameter.kind === 'image' ? 152 : 120), ...(props.outcomes ? [120] : [])];
  const template = {
    gridTemplateColumns: `34px ${widths.map(width => `minmax(${width}px, 1fr)`).join(' ')}`,
  };
  // The sides, the row number, and each column with the gap before it (`.dcf-tr`).
  const tableWidth = widths.reduce((sum, width) => sum + 12 + width, 32 + 34);
  const end = Math.min(props.length, range.start + range.count);
  useLayoutEffect(() => {
    if (editing && (editing.index < range.start || editing.index >= end || editing.source !== props.bulk.source)) {
      setEditing(null);
    }
  }, [editing, range.start, end, props.bulk.source]);
  const visibleRows: ReactNode[] = [];
  for (let index = range.start; index < end; index++) {
    const record = props.recordAt(index);
    if (!record) continue;
    const entry = props.entryAt(index);
    const failed = entry && !entry.applied.ok ? entry.applied : null;
    const result = bulkRowResult(props.outcomes, index, failed);
    visibleRows.push(
      <div
        key={index}
        role="row"
        className={`dcf-tr${index === props.selected ? ' on' : ''}${failed ? ' err' : ''}`}
        style={{
          ...template,
          top: index * ROW_HEIGHT,
          height: ROW_HEIGHT,
        }}
        onClick={() => props.onSelect(index)}
      >
        <span role="cell" className="n">
          {index + 1}
        </span>
        {columns.map(({ column, parameter }) => {
          const name = say('plugins.design.ui.row3', 'Row {value} {column}', { value: index + 1, column });
          if (parameter.kind === 'image') return (
            <span key={column} role="cell">
              <BulkPictureCell {...props} index={index} column={column} parameter={parameter}
                value={entry?.row.values[parameter.key]} disabled={props.creating || props.outcomes?.[index] !== undefined} />
            </span>
          );
          const text = bulkCellText(record[column]);
          if (editing?.index === index && editing.column === column && editing.source === props.bulk.source) {
            return (
              <span key={column} role="cell">
                <BulkTextCellInput
                  source={props.bulk.source}
                  className="dcf-cell"
                  name={name}
                  text={text}
                  disabled={props.creating}
                  onChange={props.onCellChange}
                  onEdit={value => props.onEdit(index, column, value)}
                  onFinish={() => setEditing(null)}
                />
              </span>
            );
          }
          const missing = failed?.key === parameter.key && !text.trim();
          return (
            <span key={column} role="cell">
              <button
                type="button"
                disabled={props.creating || props.outcomes?.[index] !== undefined}
                className={`dcf-cellv${missing ? ' miss' : ''}`}
                aria-label={name}
                onClick={() => setEditing({ index, column, source: props.bulk.source })}
              >
                {parameter.kind === 'color' && text ? (
                  <i className="sw" style={{ background: text }} />
                ) : null}
                {missing
                  ? say('plugins.design.ui.missing', 'Missing {parameter}', { parameter: inSentence(parameter.label) })
                  : text || '—'}
              </button>
            </span>
          );
        })}
        {props.outcomes ? <span role="cell" className="dcf-row-result" title={result}>{result}</span> : null}
      </div>,
    );
  }
  return (
    <div className="dcf-grid" role="table" aria-label={say('plugins.design.ui.rows', 'Rows')}>
      <div className="gh">
        <b>{say('plugins.design.ui.rows', 'Rows')}</b>
        <span>{sayCount(props.length, ['plugins.design.ui.1Row', '1 row'], ['plugins.design.ui.rows2', '{count} rows'])}{props.outcomes ? null : say('plugins.design.ui.pressACellToEdit', ' · press a cell to edit')}</span>
        {props.outcomes ? null : <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.addRow', 'Add row')} title={say('plugins.design.ui.addRow', 'Add row')} disabled={props.creating} onClick={props.onAddRow}><DesignIcon name="plus" /></button>}
      </div>
      <div
        ref={scrollRef}
        className="dcf-rows"
        role="rowgroup"
        onScroll={onScroll}
      >
        <div className="dcf-th" role="row" style={{ ...template, minWidth: tableWidth }}>
          <span role="columnheader" />
          {columns.map(({ column, parameter }) => (
            <span key={column} role="columnheader" title={column}>
              <span>{column}</span>
              {'required' in parameter && parameter.required && props.formatParameters.includes(parameter) ? (
                <i aria-label="required">*</i>
              ) : null}
            </span>
          ))}
          {props.outcomes ? <span role="columnheader">{say('plugins.design.ui.saveStatus', 'Save status')}</span> : null}
        </div>
        <div
          className="win"
          style={{ height: props.length * ROW_HEIGHT, minWidth: tableWidth }}
        >
          {visibleRows}
        </div>
      </div>
    </div>
  );
}

function BulkPhoneCells(props: BulkPictureControls & {
  index: number;
  source: DesignBulkSource;
  mapping: DesignBulkMapping;
  record: DesignBulkRecord;
  row: DesignBulkRow | undefined;
  onCellChange: () => void;
  onEdit: (index: number, column: string, value: string) => void;
}) {
  const { index, mapping, record, onEdit } = props;
  return <section aria-label={say('plugins.design.ui.editRow', 'Edit row {value}', { value: index + 1 })}>
    {Object.entries(mapping).flatMap(([column, key]) => {
      if (key === null) return [];
      const parameter = props.work.parameters?.find(candidate => candidate.key === key);
      if (parameter?.kind === 'image') return <BulkPictureCell key={column} {...props} index={index}
        column={column} parameter={parameter} value={props.row?.values[key]} />;
      return <label key={column} className="dcf-fld">
        <span className="l">{column}</span>
        <BulkTextCellInput
          source={props.source}
          className="dcf-in"
          name={say('plugins.design.ui.row3', 'Row {value} {column}', { value: index + 1, column })}
          text={bulkCellText(record[column])}
          onChange={props.onCellChange}
          onEdit={value => onEdit(index, column, value)}
        />
      </label>;
    })}
  </section>;
}

/** The phone's rows: number, first text and second text, windowed; a press picks the slide. */
function BulkPhoneRows(props: {
  outcomes: BulkOutcomes | undefined;
  length: number;
  entryAt: (index: number) => BulkEntry | undefined;
  parameters: readonly DesignParameterV1[];
  selected: number;
  onSelect: (index: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const { range, onScroll } = useDesignRowWindow(scrollRef, PHONE_ROW_HEIGHT);
  const texts = props.parameters.filter(
    (parameter) => parameter.kind === 'text',
  );
  const end = Math.min(props.length, range.start + range.count);
  const visible: ReactNode[] = [];
  for (let index = range.start; index < end; index++) {
    const entry = props.entryAt(index);
    if (!entry) continue;
    const failed = entry.applied.ok ? null : entry.applied;
    const result = bulkRowResult(props.outcomes, index, failed);
    const [first, second] = texts
      .map((parameter) => entry.row.values[parameter.key])
      .map((value) => (typeof value === 'string' ? value : ''));
    const missing = failed
      ? props.parameters.find((parameter) => parameter.key === failed.key)
          ?.label
      : undefined;
    visible.push(
      <button
        key={index}
        type="button"
        aria-label={say('plugins.design.ui.selectRow', 'Select row {value}', { value: index + 1 })}
        aria-description={result}
        aria-pressed={index === props.selected}
        className={`dcf-prow${index === props.selected ? ' on' : ''}${failed ? ' err' : ''}`}
        style={{
          top: index * PHONE_ROW_HEIGHT,
          height: PHONE_ROW_HEIGHT,
        }}
        onClick={() => props.onSelect(index)}
      >
        <span className="n">{index + 1}</span>
        <span className="x">
          <b>
            {failed && missing && !first
              ? say('plugins.design.ui.missing2', '{missing} missing', { missing })
              : first || '—'}
          </b>
          <span>{result ?? second}</span>
        </span>
      </button>,
    );
  }
  return (
    <div
      ref={scrollRef}
      className="dcf-rows dcf-prows"
      role="group"
      aria-label={say('plugins.design.ui.rows', 'Rows')}
      onScroll={onScroll}
    >
      <div
        className="win"
        style={{ height: props.length * PHONE_ROW_HEIGHT }}
      >
        {visible}
      </div>
    </div>
  );
}

/* ───────── the Fill surface ───────── */

export function DesignFill(props: {
  work: DesignWorkV1;
  title: string;
  controls: DesignFillControls;
  chrome: 'studio' | 'touch';
  copyText?: ((text: string) => Promise<void>) | undefined;
  /** Start a new format from the frame selected before opening Fill. */
  sourceFrameId?: string | undefined;
  /** The editor's theme mode, for a frame whose row sets none. */
  modeId: string | null;
  resolveAsset?: (assetId: string) => string | null;
  fonts?: readonly DesignFontFace[];
  /** The Fill | Design switch the editor owns; the phone draws it in its top bar. */
  modeSwitch: ReactNode;
  /** The phone's Back returns to Design. */
  onBack: () => void;
  /** Where the Studio's header keeps Export / Code; the phone has it in More. */
  exportSlot?: HTMLElement | null;
  onShare?: (() => void) | undefined;
}) {
  const { work, controls } = props;
  const { draft } = controls;
  const media = controls.media;
  const fill = useSyncExternalStore(draft.subscribe, draft.getSnapshot);
  const { kind, perRow, creating, formatKey, submitted: batch, values, fileNames, imageRead, sendingSocial, socialError } = fill;
  const readingImage = imageRead?.status === 'reading';
  const [addingFormat, setAddingFormat] = useState(false);
  const [sheet, setSheet] = useState<'more' | 'export' | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string>();
  const [selected, setSelected] = useState(0);
  const [editingPhoneRow, setEditingPhoneRow] = useState(false);
  const [bulkSetupOpen, setBulkSetupOpen] = useState(Boolean(fill.bulkImportProblem));
  const resetBulkSelection = () => {
    setSelected(0);
    setEditingPhoneRow(false);
  };
  const phoneFormats = useRef<HTMLDivElement>(null);
  const phonePager = useRef<HTMLElement>(null);
  const source = useMemo(() => sourceFrames(work), [work]);
  const sourcePlacements = useMemo(() => fillPlacements(work, source), [work, source]);
  const bulkWork = batch?.work ?? work;
  const bulkMedia = batch ? batch.media : media;
  const bulkFonts = batch ? batch.fonts : props.fonts;
  const hasSubmittedBatch = batch !== undefined;
  const bulkResolveAsset = useMemo(() => hasSubmittedBatch
    ? designImageResolver(() => bulkMedia?.assets)
    : props.resolveAsset, [hasSubmittedBatch, bulkMedia, props.resolveAsset]);
  const bulkPlacements = useMemo(() => bulkWork === work ? sourcePlacements
    : fillPlacements(bulkWork, sourceFrames(bulkWork)), [bulkWork, work, sourcePlacements]);
  const bulkFormat = batch
    ? bulkPlacements.find(placement => placement.sourceFrameId === batch.request.frameIds?.[0]
      && placement.viewport.id === batch.request.viewportId)
    : bulkPlacements.find(placement => placement.key === formatKey) ?? bulkPlacements[0];
  const formatFrameId = bulkFormat?.sourceFrameId ?? '';
  const bulkInput = useMemo(() => fill.bulk && batch?.mapping ? { ...fill.bulk, mapping: batch.mapping } : fill.bulk,
    [fill.bulk, batch?.mapping]);
  const bulk = useBulk(bulkWork, bulkMedia, draft, bulkInput, formatFrameId, batch);
  const loadBulk: LoadBulkRows = (text, name, sourceParameters) => {
    if (!bulk.load(text, name, sourceParameters)) return false;
    resetBulkSelection();
    return true;
  };
  // Retry the refused rows and rows left out initially that now validate against the admitted source.
  const retryRows = useMemo(() => batch?.outcomes.flatMap((row, index) =>
    (row ? row.status === 'failed' : !bulk.failedByIndex.has(index)) ? [index] : []) ?? [], [batch, bulk.failedByIndex]);
  const createdCount = useMemo(() => batch?.outcomes.filter(row => row?.status === 'created').length ?? 0, [batch]);
  const parameters = bulk.parameters;
  const singleFill = useMemo(() => projectDesignFill(work), [work]);
  const bulkFill = useMemo(() => projectDesignFill(bulkWork, [formatFrameId]), [formatFrameId, bulkWork]);
  const visibleParameters = singleFill.visibleParameters(values);

  // Single: the typed row through the owner, deferred so typing stays ahead of the preview.
  const deferred = useDeferredValue(values);
  const single = useMemo(
    () => applyRow(work, media, { values: { ...deferred } }),
    [work, media, deferred],
  );
  const lastGood = useRef<Extract<Applied, { ok: true }> | null>(null);
  if (single.ok) lastGood.current = single;
  const shown = single.ok ? single : lastGood.current;

  const failure = useMemo(
    () => bulkFailure(bulk.failedByIndex, parameters),
    [bulk.failedByIndex, parameters],
  );
  const create = (request: DesignFillCreateRequest) => {
    draft.set({ creating: true });
    void controls.onCreate(request).finally(() => draft.set({ creating: false }));
  };
  const createSingle = () => {
    const title = rowTitle(visibleParameters, values, singleFill.values);
    create({
      title: title ?? props.title,
      rows: [{ ...(title ? { title } : {}), values: { ...values } }],
    });
  };
  const sendFilledFormats = () => {
    const result = applyRow(work, media, { values: { ...values } });
    if (!result.ok) return;
    void draft.sendToSocial(async () => {
      const formats = fillPlacements(work, result.frames).map(({ sourceFrameId, frameId, viewport }) => {
        const frame = result.work.frames[frameId]!;
        const modeId = frame.modeId ?? props.modeId ?? work.themeModes[0]?.id;
        const scene = resolveDesignRenderScene(result.work, {
          frameId, frameRevision: frame.frameRevision, viewportId: viewport.id, ...(modeId ? { modeId } : {}),
        });
        if (!scene.ok) throw new Error(say('plugins.design.ui.thePreviewFormatIsUnavailable', 'The preview format is unavailable.'));
        return {
          target: { frameId: sourceFrameId, frameRevision: work.frames[sourceFrameId]!.frameRevision,
            viewportId: viewport.id, ...(modeId ? { modeId } : {}) },
          scene: { frame: scene.frame, viewport: scene.viewport, ...(scene.tokens ? { tokens: scene.tokens } : {}),
            ...(result.media ? { assets: result.media.assets } : {}) },
        };
      });
      return controls.onSendToSocial!(work, formats, { ...values });
    });
  };
  const createBulk = () => {
    const inputRows = bulk.bulk;
    if (!inputRows || !bulkFormat) return;
    const rows = bulk.collectRows();
    const sent = rows.flatMap((_row, index) => bulk.failedByIndex.has(index) ? [] : [index]);
    const request: DesignFillCreateRequest = {
      // One new design stands beside its source; a design per row carries its row's name.
      title: perRow ? props.title : say('plugins.design.ui.copy2', '{title} copy', { title: props.title }),
      rows: sent.map(index => rows[index]!),
      frameIds: [formatFrameId],
      viewportId: bulkFormat.viewport.id,
      ...(perRow ? { output: 'per-row' } : rows.length > 1 ? { destination: 'copy' } : {}),
    };
    draft.cancelBulkFileRead();
    draft.set({ creating: true });
    void controls.onCreate(request).then(settled => {
      if (!settled || draft.getSnapshot().bulk?.source !== inputRows.source) return;
      const outcomes: (DesignBulkRowOutcome | undefined)[] = rows.map(() => undefined);
      for (const outcome of settled.outcomes) {
        const rowIndex = sent[outcome.rowIndex];
        if (rowIndex !== undefined) outcomes[rowIndex] = { ...outcome, rowIndex };
      }
      const mapping = sent.length === rows.length ? inputRows.mapping
        : submittedBulkMapping(inputRows.mapping, designFillParameters(settled.work, request.frameIds));
      draft.set({ submitted: { ...settled, request: { ...request, rows }, outcomes, mapping } });
    }).finally(() => draft.set({ creating: false }));
  };
  const retryBulk = () => {
    if (!batch) return;
    draft.cancelBulkFileRead();
    draft.set({ creating: true });
    const rows = [...batch.request.rows];
    for (const index of retryRows) {
      const refused = batch.outcomes[index];
      rows[index] = refused ? { ...rows[index]!, title: refused.title } : bulk.entryAt(index)!.row;
    }
    void batch.retry({ ...batch.request, rows: retryRows.map(index => rows[index]!) }).then(outcomes => {
      if (!outcomes || draft.getSnapshot().submitted !== batch) return;
      const updated = [...batch.outcomes];
      for (const outcome of outcomes) {
        const rowIndex = retryRows[outcome.rowIndex];
        if (rowIndex !== undefined) updated[rowIndex] = { ...outcome, rowIndex };
      }
      draft.set({ submitted: { ...batch, request: { ...batch.request, rows }, outcomes: updated } });
    }).finally(() => draft.set({ creating: false }));
  };
  const downloadBulkPngs = () => {
    if (!bulkFormat) return;
    const viewportId = bulkFormat.viewport.id;
    setDownloading(true);
    setDownloadError(undefined);
    const modeId = props.modeId ?? undefined;
    function* images() {
      for (let index = 0; index < bulk.length; index++) {
        const applied = bulk.entryAt(index)?.applied;
        if (!applied?.ok) continue;
        const frame = applied.work.frames[applied.frames[0]!.frameId]!;
        const activeMode = frame.modeId ?? modeId;
        const scene = resolveDesignRenderScene(applied.work, {
          frameId: frame.frameId, frameRevision: frame.frameRevision, viewportId,
          ...(activeMode ? { modeId: activeMode } : {}),
        });
        if (!scene.ok) throw new Error(say('plugins.design.ui.thePreviewFormatIsUnavailable', 'The preview format is unavailable.'));
        yield { path: `${index + 1}.png`, png: () => rasterizeMountedDesignFrame(document, {
          frame: scene.frame, viewport: scene.viewport, tokens: scene.tokens ?? {}, ...applied.media,
        }, { scale: 1, mime: 'image/png' }) };
      }
    }
    void designPngArchive(images()).then(archive => saveDesignFile('slides.zip', archive)).catch(error => {
      setDownloadError(errorMessage(error, say('plugins.design.ui.thePngsCouldNotBe', 'The PNGs could not be downloaded.')));
    }).finally(() => setDownloading(false));
  };
  const phone = props.chrome === 'touch';
  const kindSwitch = (
    <Segmented
      name={say('plugins.design.ui.singleOrBulk', 'Single or Bulk')}
      value={kind}
      options={[
        ['single', say('plugins.design.ui.single', 'Single')],
        ['bulk', say('plugins.design.ui.bulk', 'Bulk')],
      ]}
      onPick={kind => draft.set({ kind })}
    />
  );
  const fields = visibleParameters.map((parameter) => (
              <DesignParameterField
      key={parameter.key}
      parameter={parameter}
      work={work}
      value={values[parameter.key] ?? singleFill.values.get(parameter.key)}
      readingImage={readingImage ? imageRead?.key === parameter.key ? 'here' : 'elsewhere' : undefined}
      {...(imageRead?.key === parameter.key && imageRead.status === 'failed'
        ? { error: say('plugins.design.ui.couldNotBeRead2', 'Could not be read') }
        : !single.ok && single.key === parameter.key ? { error: single.reason } : {})}
      {...(fileNames[parameter.key]
        ? { fileName: fileNames[parameter.key] }
        : {})}
      {...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {})}
      onValue={(value) =>
        draft.set({ values: { ...draft.getSnapshot().values, [parameter.key]: value } })
      }
      onImage={(file) => draft.replaceImage(parameter.key, file)}
    />
  ));
  // A refusal that names no parameter (a frame the template cannot fill) is said once, above Create.
  const singleProblem =
    !single.ok && !visibleParameters.some((parameter) => parameter.key === single.key)
      ? single.reason
      : null;
  const createDesign = (
    <button
      type="button"
      className="dce-btn primary"
      disabled={!single.ok || creating || readingImage}
      onClick={createSingle}
    >
      {creating ? say('plugins.design.ui.creating', 'Creating…') : say('plugins.design.ui.createDesign', 'Create design')}
    </button>
  );
  const sendToSocial = controls.onSendToSocial ? <>
    {socialError ? <p className="dcf-err" role="alert">{socialError}</p> : null}
    <button type="button" className="dce-btn secondary" disabled={!single.ok || sendingSocial || readingImage}
      onClick={sendFilledFormats}><DesignIcon name="share" size={14} />{sendingSocial ? say('plugins.design.ui.preparingFormats', 'Preparing formats…') : say('plugins.design.ui.sendToSocial', 'Send to Social')}</button>
  </> : null;
  const slides = bulk.length;
  // A row with a missing or wrong value stays behind, named above the button; the others go on.
  const ready = slides - failure.failedCount;
  const askAgent = controls.onAskAgent ? (
    <button type="button" className="dcf-ask" aria-label={say('plugins.design.ui.askAgentToFillRows', 'Ask agent to fill rows')} onClick={() => controls.onAskAgent?.(formatFrameId)}>
      <DesignIcon name="sparkle" size={14} />
      <span className="x">
        <b>{say('plugins.design.ui.askAgentToFillRows', 'Ask agent to fill rows')}…</b>
        <span>{say('plugins.design.ui.anAgentDraftsTheRows', 'An agent drafts the rows with you')}</span>
      </span>
      <DesignIcon name="chevR" size={12} />
    </button>
  ) : null;
  const addRow = !batch && (
    <button type="button" className="dce-btn ghost" disabled={creating} onClick={bulk.addRow}>{say('plugins.design.ui.addRow', 'Add row')}</button>
  );
  const bulkPictureControls: BulkPictureControls = {
    fillStart: bulkFill.values,
    work: bulkWork, resolveAsset: bulkResolveAsset, replacePicture: bulk.replacePicture,
    pictureStatus: bulk.pictureStatus, readingPicture: bulk.readingPicture,
  };
  const phoneRecord = editingPhoneRow && !creating && !batch?.outcomes[selected] ? bulk.recordAt(selected) : undefined;
  const outputChoice = !batch && controls.canCreatePerRow && slides > 0 ? (
    <Segmented name={say('plugins.design.ui.bulkOutput', 'Bulk output')} value={perRow ? 'per-row' : 'single-work'}
      options={[['single-work', say('plugins.design.ui.oneWork', 'One design')], ['per-row', say('plugins.design.ui.oneWorkPerRow', 'One design per row')]]}
      onPick={output => draft.set({ perRow: output === 'per-row' })} />
  ) : null;
  const bulkMapping = !batch && bulk.bulk
    ? <BulkMapping bulk={bulk.bulk} parameters={parameters} onMap={bulk.map} />
    : null;
  const downloadSlides = slides ? <>
    {downloadError ? <p className="dcf-err" role="alert">{downloadError}</p> : null}
    <button type="button" className="dce-btn secondary" disabled={!ready || downloading || bulk.readingPicture} onClick={downloadBulkPngs}>
      {downloading ? say('plugins.design.ui.preparingPngs', 'Preparing PNGs…') : say('plugins.design.ui.downloadPngs', 'Download PNGs')}
    </button>
  </> : null;
  const selectedResult = batch?.outcomes[selected] && bulkRowResult(batch.outcomes, selected);
  const createSlides = batch ? <>
    <p className="dcf-bulk-status" role="status">{sayCount(createdCount, ['plugins.design.ui.1DesignCreated', '1 design created'], ['plugins.design.ui.designsCreated', '{count} designs created'])}</p>
    {selectedResult && batch.outcomes[selected]?.status !== 'created' ? (
      <p className="dcf-bulk-status">{selectedResult}</p>
    ) : null}
    <button type="button" className="dce-btn secondary" disabled={creating} onClick={() => {
      bulk.clear();
      resetBulkSelection();
    }}>{say('plugins.design.ui.newBatch', 'New batch')}</button>
    {retryRows.length ? (
      <button type="button" className="dce-btn primary" disabled={creating || bulk.readingPicture} onClick={retryBulk}>
        {creating ? say('plugins.design.ui.creating', 'Creating…') : sayCount(retryRows.length, ['plugins.design.ui.retry1FailedRow', 'Retry 1 failed row'], ['plugins.design.ui.retryFailedRows', 'Retry {count} failed rows'])}
      </button>
    ) : null}
  </> : (
    <button
      type="button"
      className="dce-btn primary"
      disabled={!ready || creating || bulk.readingPicture}
      onClick={createBulk}
    >
      {creating ? say('plugins.design.ui.creating', 'Creating…') : slides
          ? perRow ? sayCount(ready || slides, ['plugins.design.ui.create1Design', 'Create 1 design'], ['plugins.design.ui.createDesigns', 'Create {count} designs'])
            : sayCount(ready || slides, ['plugins.design.ui.create1Slide', 'Create 1 slide'], ['plugins.design.ui.createSlides', 'Create {count} slides'])
          : say('plugins.design.ui.createSlides2', 'Create slides')}
    </button>
  );
  const sourceFrameId = props.sourceFrameId ?? source[0]?.sourceFrameId;
  const frames = useMemo(() => shown ? fillPlacements(work, shown.frames) : sourcePlacements, [work, shown, sourcePlacements]);
  const preview = shown ?? { work };
  // Export shows what Fill does: these values, or the selected row in the format of the strip. A refused value has no design.
  const selectedEntry = bulk.entryAt(selected);
  const exportsRow = kind === 'bulk';
  const exportValues = exportsRow ? selectedEntry?.applied.ok && !bulk.readingPicture ? selectedEntry.row.values : undefined
    : single.ok && !readingImage ? deferred : undefined;
  const exportBody = (values: DesignBulkRow['values']) => {
    // A phone shows one format at a time, so that one is exported.
    const swipe = phoneFormats.current;
    const swiped = phone && swipe?.clientWidth ? frames[Math.round(Math.abs(swipe.scrollLeft) / swipe.clientWidth)] : undefined;
    const format = exportsRow ? bulkFormat : swiped ?? frames.find(frame => frame.sourceFrameId === sourceFrameId) ?? frames[0];
    const sourceBatch = exportsRow ? batch : undefined;
    return format ? <FilledExport work={exportsRow ? bulkWork : work} media={exportsRow ? bulkMedia : media}
      values={values} frameId={format.sourceFrameId} viewportId={format.viewport.id} oneFrame={exportsRow}
      filledExports={sourceBatch?.filledExports ?? controls.filledExports} copyText={props.copyText} modeId={props.modeId}
      resolveAsset={exportsRow ? bulkResolveAsset : props.resolveAsset} fonts={exportsRow ? bulkFonts : props.fonts} /> : null;
  };
  const availableFormats = useMemo(() => {
    const formats = designFormatRows(work);
    if (sourceFrameId && work.frames[sourceFrameId]?.viewportId === undefined) {
      return formats.filter(row => !row.on && !row.custom);
    }
    const fixed = new Set(Object.values(work.frames).map(frame => frame.viewportId));
    return formats.filter(row => !fixed.has(row.id));
  }, [work, sourceFrameId]);
  const onAddFormat = controls.onAddFormat;
  const addFormat = onAddFormat && sourceFrameId && availableFormats.length ? (
    <DesignMenu label={say('plugins.design.ui.addAFormat', 'Add a format')} triggerLabel={say('plugins.design.ui.addAFormat', 'Add a format')}
      trigger={phone ? say('plugins.design.ui.addAFormat', 'Add a format') : <>
        <DesignIcon name="viewport" size={18} />
        <b>{say('plugins.design.ui.addAFormat', 'Add a format')}</b>
        <span>{availableFormats.slice(0, 3).map(designPresetName).join(', ')}{availableFormats.length > 3 ? '…' : ''}</span>
      </>} triggerClassName={phone ? 'dce-btn secondary' : 'dcf-addfmt'}
      disabled={addingFormat}>
      {close => availableFormats.map(({ id, name, width, height }) => (
        <button key={id} type="button" role="menuitem" className="dce-mi2" onClick={() => {
          close();
          setAddingFormat(true);
          const viewport = work.viewports.find(viewport => viewport.id === id) ?? { id, name, width, height };
          void onAddFormat(sourceFrameId, viewport).finally(() => setAddingFormat(false));
        }}>{designPresetName({ id, name })}</button>
      ))}
    </DesignMenu>
  ) : null;
  const formatName = ({ sourceFrameId, viewport }: FillPlacement) => {
    const title = work.nodes[sourceFrameId]?.title ?? say('plugins.design.ui.frame', 'Frame');
    if (work.frames[sourceFrameId]?.viewportId) return title;
    return source.length > 1 ? `${title} · ${viewport.name}` : viewport.name;
  };
  const formatPicker =
    !batch && bulkFormat && sourcePlacements.length > 1 ? (
      <div className="dcf-fld">
        <span className="l">{say('plugins.design.ui.format', 'Format')}</span>
        <DesignMenu
          label={say('plugins.design.ui.format', 'Format')}
          triggerLabel={say('plugins.design.ui.format2', 'Format: {Frame}', { Frame: formatName(bulkFormat) })}
          disabled={creating}
          triggerClassName="dce-f dce-fmtpick"
          menuClassName="dce-fmtmenu"
          trigger={
            <>
              <span className="v">
                {formatName(bulkFormat)}
              </span>
              <DesignIcon name="chevD" size={12} />
            </>
          }
        >
          {(close) =>
            sourcePlacements.map((placement) => (
              <button
                key={placement.key}
                type="button"
                role="menuitemradio"
                aria-checked={placement.key === bulkFormat.key}
                className={`dce-mi2${placement.key === bulkFormat.key ? ' on' : ''}`}
                onClick={() => {
                  close();
                  draft.set({ formatKey: placement.key });
                }}
              >
                <span className="t">{formatName(placement)}</span>
                <span className="c">
                  {placement.viewport.width} × {placement.viewport.height}
                </span>
              </button>
            ))
          }
        </DesignMenu>
      </div>
    ) : null;
  const bulkError = failure.message ? (
    <p className="dcf-err line" role="alert">
      <DesignIcon name="warn" size={14} />
      {failure.message}
    </p>
  ) : null;
  // On a phone the rows come first. What they come from and what they become is set up once, one press away.
  const phoneSetupShown = !bulk.bulk || bulkSetupOpen;
  const phoneSource = <>
    <BulkSourceCard bulk={bulk.bulk} fillDraft={draft} problem={fill.bulkImportProblem} onLoad={loadBulk} compact />
    {askAgent}
  </>;
  const phoneOutput = <>{formatPicker}{outputChoice}{bulkMapping}</>;
  const stripProps = {
    work: bulkWork,
    media: bulkMedia,
    length: bulk.length,
    entryAt: bulk.entryAt,
    selected,
    onSelect: setSelected,
    modeId: props.modeId,
    ...(bulkResolveAsset ? { resolveAsset: bulkResolveAsset } : {}),
    ...(bulkFonts ? { fonts: bulkFonts } : {}),
  };

  if (phone) {
    return (
      <div className="dcf dcf-phone">
        <DesignStylesheet css={DESIGN_FILL_CSS} />
        <DesignTouchTopBar title={props.title} center={props.modeSwitch} onBack={props.onBack} onMore={() => setSheet('more')} />
        {kind === 'single' ? (
          <>
            <div className="dcf-hero">
              <div className="dcf-swipe" aria-label={say('plugins.design.ui.formats', 'Formats')} ref={phoneFormats}
                onScroll={event => {
                  const viewport = event.currentTarget;
                  if (!viewport.clientWidth) return;
                  // The scroller owns which format is visible, including when a person swipes.
                  const index = Math.round(Math.abs(viewport.scrollLeft) / viewport.clientWidth);
                  const next = phonePager.current?.children.item(index);
                  const current = phonePager.current?.querySelector('[aria-current="true"]');
                  if (!next || next === current) return;
                  current?.removeAttribute('aria-current');
                  next.setAttribute('aria-current', 'true');
                }}>
                {frames.map((frame) => (
                  <figure key={frame.key} className="cell">
                    <FramePreview
                      applied={preview}
                      frameId={frame.frameId}
                      viewport={frame.viewport}
                      modeId={props.modeId}
                      width={Math.min(
                        350,
                        formatWidth(frame.viewport, {
                          width: 350,
                          height: 180,
                        }),
                      )}
                      media={media}
                      {...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {})}
                      {...(props.fonts ? { fonts: props.fonts } : {})}
                    />
                    <figcaption>
                      <b>{work.nodes[frame.sourceFrameId]?.title ?? say('plugins.design.ui.frame', 'Frame')}</b> ·{' '}
                      {frame.viewport.width} × {frame.viewport.height}
                    </figcaption>
                  </figure>
                ))}
              </div>
              <div className="dcf-format-actions">
                {frames.length > 1 ? (
                  <nav className="dcf-pager" aria-label={say('plugins.design.ui.formatPreviews', 'Format previews')} ref={phonePager}>
                    {frames.map(({ key, sourceFrameId, viewport }, index) => (
                      <button key={key} type="button" aria-label={work.frames[sourceFrameId]?.viewportId
                        ? work.nodes[sourceFrameId]?.title ?? say('plugins.design.ui.frame', 'Frame')
                        : viewport.name}
                        aria-current={index === 0 ? 'true' : undefined}
                        onClick={() => phoneFormats.current?.children.item(index)?.scrollIntoView({ block: 'nearest', inline: 'start' })} />
                    ))}
                  </nav>
                ) : null}
                {addFormat}
              </div>
            </div>
            <DesignSheet label={say('plugins.design.ui.fillParameters', 'Fill parameters')} detent="medium">
              <div className="dce-sheethead">
                <b>{say('plugins.design.ui.fillParameters', 'Fill parameters')}</b>
                <span className="dce-none">
                  {sayCount(frames.length, ['plugins.design.ui.1Format', '1 format'], ['plugins.design.ui.formats2', '{count} formats'])}
                </span>
              </div>
              <div className="dcf-body">
                {kindSwitch}
                {fields}
                {singleProblem ? (
                  <p className="dcf-err" role="alert">
                    {singleProblem}
                  </p>
                ) : null}
              </div>
              <div className="dcf-foot">{sendToSocial}{createDesign}</div>
            </DesignSheet>
          </>
        ) : (
          <>
            {bulk.bulk && bulkFormat ? (
              <BulkStrip
                {...stripProps}
                format={bulkFormat}
                width={SLIDE_WIDTH.touch}
                className="phone"
              />
            ) : null}
            <DesignSheet label={say('plugins.design.ui.rows', 'Rows')} detent={phoneSetupShown ? 'large' : 'medium'}>
              <div className="dce-sheethead">
                <b>{say('plugins.design.ui.rows', 'Rows')}</b>
                {bulk.bulk ? (
                  <span className="dce-none">{bulk.bulk.source.name}</span>
                ) : null}
              </div>
              <div className="dcf-body">
                {kindSwitch}
                {bulkError}
                {bulk.bulk ? (
                  <BulkPhoneRows
                    outcomes={batch?.outcomes}
                    length={bulk.length}
                    entryAt={bulk.entryAt}
                    parameters={parameters}
                    selected={selected}
                    onSelect={index => {
                      setSelected(index);
                      setEditingPhoneRow(true);
                    }}
                  />
                ) : null}
                {phoneRecord && bulk.bulk ? <BulkPhoneCells key={selected} index={selected} source={bulk.bulk.source}
                  {...bulkPictureControls} mapping={bulk.bulk.mapping} record={phoneRecord}
                  row={bulk.entryAt(selected)?.row} onCellChange={draft.cancelBulkFileRead} onEdit={bulk.edit} /> : null}
                {bulk.bulk ? <>
                  <div className="dcf-acts">{addRow}</div>
                  <details className="dcf-setup" open={bulkSetupOpen} onToggle={event => setBulkSetupOpen(event.currentTarget.open)}>
                    <summary>{say('plugins.design.ui.bulkSetup', 'Source and output')}<DesignIcon name="chevD" size={16} /></summary>
                    <div className="in">{phoneSource}{phoneOutput}</div>
                  </details>
                </> : <>
                  {phoneSource}
                  <div className="dcf-acts">{addRow}</div>
                  {phoneOutput}
                </>}
              </div>
              <div className="dcf-foot">{downloadSlides}{createSlides}</div>
            </DesignSheet>
          </>
        )}
        {sheet === 'more' ? <DesignSheet label={say('plugins.design.ui.more', 'More')} title={say('plugins.design.ui.more', 'More')} detent="fit" onClose={() => setSheet(null)}>
          <div className="dce-worksheet">
            {props.onShare ? <button type="button" className="dce-mi2" onClick={() => { setSheet(null); props.onShare?.(); }}><DesignIcon name="share" />{say('plugins.design.ui.share', 'Share')}</button> : null}
            <button type="button" className="dce-mi2" disabled={!exportValues} onClick={() => setSheet('export')}><DesignIcon name="code" />{say('plugins.design.ui.exportCode', 'Export / Code')}</button>
          </div>
        </DesignSheet> : null}
        {sheet === 'export' && exportValues ? <DesignSheet label={say('plugins.design.ui.export', 'Export')} title={say('plugins.design.ui.export', 'Export')} detent="large" onClose={() => setSheet(null)}>
          {exportBody(exportValues)}
        </DesignSheet> : null}
      </div>
    );
  }

  return (
    <div className="dce-main dcf">
      <DesignStylesheet css={DESIGN_FILL_CSS} />
      {props.exportSlot ? createPortal(
        <DesignExportMenu disabled={!exportValues}>{() => exportValues ? exportBody(exportValues) : null}</DesignExportMenu>,
        props.exportSlot) : null}
      <aside
        className="dcf-pane"
        aria-label={kind === 'single' ? say('plugins.design.ui.fillParameters', 'Fill parameters') : say('plugins.design.ui.bulkRows', 'Bulk rows')}
      >
        <div className="dcf-body">
          {kindSwitch}
          {kind === 'single' ? (
            <>
              <div className="dcf-head">
                <b>{say('plugins.design.ui.fillParameters', 'Fill parameters')}</b>
                <span>
                  {sayCount(visibleParameters.length, ['plugins.design.ui.1ParameterEveryFormatUpdates', '1 parameter · every format updates live'],
                    ['plugins.design.ui.parametersEveryFormatUpdatesLive', '{count} parameters · every format updates live'])}
                </span>
              </div>
              {fields}
            </>
          ) : (
            <>
              <BulkSourceCard bulk={bulk.bulk} fillDraft={draft} problem={fill.bulkImportProblem} onLoad={loadBulk} />
              {askAgent}
              {!bulk.bulk ? <div className="dcf-acts">{addRow}</div> : null}
              {formatPicker}
              {outputChoice}
              {bulkMapping}
            </>
          )}
        </div>
        <footer className="dcf-foot">
          {kind === 'single' ? (
            <>
              {singleProblem ? (
                <p className="dcf-err line" role="alert">
                  {singleProblem}
                </p>
              ) : null}
              {sendToSocial}
              {createDesign}
            </>
          ) : (
            <>
              {bulkError}
              {downloadSlides}
              {createSlides}
            </>
          )}
        </footer>
      </aside>
      {kind === 'single' ? (
        <div className="dce-canvas dcf-stage">
          <div className="dcf-frames">
            {frames.map((frame) => {
              const { viewport } = frame;
              return (
                <figure key={frame.key} className="dcf-fr">
                  <figcaption>
                    <b>{work.nodes[frame.sourceFrameId]?.title ?? say('plugins.design.ui.frame', 'Frame')}</b>
                    <span>
                      {viewport.width} × {viewport.height}
                    </span>
                  </figcaption>
                  <FramePreview
                    applied={preview}
                    frameId={frame.frameId}
                    modeId={props.modeId}
                    viewport={viewport}
                    width={formatWidth(viewport)}
                    media={media}
                    {...(props.resolveAsset ? { resolveAsset: props.resolveAsset } : {})}
                    {...(props.fonts ? { fonts: props.fonts } : {})}
                  />
                </figure>
              );
            })}
            {addFormat}
          </div>
        </div>
      ) : bulk.bulk ? (
        <div className="dcf-bulkstage">
          {bulkFormat && (
            <BulkStrip
              {...stripProps}
              format={bulkFormat}
              width={SLIDE_WIDTH.studio}
              className="dce-canvas"
            />
          )}
          <BulkTable
            {...bulkPictureControls}
            creating={creating}
            outcomes={batch?.outcomes}
            bulk={bulk.bulk}
            length={bulk.length}
            recordAt={bulk.recordAt}
            entryAt={bulk.entryAt}
            parameters={parameters}
            formatParameters={bulkFill.parameters}
            selected={selected}
            onSelect={setSelected}
            onCellChange={draft.cancelBulkFileRead}
            onEdit={bulk.edit}
            onAddRow={bulk.addRow}
          />
        </div>
      ) : (
        <div className="dce-canvas dcf-stage">
          <div className="dce-canvas-empty">
            <b>{say('plugins.design.ui.oneSlidePerRow', 'One slide per row')}</b>
            <span>
              {say('plugins.design.ui.chooseACsvOrJson', 'Choose a CSV or JSON file, or paste rows, to see every slide here.')}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

export const DESIGN_PARAMETER_FIELD_CSS = `
.dcf-fld{display:flex;flex-direction:column;gap:6px;min-width:0}
.dcf-fld > .l{display:flex;align-items:baseline;justify-content:space-between;gap:8px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);font-weight:var(--dce-medium);color:var(--dce-text2)}
.dcf-fld > .l em{font-style:normal;font-weight:var(--dce-regular);color:var(--dce-text3);font-variant-numeric:tabular-nums}
.dcf-edited{display:inline-flex;align-items:center;gap:4px;height:16px;font-weight:var(--dce-regular);font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dcf-edited > i{width:6px;height:6px;border-radius:50%;background:var(--dce-sel)}
.dcf-edited .dce-ib{width:20px;height:20px}
.dcf-swr .dcf-edited{margin-left:auto}
.dcf-in{width:100%;min-height:var(--dce-control-h);padding:7px 12px;border:1px solid var(--dce-border);border-radius:var(--dce-control-r);background:var(--dce-base);color:var(--dce-text);font:inherit;font-size:var(--dce-label-size);line-height:var(--dce-label-line);resize:none;user-select:text;outline:none}
textarea.dcf-in{min-height:76px;padding:8px 12px;line-height:18px}
.dcf-in.mono{font-family:var(--dce-mono);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dcf-in:focus{box-shadow:0 0 0 var(--dce-focus-w) color-mix(in srgb,var(--dce-sel) 45%,transparent);border-color:var(--dce-sel)}
.dcf-in[aria-invalid=true]{border-color:var(--happier-plugin-color-red,#FF3B30)}
.dcf-err{display:flex;align-items:center;gap:6px;margin:0;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--happier-plugin-color-red,#FF3B30)}
.dcf-foot .dcf-err.line{flex-basis:100%}
.dcf-err svg{flex:none}
.dcf-swr{display:flex;align-items:center;justify-content:space-between;gap:12px;min-height:var(--dce-control-h);font-size:var(--dce-label-size)}
.dcf-acc{display:flex;gap:10px;padding:2px}
.dcf-acc button{width:26px;height:26px;border-radius:13px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 16%,transparent)}
.dcf-acc button.on{box-shadow:0 0 0 2px var(--dce-base),0 0 0 3.5px var(--dce-text)}
.dcf-rng{display:flex;align-items:center;gap:10px}
.dcf-rng .dce-range{flex:1}
.dcf-rng .v{min-width:36px;text-align:right;color:var(--dce-text2);font-size:var(--dce-meta-size)}
.dcf-pick{display:flex;align-items:center;gap:12px;padding:8px;border:1px solid var(--dce-border);border-radius:var(--dce-control-r)}
.dcf-pick img,.dcf-pick .ph{width:64px;height:40px;flex:none;border-radius:6px;object-fit:cover;background:var(--dce-field);display:grid;place-items:center;color:var(--dce-text3)}
.dcf-pick .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dcf-pick .x b{font-size:var(--dce-body-size);font-weight:var(--dce-medium);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-pick .x span{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dcf-row-picture{border:0;padding:0;margin:0;min-width:0}
.dcf-row-picture .dcf-pick .x span{display:none}
.dcf-tr .dcf-row-picture .l,.dcf-tr .dcf-row-picture .dcf-pick .x{display:none}
.dcf-tr .dcf-row-picture .dcf-pick{justify-content:space-between;border:0;padding:2px;gap:4px}
.dcf-tr .dcf-row-picture .dcf-pick img,.dcf-tr .dcf-row-picture .dcf-pick .ph{width:24px;height:24px}
.dcf-tr .dcf-row-picture .dcf-err{margin:0}
`;

/** Fill's own layout; controls, fields and sheets come from the editor's stylesheet (`--dce-*`). */
export const DESIGN_FILL_CSS = `
.dcf.dce-main{min-height:0}
.dcf-pane{flex:none;width:316px;display:flex;flex-direction:column;min-height:0;border-right:1px solid var(--dce-divider);background:var(--dce-base)}
.dcf-body{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:14px;padding:16px 16px 20px;scrollbar-width:thin}
.dcf-head{display:flex;flex-direction:column;gap:2px;margin-top:2px}
.dcf-head b{font-size:var(--dce-label-size);line-height:var(--dce-label-line);font-weight:var(--dce-semi)}
.dcf-head span,.dcf-cap{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
${DESIGN_PARAMETER_FIELD_CSS}
.dcf-acts{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.dcf-foot{flex:none;display:flex;flex-wrap:wrap;align-items:center;justify-content:flex-end;gap:8px;padding:12px 16px;border-top:1px solid var(--dce-divider)}
.dcf-foot .dce-btn{flex:1 0 auto;justify-content:center;padding-inline:10px}
.dcf-stage{overflow:auto;touch-action:auto}
.dcf-frames{display:flex;flex-wrap:wrap;align-items:flex-start;gap:48px 40px;padding:48px 36px}
.dcf-fr{margin:0;display:flex;flex-direction:column;gap:6px}
.dcf-fr figcaption,.dcf-slide .cap{display:flex;align-items:baseline;gap:6px;font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3);white-space:nowrap}
.dcf-fr figcaption b,.dcf-slide .cap b{font-weight:var(--dce-semi);color:var(--dce-text)}
.dcf-frb{border-radius:3px;overflow:hidden;background:#fff;box-shadow:0 0 0 1px color-mix(in srgb,var(--dce-text) 9%,transparent),0 1px 3px rgba(0,0,0,.05)}
.dcf-addfmt{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px;width:200px;height:236px;margin-top:22px;padding:0 12px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 14%,transparent);color:var(--dce-text2);font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);text-align:center;background-image:repeating-linear-gradient(135deg,transparent 0 9px,color-mix(in srgb,var(--dce-text) 4%,transparent) 9px 10px)}
.dcf-addfmt:hover{background-color:var(--dce-row-sel)}
.dcf-addfmt b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dcf-ask{display:flex;align-items:center;gap:10px;width:100%;padding:8px 10px;border-radius:10px;color:var(--dce-text2);text-align:left}
.dcf-ask:hover{background:var(--dce-row-sel)}
.dcf-ask > svg{flex:none}
.dcf-ask .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dcf-ask .x b{color:var(--dce-text);font-weight:var(--dce-medium)}
.dcf-ask .x span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line)}
.dcf-src{display:flex;flex-direction:column;gap:10px;padding:12px;border:1px solid var(--dce-border);border-radius:12px}
.dcf-src .h{display:flex;align-items:center;gap:8px;min-width:0}
.dcf-src .h b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:var(--dce-semi)}
.dcf-src .h span{font-size:var(--dce-meta-size);color:var(--dce-text2);white-space:nowrap}
.dcf-src .intro{display:flex;flex-direction:column;gap:2px}
.dcf-src .intro b{font-weight:var(--dce-semi)}
.dcf-src .intro span{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dcf-src pre{margin:0;padding:8px 10px;border-radius:8px;background:var(--dce-field);font-family:var(--dce-mono);font-size:var(--dce-micro-size);line-height:17px;color:var(--dce-text2);white-space:pre;overflow:hidden;text-overflow:ellipsis}
.dcf-src .acts{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dcf-map{display:flex;flex-direction:column}
.dcf-map .r{display:grid;grid-template-columns:minmax(0,96px) 16px minmax(0,1fr);align-items:center;gap:6px;min-height:32px}
.dcf-map .c{font-size:var(--dce-meta-size);color:var(--dce-text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-map .to{color:var(--dce-text3)}
.dcf-mapv .k{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dcf-grid .gh .dce-ib{margin-left:auto}
.dcf-map .dce-crumbw{min-width:0}
.dcf-mapv{display:inline-flex;align-items:center;gap:4px;max-width:100%;height:28px;padding:0 6px;border-radius:8px;color:var(--dce-text)}
.dcf-mapv .v{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-mapv svg{color:var(--dce-text3);flex:none}
.dcf-mapv:hover,.dcf-mapv[aria-expanded=true]{background:var(--dce-row-sel)}
.dcf-mapv.none .v{padding:1px 8px;border-radius:999px;background:var(--dce-field);color:var(--dce-text2);font-size:var(--dce-meta-size)}
.dcf-cap{display:flex;gap:6px;margin:0}
.dcf-cap svg{flex:none;margin-top:3px;color:var(--dce-text3)}
.dcf-bulkstage{flex:1;min-width:0;display:flex;flex-direction:column;min-height:0}
.dcf-strip{position:relative;flex:1;min-height:0;overflow-x:auto;overflow-y:hidden;touch-action:auto}
.dcf-strip .win{position:relative;margin:48px 64px}
.dcf-slide{position:absolute;top:0;display:flex;flex-direction:column;gap:6px;text-align:left}
.dcf-slide .dcf-frb{transition:box-shadow 120ms var(--dce-ease)}
.dcf-slide.on .dcf-frb{box-shadow:0 0 0 2px var(--dce-sel)}
.dcf-slide.err .dcf-frb{box-shadow:0 0 0 2px var(--happier-plugin-color-red,#FF3B30)}
.dcf-grid{flex:none;height:300px;display:flex;flex-direction:column;border-top:1px solid var(--dce-divider);background:var(--dce-base)}
.dcf-grid .gh{display:flex;align-items:baseline;gap:8px;padding:14px 16px 8px}
.dcf-grid .gh b{font-weight:var(--dce-semi)}
.dcf-grid .gh span{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dcf-th,.dcf-tr{display:grid;align-items:center;gap:12px;padding:0 16px}
.dcf-th{position:sticky;top:0;z-index:1;box-sizing:border-box;background:var(--dce-base);height:30px;border-bottom:1px solid var(--dce-divider);font-size:var(--dce-meta-size);color:var(--dce-text2);font-weight:var(--dce-medium)}
.dcf-th [role=columnheader]{display:flex;min-width:0}
.dcf-th [role=columnheader] span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-th i{font-style:normal;color:var(--dce-text3);margin-left:3px}
.dcf-rows{position:relative;flex:1;min-height:0;overflow-y:auto;scrollbar-width:thin}
.dcf-grid .dcf-rows{overflow-x:auto;scroll-padding-top:30px}
.dcf-rows .win{position:relative}
.dcf-tr{position:absolute;left:0;right:0;border-bottom:1px solid var(--dce-divider);font-size:var(--dce-body-size)}
.dcf-tr .n{color:var(--dce-text3);font-variant-numeric:tabular-nums;text-align:right}
.dcf-tr.on{background:color-mix(in srgb,var(--dce-sel) 10%,transparent)}
.dcf-tr.err{background:color-mix(in srgb,var(--happier-plugin-color-red,#FF3B30) 8%,transparent)}
.dcf-tr [role=cell]{min-width:0}
.dcf-row-result{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-bulk-status{flex-basis:100%;margin:0;font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dcf-cellv{display:flex;align-items:center;gap:6px;width:100%;height:30px;padding:0 6px;margin-left:-6px;border-radius:6px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dce-text)}
.dcf-cellv:hover{background:var(--dce-row-sel)}
.dcf-cellv.miss{color:var(--happier-plugin-color-red,#FF3B30);font-style:italic}
.dcf-cellv .sw{width:10px;height:10px;border-radius:5px;flex:none}
.dcf-cell{width:100%;height:30px;padding:0 6px;margin-left:-6px;border:0;border-radius:6px;background:var(--dce-base);box-shadow:inset 0 0 0 1.5px var(--dce-sel);font:inherit;color:var(--dce-text);outline:none;user-select:text}
/* phone */
.dcf-phone{position:absolute;inset:0;background-color:var(--dce-canvas);background-image:radial-gradient(circle,var(--dce-dot) 1px,transparent 1.3px);background-size:20px 20px}
.dcf-hero{position:absolute;inset-inline:0;top:calc(env(safe-area-inset-top,0px) + 80px)}
.dcf-swipe{display:flex;overflow-x:auto;scroll-snap-type:x mandatory;scrollbar-width:none}
.dcf-swipe .cell{box-sizing:border-box;margin:0;padding:0 20px;flex:0 0 100%;min-width:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;scroll-snap-align:start}
.dcf-swipe .dcf-frb{max-width:100%}
.dcf-format-actions,.dcf-pager{display:flex;flex-wrap:wrap;align-items:center;justify-content:center;gap:4px}
.dcf-format-actions{margin-top:4px}
.dcf-pager button{display:grid;place-items:center;min-width:28px;min-height:44px}
.dcf-pager button::after{content:'';width:6px;height:6px;background:var(--dce-text3);border-radius:8px}
.dcf-pager button[aria-current="true"]::after{width:16px;background:var(--dce-text)}
.dcf-swipe figcaption{font-size:var(--dce-meta-size);color:var(--dce-text2)}
.dcf-swipe figcaption b{color:var(--dce-text);font-weight:var(--dce-semi)}
.dcf-strip.phone{position:absolute;left:0;right:0;top:calc(env(safe-area-inset-top,0px) + 68px);height:240px;flex:none}
.dcf-strip.phone .win{margin:12px 20px}
.dcf-strip.phone .cap{display:none}
.dcf-phone .dce-sheet .dcf-body{margin:0 -16px;padding:0 16px 12px;gap:12px}
.dcf-phone .dce-sheethead span{font-size:var(--dce-meta-size)}
.dcf-phone .dce-sheet .dcf-foot{margin:0 -16px;padding:12px 16px calc(env(safe-area-inset-bottom,0px) + 12px)}
.dcf-phone .dcf-in{font-size:16px}
.dcf-prows{flex:1;min-height:120px;margin:0 -16px}
.dcf-setup{flex:none;border-top:1px solid var(--dce-divider)}
.dcf-setup summary{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:44px;margin:0 -8px;padding:8px;border-radius:8px;list-style:none;font-weight:var(--dce-medium);overflow-wrap:anywhere;cursor:pointer}
.dcf-setup summary::-webkit-details-marker{display:none}
.dcf-setup summary svg{flex:none;color:var(--dce-text3);transition:transform 160ms var(--dce-ease)}
.dcf-setup[open] summary svg{transform:rotate(180deg)}
.dce-sheet .dcf-setup .dce-seg button{height:auto;min-height:32px;white-space:normal}
.dcf-setup .in{display:flex;flex-direction:column;gap:12px;padding-top:4px}
.dcf-prow{position:absolute;left:0;right:0;display:flex;align-items:center;gap:12px;padding:0 16px;text-align:left}
.dcf-prow + .dcf-prow{border-top:1px solid var(--dce-divider)}
.dcf-prow .n{width:16px;color:var(--dce-text3);font-variant-numeric:tabular-nums;text-align:right}
.dcf-prow .x{flex:1;min-width:0;display:flex;flex-direction:column}
.dcf-prow .x b{font-size:var(--dce-label-size);font-weight:var(--dce-medium);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-prow .x span{font-size:var(--dce-meta-size);color:var(--dce-text2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dcf-prow.on{background:color-mix(in srgb,var(--dce-sel) 10%,transparent)}
.dcf-prow.err .x b{color:var(--happier-plugin-color-red,#FF3B30)}
@media (prefers-reduced-motion:reduce){.dcf-slide .dcf-frb,.dcf-setup summary svg{transition:none}}
`;
