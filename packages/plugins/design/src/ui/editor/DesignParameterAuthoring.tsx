import { useState } from 'react';

import { DESIGN_RASTER_MIME_TYPES } from '../../artifacts/designMediaImport.js';
import type { DesignParameterMedia } from '../../artifacts/designParameters.js';
import { designBlockParameterKey } from '../../artifacts/designBlocks.js';
import { DesignParameterV1Schema, type DesignParameterV1 } from '../../artifacts/designParameterSchema.js';
import { isDesignCssProperty } from '../../artifacts/designMarkup.js';
import type { DesignLayerEditV1, DesignLayerV1, DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { DesignForm } from '../DesignForm.js';
import { DesignIcon } from './designIcons.js';
import { say } from '../designText.js';

const kinds = {
  text: say('plugins.design.ui.text', 'Text'),
  image: say('plugins.design.ui.image', 'Image'),
  color: 'Colour',
  range: say('plugins.design.ui.range', 'Range'),
  enum: say('plugins.design.ui.choice', 'Choice'),
  boolean: say('plugins.design.ui.switch', 'Switch'),
  mode: 'Mode',
} satisfies Record<DesignParameterV1['kind'], string>;

function parameterDetails(parameter: DesignParameterV1): string {
  if (parameter.kind === 'range') return `${parameter.min}–${parameter.max}${parameter.unit ?? ''}`;
  if (parameter.kind === 'enum') return say('plugins.design.ui.choices', '{count} choices', { count: parameter.options.length });
  if (parameter.kind === 'color' && parameter.swatches?.length) return parameter.swatches.join(', ');
  return kinds[parameter.kind];
}

function ParameterRow({ parameter, onSelect }: { parameter: DesignParameterV1; onSelect: (key: string) => void }) {
  return <button type="button" className="dce-f dce-param-row" onClick={() => onSelect(parameter.key)}>
    <span>{parameter.label}</span> <i>{parameterDetails(parameter)}</i>
  </button>;
}

export function DesignParameterAuthoring({ work, assets, layer, layerId, onEdit }: {
  work: DesignWorkV1;
  assets?: DesignParameterMedia['assets'];
  layer: Extract<DesignLayerV1, { kind: 'element' }>;
  layerId: string;
  onEdit: (edits: DesignLayerEditV1[]) => void;
}) {
  const parameters = work.parameters ?? [];
  const boundKey = designBlockParameterKey(layer);
  const bound = parameters.find(parameter => parameter.key === boundKey);
  const [selected, setSelected] = useState<string | null>(null);
  const existing = selected === '' ? undefined
    : parameters.find(parameter => parameter.key === selected) ?? bound;
  // A layer's own parameter shows its settings; adding one also offers those the work already has.
  const open = selected !== null || bound !== undefined;
  const rows = selected === '' ? parameters : [];
  return (
    <section className="dce-sec" aria-label={say('plugins.design.ui.layerParameter', 'Layer parameter')}>
      <div className="dce-sh">
        <span>{say('plugins.design.ui.layerParameterHeading', 'Parameter')}</span>
        {open ? null : <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.declareParameter', 'Declare parameter')} onClick={() => setSelected('')}>
          <DesignIcon name="plus" />
        </button>}
      </div>
      {rows.map(parameter => <ParameterRow key={parameter.key} parameter={parameter} onSelect={setSelected} />)}
      {open ? <ParameterForm key={JSON.stringify(existing ?? '')} work={work} assets={assets} existing={existing}
        boundKey={boundKey} imageLayer={layer.namespace === 'html' && layer.tag === 'img'}
        saved={selected === null} onCancel={() => setSelected(null)}
        onSave={(parameter, property) => {
          const rename: DesignLayerEditV1[] = existing && existing.key !== parameter.key
            ? [{ op: 'rename_parameter', from: existing.key, to: parameter.key }] : [];
          const next = parameters.map(item => item.key === existing?.key ? parameter
            : item.showWhen === existing?.key && existing ? { ...item, showWhen: parameter.key } : item);
          if (!existing) next.push(parameter);
          const operations: DesignLayerEditV1[] = [
            ...rename,
            { op: 'set_parameters', parameters: next },
          ];
          if (property) operations.push({
            op: 'set_styles', nodeId: layerId, styles: {
              [property]: `var(--param-${parameter.key})`,
            },
          });
          if (parameter.kind !== 'mode' && boundKey !== (existing?.key ?? parameter.key)) {
            operations.push({ op: 'set_attributes', nodeId: layerId, attributes: { 'data-design-param': parameter.key } });
          }
          onEdit(operations);
          setSelected(null);
        }} /> : null}
    </section>
  );
}

/** A new parameter's key follows its label ("Sale price" → salePrice) until the person writes their own. */
function suggestKey(label: HTMLInputElement) {
  const key = label.form?.elements.namedItem('key');
  if (!(key instanceof HTMLInputElement) || (key.value && key.value !== key.dataset.suggested)) return;
  const [first = '', ...rest] = label.value.normalize('NFKD').replace(/[^a-zA-Z0-9 _-]/gu, '').replace(/^[^a-zA-Z]+/u, '')
    .split(/[ _-]+/u).filter(Boolean).map(word => word.toLowerCase());
  key.value = key.dataset.suggested = first + rest.map(word => word[0]!.toUpperCase() + word.slice(1)).join('');
}

function ParameterForm({ work, assets, existing, boundKey, imageLayer, saved, onSave, onCancel }: {
  work: DesignWorkV1;
  assets?: DesignParameterMedia['assets'];
  existing?: DesignParameterV1 | undefined;
  boundKey: string | undefined;
  imageLayer: boolean;
  /** The layer's own settings, nothing being added: Cancel and Save come with the first change. */
  saved: boolean;
  onSave: (parameter: DesignParameterV1, property: string | undefined) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<DesignParameterV1['kind']>(existing?.kind ?? (imageLayer ? 'image' : 'text'));
  const [error, setError] = useState('');
  const [changed, setChanged] = useState(false);
  const [round, setRound] = useState(0);
  function submit(form: HTMLFormElement) {
    const data = new FormData(form);
    const field = (name: string) => String(data.get(name) ?? '').trim() || undefined;
    const number = (name: string) => field(name) === undefined ? undefined : Number(field(name));
    const list = (name: string) => field(name)?.split('\n').map(line => line.trim()).filter(Boolean);
    const key = field('key');
    const property = field('property');
    const config = {
      key,
      kind,
      label: field('label'),
      section: existing?.section,
      description: existing?.description,
      showWhen: field('showWhen'),
    };
    const required = data.has('required');
    const token = property ? `--param-${key}`
      : existing && 'token' in existing && existing.token === `--param-${existing.key}`
        ? `--param-${key}` : existing && 'token' in existing ? existing.token : undefined;
    const settings = (() => {
      switch (kind) {
        case 'text': return { required, defaultValue: String(data.get('default') ?? '') || undefined, multiline: data.has('multiline') };
        case 'image': return { required, defaultAssetId: field('asset') };
        case 'color': return { required, token, defaultValue: field('default'), swatches: list('swatches') };
        case 'range': return { required, token, min: number('min'), max: number('max'), step: number('step'),
          unit: field('unit'), defaultValue: number('default') };
        case 'enum': return { required, token, options: list('options'), defaultValue: field('default') };
        case 'boolean': return { defaultValue: data.has('default') };
        case 'mode': return { required, defaultModeId: field('mode') };
      }
    })();
    const parsed = DesignParameterV1Schema.safeParse({ ...config, ...settings });
    if (!parsed.success || (property && !isDesignCssProperty(property))) {
      setError(say('plugins.design.ui.checkTheParameterKeyLabel', 'Check the parameter key, label and settings.'));
      return;
    }
    if (work.parameters?.some(parameter => parameter.key === key && parameter.key !== existing?.key)) {
      setError(say('plugins.design.ui.thisParameterKeyIsAlready', 'This parameter key is already in use.'));
      return;
    }
    if ((kind === 'image' && !imageLayer) || (kind === 'text' && imageLayer)) {
      setError(kind === 'image' ? say('plugins.design.ui.selectAnImageLayerTo', 'Select an image layer to bind this parameter.') : say('plugins.design.ui.selectATextBearingLayer', 'Select a text-bearing layer to bind this parameter.'));
      return;
    }
    onSave(parsed.data, property);
  }
  const defaultValue = existing && 'defaultValue' in existing ? existing.defaultValue : undefined;
  const defaultAssetId = existing?.kind === 'image' ? existing.defaultAssetId : undefined;
  const switches = work.parameters?.filter(parameter => parameter.kind === 'boolean' && parameter.key !== existing?.key) ?? [];
  const change = () => setChanged(true);
  return <DesignForm key={round} className="dce-param" onSubmit={submit} onInput={change} onChange={change}>
    <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.key', 'Key')}</span> <input className="dce-fbox" name="key" aria-label={say('plugins.design.ui.parameterKey', 'Parameter key')} defaultValue={existing?.key} required /></label>
    <label className="dce-fld half"><span className="dce-lbl">{say('plugins.design.ui.labelInFill', 'Label in Fill')}</span> <input className="dce-fbox" name="label" onInput={existing ? undefined : event => suggestKey(event.currentTarget)} aria-label={say('plugins.design.ui.labelInFill', 'Label in Fill')} defaultValue={existing?.label} required /></label>
    <label className="dce-fld half"><span className="dce-lbl">{say('plugins.design.ui.kind', 'Kind')}</span> <select className="dce-fbox" value={kind} disabled={Boolean(existing)} onChange={event => {
      const value = event.currentTarget.value;
      if (Object.hasOwn(kinds, value)) setKind(value as DesignParameterV1['kind']);
    }}>{Object.entries(kinds).map(([name, label]) => <option key={name} value={name}>{label}</option>)}</select></label>
    {kind !== 'boolean' ? <label className="dce-param-check"><input name="required" type="checkbox"
      defaultChecked={existing && 'required' in existing ? existing.required : false} />
      <span>{say('plugins.design.ui.required', 'Required')}<i>{say('plugins.design.ui.requiredMeans', 'Fill and Bulk refuse an empty value')}</i></span></label> : null}
    {kind === 'text' ? <label className="dce-param-check"><input name="multiline" type="checkbox"
      defaultChecked={existing?.kind === 'text' ? existing.multiline : false} /> {say('plugins.design.ui.multiline', 'Multiline')}</label> : null}
    {kind === 'image' ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.defaultImage', 'Default image')}</span> <select className="dce-fbox" name="asset" defaultValue={defaultAssetId ?? ''}>
      <option value="">{say('plugins.design.ui.none', 'None')}</option>
      {work.assets.map((id, index) => id === defaultAssetId || DESIGN_RASTER_MIME_TYPES.some(mime => mime === assets?.get(id)?.mime)
        ? <option key={id} value={id}>{say('plugins.design.ui.image2', 'Image {value}', { value: index + 1 })}</option> : null)}
    </select></label> : null}
    {kind === 'mode' ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.defaultMode', 'Default mode')}</span> <select className="dce-fbox" name="mode" defaultValue={existing?.kind === 'mode' ? existing.defaultModeId : ''}>
      <option value="">{say('plugins.design.ui.none', 'None')}</option>
      {work.themeModes.map(mode => <option key={mode.id} value={mode.id}>{mode.name}</option>)}
    </select></label> : null}
    {kind === 'boolean' ? <label className="dce-param-check"><input type="checkbox" name="default" defaultChecked={defaultValue === true} /> {say('plugins.design.ui.onByDefault', 'On by default')}</label> : null}
    {kind === 'range' ? <>
      <label className="dce-fld half"><span className="dce-lbl">{say('plugins.design.ui.minimum', 'Minimum')}</span> <input className="dce-fbox" name="min" type="number" step="any" defaultValue={existing?.kind === 'range' ? existing.min : undefined} required /></label>
      <label className="dce-fld half"><span className="dce-lbl">{say('plugins.design.ui.maximum', 'Maximum')}</span> <input className="dce-fbox" name="max" type="number" step="any" defaultValue={existing?.kind === 'range' ? existing.max : undefined} required /></label>
      <label className="dce-fld half"><span className="dce-lbl">{say('plugins.design.ui.step', 'Step')}</span> <input className="dce-fbox" name="step" type="number" step="any" defaultValue={existing?.kind === 'range' ? existing.step : undefined} /></label>
      <label className="dce-fld half"><span className="dce-lbl">{say('plugins.design.ui.unit', 'Unit')}</span> <input className="dce-fbox" name="unit" defaultValue={existing?.kind === 'range' ? existing.unit : undefined} /></label>
    </> : null}
    {kind === 'enum' ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.choicesOnePerLine', 'Choices, one per line')}</span> <textarea className="dce-fbox" name="options"
      defaultValue={existing?.kind === 'enum' ? existing.options.join('\n') : undefined} required /></label> : null}
    {kind === 'color' ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.swatchesOnePerLine', 'Swatches, one per line')}</span> <textarea className="dce-fbox" name="swatches"
      defaultValue={existing?.kind === 'color' ? existing.swatches?.join('\n') : undefined} /></label> : null}
    {kind === 'color' || kind === 'range' || kind === 'enum' ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.layerCssProperty', 'Layer CSS property')}</span> <input className="dce-fbox" name="property"
      placeholder={kind === 'color' ? 'color' : undefined} /></label> : null}
    {kind === 'text' || kind === 'color' || kind === 'range' || kind === 'enum' ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.defaultValue', 'Default value')}</span>
      {kind === 'text'
        ? <textarea className="dce-fbox" name="default" defaultValue={typeof defaultValue === 'string' ? defaultValue : undefined} />
        : <input className="dce-fbox" key={kind} name="default" type={kind === 'range' ? 'number' : 'text'} step={kind === 'range' ? 'any' : undefined}
            defaultValue={typeof defaultValue === 'boolean' ? undefined : defaultValue} />}
    </label> : null}
    {switches.length ? <label className="dce-fld"><span className="dce-lbl">{say('plugins.design.ui.showWhen', 'Show when')}</span> <select className="dce-fbox" name="showWhen" defaultValue={existing?.showWhen ?? ''}>
      <option value="">{say('plugins.design.ui.always', 'Always')}</option>
      {switches.map(parameter => <option key={parameter.key} value={parameter.key}>{parameter.label}</option>)}
    </select></label> : null}
    {saved && !changed ? null : <div className="dce-param-actions">
      <button type="button" className="dce-btn secondary" onClick={() => { setChanged(false); setError(''); setRound(value => value + 1); onCancel(); }}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
      <button type="submit" className="dce-btn primary">{existing && existing.key === boundKey ? say('plugins.design.ui.saveParameter', 'Save parameter') : say('plugins.design.ui.bindParameter', 'Bind parameter')}</button>
    </div>}
    {error ? <p className="dce-liberr" role="alert">{error}</p> : null}
  </DesignForm>;
}
