/**
 * The Design editor's contextual parts, mounted by `DesignCanvasEditor` (one editor for Studio, Details and phone):
 * the result's level bar and Mix bar (Lab 1), the phone's top bar, quick bar, tool pill and sheets (Lab 2 scene 4),
 * the Tokens body (List | Grid), Selection colors with Make token, Other styles with Edit CSS, and Draw markup.
 * Each body is placed, never copied: the phone sheet shows the same Layers, Tokens and Style bodies as the rails.
 */
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { parseDesignCssDeclarations } from '../../artifacts/designMarkup.js';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import type { DesignCanvasStore } from '../../render/designCanvasStore.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import type { MarkupDraftRead } from './designMarkupDrafts.js';
import {
  designFoldCrumbs,
  type DesignLevel,
  type DesignLevelNav,
} from './designNavigation.js';
import {
  designColorLabel,
  designTokenLabel,
  designTokenUse,
  type DesignStylesOf,
  type DesignSelectionColor,
} from './designWorkProjection.js';
import { DesignForm } from '../DesignForm.js';
import { say, sayCount } from '../designText.js';

/* ───────── result navigation (Details) ───────── */

export function DesignLevelBar(props: {
  nav: DesignLevelNav;
  compact: boolean;
  showAll: boolean;
  onLevel: (nodeId: string) => void;
  onVariant: (variantId: string | 'all') => void;
  onStep: (delta: -1 | 1) => void;
  /** Controls that end the variant row (Details: Add frame and zoom). */
  trailing?: ReactNode;
}) {
  const { nav } = props;
  const [open, setOpen] = useState<string | null>(null);
  // Variants beyond what the row holds fold into one More menu; the variant in view always stays inline.
  const maxInline = props.compact ? 2 : 4;
  const inlineVariants = nav.variants.length <= maxInline ? nav.variants : (() => {
    const head = nav.variants.slice(0, maxInline - 1);
    const current = nav.variants.find((variant) => variant.id === nav.variantId);
    return current && !head.includes(current) ? [...head.slice(0, -1), current] : head;
  })();
  const overflowVariants = nav.variants.filter((variant) => !inlineVariants.includes(variant));
  const variantSwitch =
    nav.variants.length > 1 ? (
      <div className="dce-seg dce-vseg" role="tablist" aria-label={say('plugins.design.ui.variant2', 'Variant')}>
        {inlineVariants.map((variant) => (
          <button
            key={variant.id}
            type="button"
            role="tab"
            aria-selected={!props.showAll && variant.id === nav.variantId}
            className={
              !props.showAll && variant.id === nav.variantId ? 'on' : ''
            }
            onClick={() => props.onVariant(variant.id)}
          >
            #{variant.index} {variant.title}
          </button>
        ))}
        {overflowVariants.length ? (
          <span className="dce-crumbw">
            <button type="button" className="dce-vmore" aria-haspopup="menu" aria-expanded={open === 'variants'} onClick={() => setOpen(open === 'variants' ? null : 'variants')}>
              {say('plugins.design.ui.more2', '{count} more', { count: overflowVariants.length })}<DesignIcon name="chevD" size={12} />
            </button>
            {open === 'variants' ? (
              <div className="dce-flt dce-lmenu" role="menu" aria-label={say('plugins.design.ui.moreVariants', 'More variants')}>
                {overflowVariants.map((variant) => (
                  <button key={variant.id} type="button" role="menuitem" className="dce-mi2" onClick={() => { setOpen(null); props.onVariant(variant.id); }}>
                    <span className="t">#{variant.index} {variant.title}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </span>
        ) : null}
        <button
          type="button"
          role="tab"
          aria-selected={props.showAll}
          className={props.showAll ? 'on' : ''}
          onClick={() => props.onVariant('all')}
        >
          {say('plugins.design.ui.all', 'All')}
        </button>
      </div>
    ) : null;
  if (nav.shape === 'none') return null;
  if (nav.shape === 'row') {
    const axis = nav.levels.find((level) => level.options.length > 1);
    return (
      <div className="dce-levels">
        {axis && nav.variants.length <= 1 ? (
          <div
            className="dce-seg dce-vseg"
            role="tablist"
            aria-label={axis.label}
          >
            {axis.options.map((option) => (
              <button
                key={option.id}
                type="button"
                role="tab"
                aria-selected={option.id === axis.selectedId}
                className={option.id === axis.selectedId ? 'on' : ''}
                onClick={() => props.onLevel(option.id)}
              >
                {option.title}
              </button>
            ))}
          </div>
        ) : (
          variantSwitch
        )}
        {props.trailing ? <><span className="sp" />{props.trailing}</> : null}
      </div>
    );
  }
  const choice = nav.levels.filter(
    (level) => level.options.length > 1 || level === nav.levels[0],
  );
  const { folded, visible } = designFoldCrumbs(choice, props.compact ? 2 : 6);
  const crumb = (level: DesignLevel, last: boolean) => (
    <span key={level.selectedId} className="dce-crumbw">
      <button
        type="button"
        className={`dce-crumb${last ? ' last' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open === level.selectedId}
        onClick={() =>
          setOpen(open === level.selectedId ? null : level.selectedId)
        }
      >
        {level.title}
        <DesignIcon name="chevD" size={12} />
      </button>
      {open === level.selectedId ? (
        <div className="dce-flt dce-lmenu" role="menu" aria-label={level.label}>
          <div className="h">
            {level.label}
            {nav.levels.indexOf(level) > 0
              ? ` · ${nav.levels[nav.levels.indexOf(level) - 1]!.title}`
              : ''}
          </div>
          {level.options.map((option) => (
            <button
              key={option.id}
              type="button"
              role="menuitemradio"
              aria-checked={option.id === level.selectedId}
              className={`dce-mi2${option.id === level.selectedId ? ' on' : ''}`}
              onClick={() => {
                setOpen(null);
                props.onLevel(option.id);
              }}
            >
              <span className="t">{option.title}</span>
              {option.cases ? (
                <span className="c">{say('plugins.design.ui.cases', '{cases} cases', { cases: option.cases })}</span>
              ) : null}
              {option.id === level.selectedId ? (
                <DesignIcon name="check" size={13} />
              ) : option.cases ? (
                <DesignIcon name="chevR" size={13} />
              ) : null}
            </button>
          ))}
        </div>
      ) : null}
    </span>
  );
  return (
    <div className="dce-levels">
      <nav className="dce-crumbs" aria-label={say('plugins.design.ui.screens2', 'Screens')}>
        {folded.length ? (
          <>
            <button
              type="button"
              className="dce-crumb"
              aria-label={folded.map((level) => level.title).join(' › ')}
            >
              …
            </button>
            <i className="dce-sep">
              <DesignIcon name="chevR" size={11} />
            </i>
          </>
        ) : null}
        {visible.map((level, index) => (
          <span key={level.selectedId} className="dce-crumbw">
            {index > 0 ? (
              <i className="dce-sep">
                <DesignIcon name="chevR" size={11} />
              </i>
            ) : null}
            {crumb(level, index === visible.length - 1)}
          </span>
        ))}
      </nav>
      <span className="sp" />
      <span className="dce-pos">
        {say('plugins.design.ui.of', '{index} of {total}', { index: nav.position.index, total: nav.position.total })}
      </span>
      <button
        type="button"
        className="dce-ib"
        aria-label={say('plugins.design.ui.previousScreen', 'Previous screen')}
        onClick={() => props.onStep(-1)}
      >
        <DesignIcon name="back" />
      </button>
      <button
        type="button"
        className="dce-ib"
        aria-label={say('plugins.design.ui.nextScreen', 'Next screen')}
        onClick={() => props.onStep(1)}
      >
        <DesignIcon name="chevR" />
      </button>
      {variantSwitch || props.trailing ? (
        <div className="dce-levels2">{variantSwitch}{props.trailing ? <><span className="sp" />{props.trailing}</> : null}</div>
      ) : null}
    </div>
  );
}

/* ───────── phone (390): top bar, quick bar, pill, sheet ───────── */

export function DesignTouchTopBar(props: {
  title: string;
  subtitle?: string;
  /** The title as its menu (the Studio band's Work title), when the person can rename and place the Work. */
  titleControl?: ReactNode;
  /** A control in place of the title (Fill | Design on a parameterised Work). */
  center?: ReactNode;
  onBack?: () => void;
  backLabel?: string;
  onShare?: () => void;
  onHistory?: () => void;
  onMore?: () => void;
  moreLabel?: string;
  /** The page's one main action, in place of Share or More. */
  primary?: Readonly<{ icon: DesignIconName; label: string; onPress: () => void }>;
}) {
  return (
    <div className="dce-ttop">
      {props.onBack ? <button
        type="button"
        className="dce-flt dce-tcirc"
        aria-label={props.backLabel ?? say('plugins.design.ui.back', 'Back')}
        onClick={props.onBack}
      >
        <DesignIcon name="back" size={20} />
      </button> : null}
      {props.center ? (
        <div className="dce-flt dce-tcenter">{props.center}</div>
      ) : (
        <div className="dce-flt dce-ttitle">
          {props.titleControl ?? <b>{props.title}</b>}
          {props.subtitle ? <span>{props.subtitle}</span> : null}
        </div>
      )}
      {props.onHistory ? <button type="button" className="dce-flt dce-btn ghost" onClick={props.onHistory}>{say('plugins.design.ui.history', 'History')}</button> : null}
      {props.primary ? <button type="button" className="dce-flt dce-tcirc dce-btn primary" aria-label={props.primary.label} onClick={props.primary.onPress}>
        <DesignIcon name={props.primary.icon} size={20} />
      </button> : props.onMore || props.onShare ? (
        <button type="button" className="dce-flt dce-tcirc" aria-label={props.onMore ? props.moreLabel ?? say('plugins.design.ui.more', 'More') : say('plugins.design.ui.share', 'Share')} onClick={props.onMore ?? props.onShare}>
          <DesignIcon name={props.onMore ? 'more' : 'share'} size={20} />
        </button>
      ) : null}
    </div>
  );
}

export function DesignTouchQuickBar(props: {
  agentName: string;
  onAsk?: () => void;
  onMore?: () => void;
  onStyle: () => void;
  onComment?: () => void;
}) {
  return (
    <div className="dce-flt dce-tquick" role="toolbar" aria-label={say('plugins.design.ui.selection', 'Selection')}>
      {props.onAsk ? <button type="button" className="ask" onClick={props.onAsk}>
        <DesignIcon name="sparkle" size={16} />
        {say('plugins.design.ui.ask', 'Ask {agentName}', { agentName: props.agentName })}
      </button> : null}
      <button type="button" onClick={props.onStyle}>
        <DesignIcon name="sliders" size={16} />
        {say('plugins.design.ui.style', 'Style')}
      </button>
      {props.onComment ? <button type="button" onClick={props.onComment}>
        <DesignIcon name="comment" size={16} />
        {say('plugins.design.ui.comment', 'Comment')}
      </button> : null}
      {props.onMore ? <button type="button" className="more" aria-label={say('plugins.design.ui.more', 'More')} onClick={props.onMore}>
        <DesignIcon name="more" size={18} />
      </button> : null}
    </div>
  );
}

export type DesignTouchSheet = 'layers' | 'comments' | 'inspector' | 'more' | 'history' | 'share' | 'export' | 'viewports' | 'work' | 'panel' | null;
const PILL: ReadonlyArray<readonly [string, DesignIconName, string]> = [
  ['select', 'select', say('plugins.design.ui.select', 'Select')],
  ['insert', 'plus', say('plugins.design.ui.insert', 'Insert')],
  ['comment', 'comment', say('plugins.design.ui.commentShort', 'Comment')],
  ['draw', 'draw', say('plugins.design.text.draw', 'Draw')],
  ['tokens', 'palette', say('plugins.design.ui.tokens2', 'Tokens')],
  ['layers', 'layers', say('plugins.design.ui.layers', 'Layers')],
];

export function DesignTouchPill(props: {
  active: string;
  /** The buttons offered (all when absent): a frozen preview keeps only what looks. */
  only?: ReadonlySet<string>;
  canInsert: boolean;
  onPress: (id: string) => void;
}) {
  return (
    <div className="dce-flt dce-tpill" role="toolbar" aria-label={say('plugins.design.ui.canvasTools', 'Canvas tools')}>
      {PILL.filter(([id]) => (!props.only || props.only.has(id)) && (id !== 'insert' || props.canInsert)).map(([id, icon, label]) => (
        <button
          key={id}
          type="button"
          className={props.active === id ? 'on' : ''}
          aria-pressed={props.active === id}
          onClick={() => props.onPress(id)}
        >
          <DesignIcon name={icon} size={20} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  );
}

/** What had focus when the first phone sheet opened gets it back when the last one closes. */
export function useDesignSheetOpener(covered: boolean) {
  const opener = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (covered) opener.current = document.activeElement;
  }, [covered]);
  useEffect(() => {
    if (!covered) return;
    return () => {
      const element = opener.current;
      // The sheet took focus with it; anything focused since then keeps it.
      if (element instanceof HTMLElement && element.isConnected && document.activeElement === document.body) element.focus({ preventScroll: true });
    };
  }, [covered]);
}

/** The shared editor sheet can become a modal while keeping its body mounted. Escape closes it. */
export function DesignSheet(props: {
  label: string;
  title?: string;
  /** How many the sheet lists, beside its title; absent while that isn't known. */
  count?: number;
  /** fit: the sheet hugs its content up to the large height (a comment thread); medium and large are fixed. */
  detent: 'fit' | 'medium' | 'large';
  desktopModal?: boolean;
  children: ReactNode;
  /** Absent for a sheet that is the surface itself (the Fill form): its grabber only marks the edge. */
  onClose?: () => void;
}) {
  const titleId = useId();
  const sheet = useRef<HTMLDivElement>(null);
  const { onClose, desktopModal } = props;
  useEffect(() => {
    if (onClose && !sheet.current?.contains(document.activeElement)) sheet.current?.focus({ preventScroll: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, as the sheet opens
  return (
    <div
      ref={sheet}
      {...(onClose ? { tabIndex: -1, onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key !== 'Escape' || event.defaultPrevented) return;
        event.preventDefault();
        onClose();
      } } : {})}
      className={desktopModal ? 'dce-libmodal' : `dce-sheet ${props.detent}`}
      role={onClose ? 'dialog' : 'region'}
      aria-modal={desktopModal || undefined}
      onClick={desktopModal && onClose ? event => {
        if (event.target === event.currentTarget) onClose();
      } : undefined}
      aria-label={props.label}
      aria-labelledby={props.title ? titleId : undefined}
    >
      {desktopModal ? null : onClose && !props.title ? (
        <button
          type="button"
          className="grab"
          aria-label={say('plugins.design.ui.close', 'Close')}
          onClick={props.onClose}
        >
          <i />
        </button>
      ) : (
        <span className="grab" aria-hidden="true"><i /></span>
      )}
      <div className={desktopModal ? 'dce-libsave' : 'sbody'}>
        {props.title ? <div className="dce-sheethead">
          <h2 id={titleId}>{props.title}</h2>
          {props.count ? <em>{props.count}</em> : null}
          {props.onClose ? <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.close', 'Close')} onClick={props.onClose}><DesignIcon name="x" /></button> : null}
        </div> : null}
        {props.children}
      </div>
    </div>
  );
}

/* ───────── Tokens body (rail, floating panel, phone sheet) ───────── */

export const isColor = (value: string) =>
  /^#|^rgb|^hsl|^oklch|^oklab|^color\(/u.test(value.trim());

export function DesignTokensBody(props: {
  work: DesignWorkV1;
  /** Each layer's effective styles, class rules too. */
  stylesOf?: (frameId: string) => DesignStylesOf;
  tokens: Readonly<Record<string, string>>;
  modeId: string | null;
  onMode: (id: string) => void;
  view: 'list' | 'grid';
  onView: (view: 'list' | 'grid') => void;
  selected: string | null;
  /** Pressing the chosen token again closes it (`null`). */
  onSelect: (token: string | null) => void;
  phone?: boolean;
  /** The person can change the Work, so an empty list says how tokens get there. */
  canEdit?: boolean;
  /** Gives every colour token a Dark value; offered where the Dark side of the Theme would be. */
  onAddDarkMode?: () => void;
  /**
   * Write the changed tokens, mode by mode, as one edit. A colour is saved from its form; lengths and type values get a slider,
   * spacing keeps its stepper, and each of these writes once, when its gesture ends.
   */
  onSetTokens?: WriteDesignTokens;
  /** Paint a token's in-gesture value on the frames directly (no React commit, no write) while a control moves. */
  onPreviewToken?: (token: string, value: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const mode =
    props.work.themeModes.find((candidate) => candidate.id === props.modeId) ??
    props.work.themeModes[0];
  const entries = Object.entries(props.tokens);
  if (!mode && entries.length === 0)
    return (
      <p className="dce-none">
        {say('plugins.design.ui.thisWorkHasNoTokens', 'This design has no tokens yet.')}
        {props.canEdit ? say('plugins.design.ui.askTheAgentToAdd', ' Ask the agent to add them, or link a design system.') : ''}
      </p>
    );
  const colors = entries.filter(([, value]) => isColor(value));
  const other = entries.filter(([, value]) => !isColor(value));
  const name = (token: string) =>
    designTokenLabel(token);
  const selected = colors.find(([token]) => token === props.selected);
  const dark = props.work.themeModes.find((candidate) => candidate.kind === 'dark');
  // An imported design's own values carry the source's name; beside Dark they are the other half of its theme.
  const light = props.work.themeModes.find((candidate) => candidate.kind === 'light')
    ?? (dark ? props.work.themeModes.find((candidate) => candidate.kind !== 'dark') : undefined);
  const write = mode && props.onSetTokens;
  const commit = (token: string, next: string) => { if (mode) write?.([{ modeId: mode.id, tokens: { [token]: next } }]); };
  const preview = (token: string) => (next: string) => props.onPreviewToken?.(token, next);
  const form = (token?: string) => mode ? (
    <DesignColorTokenForm
      key={`${token ?? ''}:${mode.id}`}
      {...(token === undefined ? {} : { token })}
      work={props.work}
      {...(props.stylesOf ? { stylesOf: props.stylesOf } : {})}
      tokens={props.tokens}
      modeId={mode.id}
      modes={light || dark ? [light, dark].filter((candidate) => candidate !== undefined) : [mode]}
      onPreview={(id, value) => props.onPreviewToken?.(id, value)}
      {...(write ? { onSave: (changes, adding) => adding === undefined
        ? write(changes) : write(changes, { token: adding, modeId: mode.id }) } : {})}
      onClose={() => { if (token === undefined) setAdding(false); else props.onSelect(null); }}
    />
  ) : null;
  const editor = selected ? form(selected[0]) : null;
  const choose = (token: string | null) => { setAdding(false); props.onSelect(token); };
  const theme = mode && (light || dark) ? (
    <section className="dce-sec">
      <div className="dce-sh"><span>{say('plugins.design.ui.theme', 'Theme')}</span></div>
      <div className="dce-row2 dce-toktheme">
        <div className="dce-seg" role="radiogroup" aria-label={say('plugins.design.ui.mode', 'Mode')}>
          {light ? (
            <button type="button" role="radio" aria-checked={mode.id === light.id} aria-label={light.name}
              className={mode.id === light.id ? 'on' : ''} onClick={() => props.onMode(light.id)}>
              <DesignIcon name="sun" size={14} />{light.kind === 'light' ? say('plugins.design.ui.light', 'Light') : light.name}
            </button>
          ) : null}
          {dark ? (
            <button type="button" role="radio" aria-checked={mode.id === dark.id} aria-label={dark.name}
              className={mode.id === dark.id ? 'on' : ''} onClick={() => props.onMode(dark.id)}>
              <DesignIcon name="moon" size={14} />{say('plugins.design.ui.dark', 'Dark')}
            </button>
          ) : props.onAddDarkMode ? (
            <button type="button" aria-label={say('plugins.design.ui.addDarkMode', 'Add Dark mode')}
              title={say('plugins.design.ui.addDarkMode', 'Add Dark mode')} onClick={props.onAddDarkMode}>
              <DesignIcon name="moon" size={14} />{say('plugins.design.ui.dark', 'Dark')}
            </button>
          ) : null}
        </div>
        <span className="dce-tokmodes">{light && dark ? light.kind === 'light' ? say('plugins.design.ui.lightAndDark', 'Light and Dark') : null
          : light ? say('plugins.design.ui.lightOnly', 'Light only') : say('plugins.design.ui.darkOnly', 'Dark only')}</span>
      </div>
    </section>
  ) : null;
  return (
    <div className={`dce-tokens${props.phone ? ' phone' : ''}`}>
      {theme}
      <section className="dce-sec">
      <div className="dce-sh">
        <span>{say('plugins.design.ui.colors', 'Colors')}</span>
        {write ? (
          <button type="button" className="dce-ib" aria-label={say('plugins.design.ui.addAColourToken', 'Add a colour token')} aria-expanded={adding}
            onClick={() => { props.onSelect(null); setAdding(!adding); }}><DesignIcon name={adding ? 'minus' : 'plus'} /></button>
        ) : null}
      </div>
      {colors.length ? <>
      <div className="dce-seg dce-tokview" role="radiogroup" aria-label={say('plugins.design.ui.showTokensAs', 'Show tokens as')}>
        <button type="button" role="radio" aria-checked={props.view === 'list'} className={props.view === 'list' ? 'on' : ''}
          onClick={() => props.onView('list')}>{say('plugins.design.ui.list', 'List')}</button>
        <button type="button" role="radio" aria-checked={props.view === 'grid'} className={props.view === 'grid' ? 'on' : ''}
          onClick={() => props.onView('grid')}>{say('plugins.design.ui.grid', 'Grid')}</button>
      </div>
      <div className={props.view === 'grid' ? 'dce-tokgrid' : 'dce-toklist'} role="listbox" aria-label={say('plugins.design.ui.colors', 'Colors')}>
        {colors.map(([token, value]) => {
          const on = token === props.selected;
          return props.view === 'grid' ? (
            <button key={token} type="button" role="option" aria-selected={on} aria-label={`${name(token)} ${value}`}
              className={on ? 'on' : ''} onClick={() => choose(on ? null : token)}>
              <i style={{ background: value }} />
              <span className="mono">{designTokenLabel(token).slice(2)}</span>
            </button>
          ) : (
            <Fragment key={token}>
              <button type="button" role="option" aria-selected={on} className={`dce-tokrow${on ? ' on' : ''}`}
                onClick={() => choose(on ? null : token)}>
                <i className="sw" style={{ background: value }} />
                <span className="n mono">{name(token)}</span>
                <span className="v mono">{designColorLabel(value)}</span>
              </button>
              {on ? editor : null}
            </Fragment>
          );
        })}
      </div>
      {props.view === 'grid' ? editor : null}
      </> : null}
      {adding && write ? form() : null}
      </section>
      {other.length ? (
        <div className="dce-tokother">
          {other.map(([token, value]) => {
            const label = (
              <span className="nm">
                <b>{name(token).replace(/^-*/u, '').replace(/^./u, (letter) => letter.toUpperCase())}</b>
                <span className="mono">{designTokenLabel(token)}</span>
              </span>
            );
            const px = /^(\d+(?:\.\d+)?)px$/u.exec(value.trim());
            const unitless = /^\d+$/u.test(value.trim());
            const range = write && !/spac/iu.test(token) ? designTokenRange(token, value) : null;
            if (range)
              return (
                <div key={token} className="dce-tokrow other slider">
                  {label}
                  <DesignLiveRange label={designTokenLabel(token)} {...range} onPreview={preview(token)} onCommit={(next) => commit(token, next)} />
                </div>
              );
            if (write && (px || unitless) && /spac/iu.test(token)) {
              const current = Number(px ? px[1] : value);
              const unit = px ? 'px' : '';
              return (
                <div key={token} className="dce-tokrow other">
                  {label}
                  <DesignStepper name={say('plugins.design.ui.tokenValue', '{name} value', { name: designTokenLabel(token) })} value={current} min={0}
                    onStep={(next) => commit(token, `${next}${unit}`)} />
                </div>
              );
            }
            return (
              <div key={token} className="dce-tokrow other">
                {label}
                <span className="v mono">{value}</span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/** A whole-number stepper (− value +): each press is one write. */
export function DesignStepper({ name, value, min, max, less = say('plugins.design.ui.less', 'Less'), more = say('plugins.design.ui.more', 'More'), onStep }: {
  name: string;
  value: number;
  min?: number;
  max?: number;
  less?: string;
  more?: string;
  onStep: ((next: number) => void) | undefined;
}) {
  return (
    <span className="dce-step" role="group" aria-label={name}>
      <button type="button" aria-label={less} disabled={!onStep || (min !== undefined && value <= min)}
        onClick={() => onStep?.(min === undefined ? value - 1 : Math.max(min, value - 1))}><DesignIcon name="minus" size={14} /></button>
      <b>{value}</b>
      <button type="button" aria-label={more} disabled={!onStep || (max !== undefined && value >= max)}
        onClick={() => onStep?.(max === undefined ? value + 1 : Math.min(max, value + 1))}><DesignIcon name="plus" size={14} /></button>
    </span>
  );
}

export type DesignTokenRange = Readonly<{ value: number; min: number; max: number; step: number; unit: string }>;

/** The slider a length or type token gets, inferred from its value and name; `null` keeps it as read-only text. */
export function designTokenRange(token: string, value: string): DesignTokenRange | null {
  const length = /^(\d+(?:\.\d+)?)(px|rem|em)$/u.exec(value.trim());
  if (length) {
    const current = Number(length[1]);
    const unit = length[2]!;
    if (unit === 'px') return { value: current, min: 0, max: Math.max(/radius/iu.test(token) ? 32 : 64, current * 2), step: 1, unit };
    return { value: current, min: 0, max: Math.max(4, current * 2), step: 0.0625, unit };
  }
  if (!/^\d+(?:\.\d+)?$/u.test(value.trim())) return null;
  const current = Number(value);
  if (/weight/iu.test(token)) return { value: current, min: 100, max: 900, step: 100, unit: '' };
  if (/leading|line-?height/iu.test(token)) return { value: current, min: 0.8, max: 3, step: 0.05, unit: '' };
  return { value: current, min: 0, max: Math.max(1, current * 2), step: Number.isInteger(current) ? 1 : 0.01, unit: '' };
}

/** A whole number or a short decimal, as a token value reads (`1.25`, never `1.2500000001`). */
const tokenNumber = (value: number) => String(Number(value.toFixed(4)));

/**
 * A slider that never re-renders while it moves: the readout and fill are painted on the element, each step goes to
 * `onPreview`, and the native `change` (once, when the drag or key press ends) goes to `onCommit`.
 */
export function DesignLiveRange(props: DesignTokenRange & {
  label: string;
  /** Shown after the readout's number (`%`, `°`) when the committed value carries no unit of its own. */
  suffix?: string;
  initialReadout?: string | undefined;
  onPreview: (value: string) => void;
  onCommit: (value: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const readout = useRef<HTMLSpanElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const paint = (value: number, readoutText?: string) => {
    const { min, max } = latest.current;
    input.current?.style.setProperty('--fill', `${((value - min) / (max - min || 1)) * 100}%`);
    if (readout.current) readout.current.textContent = readoutText ?? `${tokenNumber(value)}${latest.current.suffix ?? ''}`;
  };
  useLayoutEffect(() => {
    if (input.current) input.current.value = String(props.value);
    paint(props.value, props.initialReadout);
  }, [props.value, props.min, props.max, props.initialReadout]); // eslint-disable-line react-hooks/exhaustive-deps -- paint reads the latest props
  useEffect(() => {
    const element = input.current;
    if (!element) return;
    const read = () => {
      const next = Number(element.value);
      return Number.isFinite(next) ? next : null;
    };
    // React folds `change` into `input` for ranges; the native `change` fires once, when the drag or key press ends.
    const move = () => {
      const next = read();
      if (next === null) return;
      paint(next);
      latest.current.onPreview(`${tokenNumber(next)}${latest.current.unit}`);
    };
    const end = () => {
      const next = read();
      if (next !== null) latest.current.onCommit(`${tokenNumber(next)}${latest.current.unit}`);
    };
    element.addEventListener('input', move);
    element.addEventListener('change', end);
    return () => {
      element.removeEventListener('input', move);
      element.removeEventListener('change', end);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- listeners read the latest props
  return (
    <>
      <input
        ref={input}
        className="dce-range"
        type="range"
        aria-label={props.label}
        min={props.min}
        max={props.max}
        step={props.step}
        defaultValue={props.value}
      />
      <span ref={readout} className="v mono">{props.initialReadout ?? `${tokenNumber(props.value)}${props.suffix ?? ''}`}</span>
    </>
  );
}

const OKLCH = /^oklch\(\s*(\d*\.?\d+)(%?)\s+(\d*\.?\d+)\s+(\d*\.?\d+)(?:deg)?\s*(\/\s*[^)]+)?\)$/iu;
type Oklch = Readonly<{ l: number; c: number; h: number; alpha: string }>;
function parseOklch(value: string): Oklch | null {
  const match = OKLCH.exec(value.trim());
  if (!match) return null;
  const [, l = '0', percent, c = '0', h = '0', alpha = ''] = match;
  return { l: percent ? Number(l) / 100 : Number(l), c: Number(c), h: Number(h), alpha: alpha ? ` ${alpha.replace(/\s+/gu, ' ')}` : '' };
}
const formatOklch = ({ l, c, h, alpha }: Oklch) => `oklch(${tokenNumber(l)} ${tokenNumber(c)} ${tokenNumber(h)}${alpha})`;
/** `#abc` / `#aabbcc` as the colour well's `#aabbcc`; other colours (alpha, rgb, named) have no well. */
function wellHex(value: string) {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/iu.exec(value.trim());
  if (short) return `#${short.slice(1).map((digit) => digit + digit).join('')}`.toLowerCase();
  return /^#[0-9a-f]{6}$/iu.test(value.trim()) ? value.trim().toLowerCase() : null;
}

/** A complete colour: a hex of a valid length, or a colour function closed again. */
const wholeColor = (value: string) => /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/iu.test(value)
  || (!value.startsWith('#') && isColor(value) && value.endsWith(')'));

type DesignTokenChange = Readonly<{ modeId: string; tokens: Readonly<Record<string, string>> }>;

export type WriteDesignTokens = (
  changes: readonly DesignTokenChange[],
  add?: Readonly<{ token: string; modeId: string }>,
) => void | Promise<'name-in-use' | void>;

export function isDesignTokenNameAvailable(token: string, modes: readonly DesignWorkV1['themeModes'][number][],
  visibleTokens?: Readonly<Record<string, string>>) {
  return !modes.some((mode) => token in mode.tokens) && (visibleTokens === undefined || !(token in visibleTokens));
}

/**
 * One colour token under its row: a value for Light and for Dark, where it is used, and Cancel or Save. A new token
 * also takes its name. The canvas follows the value of the mode in view while it is typed, picked or dragged, with no
 * React commit; Save writes once, whatever changed, and leaving the form puts the canvas back.
 */
function DesignColorTokenForm(props: {
  /** Absent while a new token is made. */
  token?: string;
  work: DesignWorkV1;
  stylesOf?: (frameId: string) => DesignStylesOf;
  /** The values in view, for a mode whose own list does not hold the token. */
  tokens: Readonly<Record<string, string>>;
  modeId: string;
  modes: readonly DesignWorkV1['themeModes'][number][];
  onPreview: (token: string, value: string) => void;
  onSave?: (changes: readonly DesignTokenChange[], add?: string) => ReturnType<WriteDesignTokens>;
  onClose: () => void;
}) {
  const { token, modes } = props;
  const [name, setName] = useState('');
  const [wrong, setWrong] = useState<string | null>(null);
  const saved = useRef(false);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const swatches = useRef(new Map<string, HTMLElement>());
  const latest = useRef(props);
  latest.current = props;
  const slug = name.trim().replace(/^--(sc-)?/u, '').replace(/[^a-zA-Z0-9_-]+/gu, '-').replace(/^-+|-+$/gu, '');
  const free = slug !== '' && isDesignTokenNameAvailable(`--sc-${slug}`, modes, props.tokens);
  const nameInUse = slug !== '' && !free;
  const nameProblem = useId();
  // What each field opened with: a colleague's change meanwhile is not this person's edit.
  const opened = useRef(new Map<string, string>());
  const start = (mode: DesignWorkV1['themeModes'][number]) => {
    const value = opened.current.get(mode.id) ?? (token === undefined ? '#808080'
      : (mode.id === props.modeId ? props.tokens[token] : undefined) ?? mode.tokens[token] ?? '');
    opened.current.set(mode.id, value);
    return value;
  };
  const shown = token === undefined ? undefined : props.tokens[token];
  // Closing puts back what the design holds now, before the canvas paints another mode's values.
  useLayoutEffect(() => () => {
    const { token, tokens, onPreview } = latest.current;
    const value = token === undefined ? undefined : tokens[token];
    if (token !== undefined && value !== undefined && !saved.current) onPreview(token, value);
  }, []);
  /** Shows a value where it is looked at: the swatch, and the canvas for the mode in view. */
  const show = (modeId: string, value: string) => {
    if (!wholeColor(value)) return;
    swatches.current.get(modeId)?.style.setProperty('background', value);
    if (token !== undefined && modeId === props.modeId) props.onPreview(token, value);
  };
  const put = (modeId: string, value: string) => {
    const input = inputs.current.get(modeId);
    if (input) input.value = value;
    show(modeId, value);
  };
  const save = (form: HTMLFormElement) => {
    const changes: DesignTokenChange[] = [];
    const id = token ?? `--sc-${slug}`;
    for (const mode of modes) {
      const value = inputs.current.get(mode.id)?.value.trim() ?? '';
      if (token !== undefined && value === start(mode)) continue;
      if (!wholeColor(value)) {
        setWrong(mode.id);
        inputs.current.get(mode.id)?.focus();
        return;
      }
      changes.push({ modeId: mode.id, tokens: { [id]: value } });
    }
    saved.current = true;
    const result = changes.length ? props.onSave?.(changes, token === undefined ? id : undefined) : undefined;
    if (token === undefined && result) {
      void result.then((outcome) => {
        if (outcome !== 'name-in-use' && form.isConnected) props.onClose();
      });
      return;
    }
    props.onClose();
  };
  const oklch = shown === undefined || !props.onSave ? null : parseOklch(shown);
  const channel = (key: 'l' | 'c' | 'h', label: string, max: number, step: number) => {
    if (!oklch) return null;
    const move = (next: string) => put(props.modeId, formatOklch({ ...(parseOklch(inputs.current.get(props.modeId)?.value ?? '') ?? oklch), [key]: Number(next) }));
    return (
      <div className="dce-tokrow other slider">
        <span className="nm"><b>{label}</b></span>
        <DesignLiveRange label={label} value={oklch[key]} min={0} max={max} step={step} unit="" onPreview={move} onCommit={move} />
      </div>
    );
  };
  const use = useMemo(() => token === undefined ? null : designTokenUse(props.work, token, props.stylesOf), [props.work, props.stylesOf, token]);
  return (
    <div onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); props.onClose(); } }}>
    <DesignForm className="dce-tokform" onSubmit={(form) => { if (props.onSave && (token !== undefined || free)) save(form); }}>
      {token === undefined ? (
        <label className="fld"><span>{say('plugins.design.ui.name2', 'Name')}</span>
          <span className="dce-f"><i>--</i>
            <input autoFocus value={name} placeholder="token-name" aria-label={say('plugins.design.ui.tokenName', 'Token name')} aria-invalid={nameInUse}
              aria-describedby={nameInUse ? nameProblem : undefined} onChange={(event) => setName(event.target.value)} /></span>
          {nameInUse ? <span id={nameProblem} className="dce-liberr" role="alert">{say('plugins.design.ui.tokenNameInUse', 'This name is already in use.')}</span> : null}
        </label>
      ) : null}
      <div className="vals">
        {modes.map((mode) => {
          const title = mode.kind === 'light' ? say('plugins.design.ui.light', 'Light') : mode.kind === 'dark' ? say('plugins.design.ui.dark', 'Dark') : mode.name;
          return (
            <div key={mode.id} className="fld">
              <span>{mode.kind === 'light' ? <DesignIcon name="sun" size={12} /> : mode.kind === 'dark' ? <DesignIcon name="moon" size={12} /> : null}{title}</span>
              <span className="dce-f">
                <DesignTokenWell label={say('plugins.design.ui.colour', '{name} colour', { name: title })} value={start(mode)}
                  swatch={(node) => { if (node) swatches.current.set(mode.id, node); else swatches.current.delete(mode.id); }}
                  {...(props.onSave ? { onMove: (value: string) => put(mode.id, value) } : {})} />
                <input ref={(node) => { if (node) inputs.current.set(mode.id, node); else inputs.current.delete(mode.id); }}
                  className="mono" defaultValue={start(mode)} readOnly={!props.onSave} spellCheck={false} autoComplete="off"
                  aria-label={say('plugins.design.ui.tokenValue', '{name} value', { name: title })} aria-invalid={wrong === mode.id}
                  onInput={(event) => { if (wrong) setWrong(null); show(mode.id, event.currentTarget.value.trim()); }} />
              </span>
            </div>
          );
        })}
      </div>
      {oklch ? (
        <div className="dce-oklch" role="group" aria-label={`${designTokenLabel(token!)} OKLCH`}>
          {channel('l', say('plugins.design.ui.lightness', 'Lightness'), 1, 0.01)}
          {channel('c', say('plugins.design.ui.chroma', 'Chroma'), 0.4, 0.005)}
          {channel('h', say('plugins.design.ui.hue', 'Hue'), 360, 1)}
        </div>
      ) : null}
      <p>{use?.layers ? say('plugins.design.ui.tokenUsedBy', 'Used by {layers} on {frames}. Changing it repaints them.', {
        layers: sayCount(use.layers, ['plugins.design.ui.1Layer', '1 layer'], ['plugins.design.ui.layers2', '{count} layers']),
        frames: sayCount(use.frames, ['plugins.design.ui.1Frame', '1 frame'], ['plugins.design.ui.frames', '{count} frames']),
      }) : say('plugins.design.ui.tokenUnused', 'No layer uses it yet.')}</p>
      {props.onSave ? (
        <div className="acts">
          <button type="button" className="dce-btn ghost sm" onClick={props.onClose}>{say('plugins.design.ui.cancel', 'Cancel')}</button>
          {token === undefined
            ? <button type="submit" className="dce-btn primary sm" disabled={!free}>{say('plugins.design.ui.addToken', 'Add token')}</button>
            : <button type="submit" className="dce-btn primary sm">{say('plugins.design.ui.saveToken', 'Save token')}</button>}
        </div>
      ) : null}
    </DesignForm>
    </div>
  );
}

/** The value's swatch, which opens the platform's picker where the colour has one; each step of the picker is reported. */
function DesignTokenWell({ label, value, swatch, onMove }: {
  label: string;
  value: string;
  swatch: (node: HTMLElement | null) => void;
  onMove?: (value: string) => void;
}) {
  const well = useRef<HTMLInputElement>(null);
  const move = useRef(onMove);
  move.current = onMove;
  const hex = onMove ? wellHex(value) : null;
  useEffect(() => {
    const element = well.current;
    if (!element) return;
    const report = () => move.current?.(element.value);
    element.addEventListener('input', report);
    return () => element.removeEventListener('input', report);
  }, [hex]);
  return (
    <i className="well">
      <span ref={swatch} className="sw" style={{ background: value }} />
      {hex ? <input ref={well} type="color" aria-label={label} title={label} defaultValue={hex} /> : null}
    </i>
  );
}

/* ───────── Inspector: Selection colors (Make token) and Other styles (Edit CSS) ───────── */

export function DesignSelectionColorsSection(props: {
  colors: readonly DesignSelectionColor[];
  tokens: Readonly<Record<string, string>>;
  canMakeToken: boolean;
  onMakeToken: (value: string, name: string) => void;
}) {
  const [naming, setNaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  if (!props.colors.length) return null;
  const commit = () => {
    const name = draft
      .trim()
      .replace(/^--/u, '')
      .replace(/[^a-zA-Z0-9_-]+/gu, '-');
    if (naming && name) props.onMakeToken(naming, name);
    setNaming(null);
    setDraft('');
  };
  return (
    <section className="dce-sec">
      <div className="dce-sh">
        <span>{say('plugins.design.ui.selectionColors', 'Selection colors')}</span>
        <span className="n">{props.colors.length}</span>
      </div>
      {props.colors.map((color) => (
        <div key={color.value} className="dce-sc">
          <i
            className="sw"
            style={{
              background: color.token
                ? (props.tokens[color.token] ?? 'transparent')
                : color.value,
            }}
          />
          {naming === color.value ? (
            <label className="dce-f grow">
              <i>--</i>
              <input
                autoFocus
                value={draft}
                placeholder="token-name"
                onChange={(event) => setDraft(event.target.value)}
                onBlur={commit}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commit();
                  if (event.key === 'Escape') setNaming(null);
                }}
              />
            </label>
          ) : (
            <>
              <span className="n mono" title={color.token ? undefined : color.value}>
                {color.token ? designTokenLabel(color.token) : designColorLabel(color.value)}
              </span>
              {!color.token && props.canMakeToken ? (
                <button
                  type="button"
                  className="mk"
                  onClick={() => setNaming(color.value)}
                >
                  {say('plugins.design.ui.makeToken', 'Make token')}
                </button>
              ) : null}
            </>
          )}
          <span className="c">{color.uses}</span>
        </div>
      ))}
    </section>
  );
}

type DesignCssPatch = Record<string, string | null>;

/** Convert the CSS editor's declarations into ordered edits to one inline style. */
export function parseDesignCssLines(
  text: string,
  before: readonly Readonly<{ property: string; value: string }>[],
): DesignCssPatch[] | undefined {
  let dropped = false;
  const next = parseDesignCssDeclarations(text, () => { dropped = true; });
  if (!next || dropped) return;
  const previous = new Map(before.map(({ property, value }) => [property, value]));
  const order = Object.keys(next);
  const resultingOrder = [
    ...before.map(({ property }) => property).filter((property) => Object.hasOwn(next, property)),
    ...order.filter((property) => !previous.has(property)),
  ];
  const firstMoved = order.findIndex((property, index) => property !== resultingOrder[index]);
  // Existing keys keep their position on update, so reinsert the reordered suffix.
  const reinsert = new Set(firstMoved < 0 ? [] : order.slice(firstMoved));
  const removals: DesignCssPatch = {};
  const changes: DesignCssPatch = {};
  for (const { property } of before) {
    if (reinsert.has(property)) removals[property] = null;
    else if (!Object.hasOwn(next, property)) changes[property] = null;
  }
  for (const [property, value] of Object.entries(next)) {
    if (reinsert.has(property) || previous.get(property) !== value) changes[property] = value;
  }
  return [removals, changes].filter((patch) => Object.keys(patch).length > 0);
}

export function DesignOtherStylesSection(props: {
  styles: readonly Readonly<{ property: string; value: string }>[];
  inline: Readonly<Record<string, string>>;
  /** Absent on a read-only canvas: the styles read, Edit CSS is not offered. */
  onCommit?: (patches: DesignCssPatch[]) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const start = () => {
    setInvalid(false);
    setDraft(
      Object.entries(props.inline)
        .map(([property, value]) => `${property}: ${value};`)
        .join('\n'),
    );
    setEditing(true);
  };
  const save = () => {
    const patches = parseDesignCssLines(draft, Object.entries(props.inline).map(([property, value]) => ({ property, value })));
    if (!patches) {
      setInvalid(true);
      return;
    }
    if (patches.length) props.onCommit?.(patches);
    setEditing(false);
  };
  return (
    <section className="dce-sec">
      <div className="dce-sh">
        <span>{editing ? say('plugins.design.ui.layerCss', 'Layer CSS') : say('plugins.design.ui.otherStyles', 'Other styles')}</span>
        {editing || !props.onCommit ? null : (
          <button
            type="button"
            className="dce-ib"
            aria-label={say('plugins.design.ui.editCss', 'Edit CSS')}
            title={say('plugins.design.ui.editCss', 'Edit CSS')}
            onClick={start}
          >
            <DesignIcon name="code" />
          </button>
        )}
      </div>
      {editing ? (
        <>
          <textarea
            className="dce-cssedit"
            aria-label="CSS"
            aria-invalid={invalid}
            value={draft}
            spellCheck={false}
            rows={Math.max(3, draft.split('\n').length + 1)}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setEditing(false);
              if (event.key === 'Enter' && (event.metaKey || event.ctrlKey))
                save();
            }}
          />
          {invalid && <p role="alert">{say('plugins.design.ui.enterValidDesignCssDeclarations', 'Enter valid Design CSS declarations.')}</p>}
          <div className="dce-row2">
            <span className="sp" />
            <button
              type="button"
              className="dce-btn ghost sm"
              onClick={() => setEditing(false)}
            >
              {say('plugins.design.ui.cancel', 'Cancel')}
            </button>
            <button
              type="button"
              className="dce-btn secondary sm"
              onClick={save}
            >
              {say('plugins.design.text.apply', 'Apply')}
            </button>
          </div>
        </>
      ) : props.styles.length === 0 ? null : (
        <div className="dce-css">
          {props.styles.map(({ property, value }) => (
            <div key={property} className="r">
              <span className="p">{property}</span>
              <span className="v">{value}</span>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

/* ───────── Draw markup (AnnotatorCanvas vocabulary: red marks, white halo, numbered steps) ───────── */

export type DesignMarkupStroke = Readonly<{
  points: readonly (readonly [number, number])[];
  width: number;
  /** The ink the person picked in the Pencil pill; absent strokes draw in the default markup red. */
  color?: string;
}>;

/** What the next Pencil stroke draws with: a colour and a width in screen pixels (kept as drawn when zoomed). */
export type DesignMarkupStrokeStyle = Readonly<{ color: string; width: number }>;
export const DESIGN_MARKUP_COLORS: ReadonlyArray<Readonly<{ name: string; value: string }>> = [
  { name: say('plugins.design.ui.red', 'Red'), value: '#FF3B30' },
  { name: say('plugins.design.ui.orange', 'Orange'), value: '#FF9500' },
  { name: say('plugins.design.ui.green', 'Green'), value: '#34C759' },
  { name: say('plugins.design.ui.blue', 'Blue'), value: '#0A84FF' },
  { name: say('plugins.design.ui.ink2', 'Ink'), value: '#1C1C1E' },
];
export const DESIGN_MARKUP_WIDTHS: ReadonlyArray<Readonly<{ name: string; short: string; value: number }>> = [
  { name: say('plugins.design.ui.thin', 'Thin'), short: 'S', value: 2 },
  { name: say('plugins.design.ui.medium', 'Medium'), short: 'M', value: 4 },
  { name: say('plugins.design.ui.thick', 'Thick'), short: 'L', value: 8 },
];
export const DEFAULT_DESIGN_MARKUP_STYLE: DesignMarkupStrokeStyle = { color: DESIGN_MARKUP_COLORS[0]!.value, width: DESIGN_MARKUP_WIDTHS[1]!.value };

/**
 * Marks drawn in design space: they stay on the design while the canvas pans and zooms. Their numbered pins are
 * screen-space badges at a fixed size, placed on each stroke's start. The live stroke paints on the SVG directly; a
 * finished stroke is added once, on release.
 */
export function DesignMarkupLayer(props: {
  store: DesignCanvasStore;
  active: boolean;
  strokes: readonly DesignMarkupStroke[];
  strokeStyle?: DesignMarkupStrokeStyle;
  onStroke: (stroke: DesignMarkupStroke) => void;
}) {
  const strokeStyle = useRef(props.strokeStyle ?? DEFAULT_DESIGN_MARKUP_STYLE);
  strokeStyle.current = props.strokeStyle ?? DEFAULT_DESIGN_MARKUP_STYLE;
  const svgRef = useRef<SVGSVGElement>(null);
  const groupRef = useRef<SVGGElement>(null);
  const pinsRef = useRef<SVGGElement>(null);
  useLayoutEffect(() => {
    const pinStarts = props.strokes.map((stroke) => stroke.points[0]!);
    const paint = () => {
      const { x, y, zoom } = props.store.camera();
      groupRef.current?.setAttribute(
        'transform',
        `translate(${x} ${y}) scale(${zoom})`,
      );
      // Only the stroke geometry zooms; each pin moves with its stroke's start and keeps its screen size.
      const pins = pinsRef.current?.children;
      if (pins) {
        for (let i = 0; i < pins.length; i++) {
          const pin = pins[i]!;
          const start = pinStarts[i];
          const sx = start ? start[0] : Number(pin.getAttribute('data-x'));
          const sy = start ? start[1] : Number(pin.getAttribute('data-y'));
          pin.setAttribute('transform', `translate(${x + sx * zoom} ${y + sy * zoom})`);
        }
      }
    };
    paint();
    return props.store.subscribe('camera', paint);
  }, [props.store, props.strokes]);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || !props.active) return;
    let live: {
      points: [number, number][];
      path: string;
      rect: DOMRect;
      halo: SVGPathElement;
      line: SVGPathElement;
      width: number;
      color: string;
    } | null = null;
    const toWorld = (event: PointerEvent, rect: DOMRect): [number, number] => {
      const { x, y, zoom } = props.store.camera();
      return [
        (event.clientX - rect.left - x) / zoom,
        (event.clientY - rect.top - y) / zoom,
      ];
    };
    const down = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      // The markup owns this press: the canvas gestures under it would capture the pointer and starve the stroke.
      event.stopPropagation();
      const rect = svg.getBoundingClientRect();
      const first = toWorld(event, rect);
      const { color, width: screenWidth } = strokeStyle.current;
      const width = screenWidth / props.store.camera().zoom;
      const halo = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'path',
      );
      const line = document.createElementNS(
        'http://www.w3.org/2000/svg',
        'path',
      );
      halo.setAttribute('class', 'halo');
      line.setAttribute('class', 'mark');
      halo.setAttribute('stroke-width', String(width * 2.4));
      line.setAttribute('stroke-width', String(width));
      line.setAttribute('stroke', color);
      groupRef.current?.append(halo, line);
      live = {
        points: [first],
        path: `M${first[0].toFixed(1)} ${first[1].toFixed(1)}`,
        rect,
        halo,
        line,
        width,
        color,
      };
      try {
        svg.setPointerCapture(event.pointerId);
      } catch {
        /* ended pointer */
      }
    };
    const move = (event: PointerEvent) => {
      if (!live) return;
      const point = toWorld(event, live.rect);
      live.points.push(point);
      live.path += `L${point[0].toFixed(1)} ${point[1].toFixed(1)}`;
      live.halo.setAttribute('d', live.path);
      live.line.setAttribute('d', live.path);
    };
    const up = () => {
      if (!live) return;
      const done = live;
      live = null;
      done.halo.remove();
      done.line.remove();
      if (done.points.length > 1)
        props.onStroke({ points: done.points, width: done.width, color: done.color });
    };
    svg.addEventListener('pointerdown', down);
    svg.addEventListener('pointermove', move);
    svg.addEventListener('pointerup', up);
    svg.addEventListener('pointercancel', up);
    return () => {
      svg.removeEventListener('pointerdown', down);
      svg.removeEventListener('pointermove', move);
      svg.removeEventListener('pointerup', up);
      svg.removeEventListener('pointercancel', up);
      live?.halo.remove();
      live?.line.remove();
      live = null;
    };
  }, [props.active, props.store, props.onStroke]);
  return (
    <svg
      ref={svgRef}
      className={`dce-markup${props.active ? ' on' : ''}`}
      aria-label={say('plugins.design.ui.markup', 'Markup')}
    >
      <g ref={groupRef}>
        {props.strokes.map((stroke, index) => {
          const path = stroke.points
            .map(([px, py], at) => `${at ? 'L' : 'M'}${px} ${py}`)
            .join('');
          return (
            <g key={index}>
              <path
                className="halo"
                d={path}
                strokeWidth={stroke.width * 2.4}
              />
              <path className="mark" d={path} strokeWidth={stroke.width} stroke={stroke.color ?? DEFAULT_DESIGN_MARKUP_STYLE.color} />
            </g>
          );
        })}
      </g>
      <g ref={pinsRef}>
        {props.strokes.map((stroke, index) => {
          const [sx, sy] = stroke.points[0]!;
          return (
            <g key={index} data-x={sx} data-y={sy}>
              <circle className="step" r={10} cx={-14} cy={-14} fill={stroke.color ?? DEFAULT_DESIGN_MARKUP_STYLE.color} />
              <text className="stepn" x={-14} y={-10}>
                {index + 1}
              </text>
            </g>
          );
        })}
      </g>
    </svg>
  );
}

export function DesignMarkupBar(props: {
  count: number;
  readStatus: MarkupDraftRead['status'];
  onRetryRead: () => void;
  note: string;
  onNote: (note: string) => void;
  onClear: () => void;
  onSend?: () => void;
  pending?: boolean;
  failure?: string | null;
  waitingForApproval?: boolean;
  /** A phone's selection bar stands under it. */
  raised?: boolean;
}) {
  const readable = props.readStatus === 'ready';
  const unavailable = props.readStatus === 'unavailable';
  const failure = unavailable ? say('plugins.design.ui.drawingNotLoaded', 'Your drawing couldn’t be loaded.') : props.failure;
  const actionLabel = unavailable ? say('plugins.design.ui.retry', 'Retry')
    : props.pending ? say('plugins.design.ui.sending', 'Sending…')
      : props.waitingForApproval ? say('plugins.design.ui.waitingForApproval', 'Waiting for approval')
        : failure ? say('plugins.design.ui.retry', 'Retry') : say('plugins.design.ui.tellTheAgent', 'Tell the agent');
  return (
    <div className={`dce-flt dce-markbar${props.raised ? ' raised' : ''}`} role="region" aria-label={say('plugins.design.ui.markup', 'Markup')}>
      {props.count ? <>
        <span className="cnt">
          <i />
          {sayCount(props.count, ['plugins.design.ui.1Mark', '1 mark'], ['plugins.design.ui.marks', '{count} marks'])}
        </span>
        <input
          className="dce-prompt"
          value={props.note}
          disabled={!readable || props.pending || props.waitingForApproval}
          placeholder={say('plugins.design.ui.sayWhatToChange', 'Say what to change…')}
          onChange={(event) => props.onNote(event.target.value)}
        />
        <button type="button" className="dce-btn ghost" disabled={!readable || props.pending} onClick={props.onClear}>
          {say('plugins.design.ui.clear', 'Clear')}
        </button>
      </> : null}
      <button type="button" className="dce-btn primary"
        disabled={!unavailable && (!readable || !props.onSend || props.pending || props.waitingForApproval)}
        onClick={unavailable ? props.onRetryRead : props.onSend}>
        {!unavailable ? <DesignIcon name="arrowUp" /> : null}
        {actionLabel}
      </button>
      {failure ? <span role="alert">{failure}</span> : null}
      {readable && props.waitingForApproval ? <span role="status">{say('plugins.design.ui.waitingForApprovalBeforeIt', 'Waiting for approval before it is sent.')}</span> : null}
    </div>
  );
}

/** While Pencil is the tool: the ink and width of the next stroke, and Done to put the pencil down (Esc does too). */
export function DesignPencilPill(props: {
  style: DesignMarkupStrokeStyle;
  onStyle: (style: DesignMarkupStrokeStyle) => void;
  onDone: () => void;
}) {
  const { style } = props;
  return (
    <div className="dce-flt dce-penpill" role="toolbar" aria-label={say('plugins.design.ui.pencil', 'Pencil')}>
      <b className="lbl">{say('plugins.design.ui.drawing2', 'Drawing')}</b>
      {DESIGN_MARKUP_COLORS.map((color) => (
        <button
          key={color.value}
          type="button"
          className={`sw${style.color === color.value ? ' on' : ''}`}
          aria-label={say('plugins.design.ui.ink', '{name} ink', { name: color.name })}
          aria-pressed={style.color === color.value}
          title={color.name}
          onClick={() => props.onStyle({ ...style, color: color.value })}
        >
          <i style={{ background: color.value }} />
        </button>
      ))}
      <i className="dce-dv" />
      <span className="dce-seg">
      {DESIGN_MARKUP_WIDTHS.map((width) => (
        <button
          key={width.value}
          type="button"
          className={style.width === width.value ? 'on' : ''}
          aria-label={say('plugins.design.ui.stroke', '{name} stroke', { name: width.name })}
          aria-pressed={style.width === width.value}
          title={width.name}
          onClick={() => props.onStyle({ ...style, width: width.value })}
        >
          {width.short}
        </button>
      ))}
      </span>
      <i className="dce-dv" />
      <button type="button" className="dce-btn primary done" title={say('plugins.design.ui.doneEsc', 'Done  Esc')} onClick={props.onDone}>{say('plugins.design.ui.done', 'Done')}</button>
    </div>
  );
}

export const DESIGN_EDITOR_PARTS_CSS = `
/* Drawing stands where the tools were: the pencil has the toolbar to itself until Done. */
.dce-penpill{left:50%;bottom:16px;transform:translateX(-50%);height:48px;border-radius:24px;display:flex;align-items:center;gap:2px;padding:0 6px 0 14px;white-space:nowrap}
.dce-penpill .lbl{font-size:var(--dce-body-size);font-weight:var(--dce-semi);margin-right:6px}
.dce-penpill .dce-dv{margin:0 6px;height:18px}
.dce-penpill .sw{width:30px;height:30px;border-radius:15px;display:grid;place-items:center}
.dce-penpill .dce-seg button{flex:none;width:30px;padding:0}
.dce-penpill .sw i{width:22px;height:22px;border-radius:11px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 14%,transparent)}
.dce-penpill .sw:hover:not(.on){background:var(--dce-row-sel)}
.dce-penpill .sw.on{box-shadow:inset 0 0 0 2px var(--dce-sel)}
.dce-penpill .done{height:36px;border-radius:18px;margin-left:2px}
.dce [hidden]{display:none!important}
.dce-count{margin-left:6px;min-width:16px;height:16px;padding:0 4px;border-radius:8px;display:inline-grid;place-items:center;font-style:normal;font-size:var(--dce-micro-size);font-weight:var(--dce-semi);color:var(--dce-sel);background:color-mix(in srgb,var(--dce-sel) 14%,transparent)}
.dce-levels{display:flex;align-items:center;gap:4px;min-height:44px;padding:0 10px 0 8px;border-bottom:1px solid var(--dce-divider);flex:none;flex-wrap:wrap}
.dce-levels .sp{flex:1}
.dce-levels2{flex-basis:100%;display:flex;align-items:center;padding:0 0 8px 2px}
.dce-vseg{flex:none}
.dce-vmore{display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 10px;border-radius:7px;color:var(--dce-text2);font-size:var(--dce-body-size)}
.dce-vmore:hover{color:var(--dce-text)}
.dce-vseg button{flex:none;padding:0 10px;font-size:var(--dce-body-size);height:var(--dce-seg-c-item-h);border-radius:var(--dce-seg-c-item-r)}
.dce-vseg{border-radius:var(--dce-seg-c-r)}
/* A Mix count speaks in the selection blue, over the segmented control's muted counts */
.dce-vseg button em.dce-count{color:var(--dce-sel);font-weight:var(--dce-semi)}
.dce-levels2 .sp{flex:1}
.dce-crumbs{display:flex;align-items:center;min-width:0}
.dce-crumb{display:inline-flex;align-items:center;gap:4px;height:30px;padding:0 8px;border-radius:8px;font-size:var(--dce-label-size);color:var(--dce-text2);white-space:nowrap}
.dce-crumb svg{color:var(--dce-text3)}
.dce-crumb:hover,.dce-crumb[aria-expanded=true]{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-crumb.last{color:var(--dce-text);font-weight:var(--dce-semi)}
.dce-sep{display:grid;place-items:center;color:var(--dce-text3);width:14px}
.dce-pos{font-size:var(--dce-body-size);color:var(--dce-text2);font-variant-numeric:tabular-nums;margin-right:4px}
.dce-prompt{flex:1;min-width:120px;height:32px;padding:0 10px;border-radius:8px;border:1px solid var(--dce-border);background:var(--dce-base);color:var(--dce-text);font:inherit;outline:0;user-select:text}
.dce-prompt:focus{border-color:var(--dce-sel)}
.dce-dfoot{display:flex;align-items:center;gap:4px;height:56px;padding:0 12px;border-top:1px solid var(--dce-divider);flex:none;background:var(--dce-base)}
.dce-dfoot .sp{flex:1}
.dce-lr .eye{display:none;margin-left:auto;width:20px;place-items:center;color:var(--dce-text3)}
.dce-lr:hover .eye,.dce-lr.on .eye,.dce-lr:focus-within .eye,.dce-lr.hid .eye{display:grid}
.dce-lr button.eye{height:20px;border-radius:6px}
.dce-lr button.eye:hover{color:var(--dce-text)}
/* A hidden layer's row dims its glyph and name; its eye stays at full ink so it can be shown again. */
.dce-lr.hid .g,.dce-lr.hid .t{opacity:.55}
/* phone */
.dce-touch .dce-canvas{position:absolute;inset:0}
.dce-ttop{position:absolute;left:12px;right:calc(12px + var(--dce-ttop-end,0px));top:12px;display:flex;align-items:center;gap:8px;z-index:25;pointer-events:none}
.dce-ttop > *{pointer-events:auto;position:relative}
.dce-tcirc{width:44px;height:44px;border-radius:22px;display:grid;place-items:center;color:var(--dce-text);flex:none}
.dce-ttop > .dce-tcenter{min-width:0;margin-inline:auto;height:44px;padding:0 4px;border-radius:22px;display:flex;align-items:center}
.dce-tcenter .dce-seg{background:none;padding:0}
.dce-ttitle{flex:1;min-width:0;height:44px;border-radius:22px;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:0 14px}
.dce-ttitle b{font-size:var(--dce-label-size);line-height:18px;font-weight:var(--dce-semi);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.dce-ttitle .dce-crumbw{max-width:100%;min-width:0}
.dce-ttitle button.dce-title{max-width:100%;min-width:0}
.dce-ttitle span{font-size:var(--dce-micro-size);line-height:14px;color:var(--dce-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:100%}
.dce-ttitle .dce-title > span{font-size:inherit;line-height:inherit;color:inherit}
.dce-tquick{left:16px;right:16px;bottom:92px;height:48px;border-radius:24px;display:flex;align-items:center;gap:2px;padding:0 4px}
.dce-tquick button{flex:1;height:40px;border-radius:20px;display:inline-flex;align-items:center;justify-content:center;gap:6px;font-size:var(--dce-label-size);font-weight:var(--dce-semi);white-space:nowrap}
.dce-tquick button.ask{flex:1.2;background:var(--dce-text);color:var(--dce-base)}
.dce-tquick button.more{flex:none;width:40px}
.dce-tpill{left:16px;right:16px;bottom:16px;height:64px;border-radius:32px;display:flex;align-items:center;justify-content:space-between;padding:0 6px}
.dce-tpill button{flex:1 1 auto;height:52px;min-width:44px;border-radius:26px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;color:var(--dce-text2)}
.dce-tpill button span{font-size:var(--dce-micro-size);line-height:14px;font-weight:var(--dce-medium)}
.dce-tpill button.on{background:var(--dce-row-sel);color:var(--dce-text)}
.dce-tpill button.on span{font-weight:var(--dce-semi)}
/* The longest translated names still stand apart on the narrowest phones. */
@media (max-width:374px){.dce-tpill{left:12px;right:12px}}
.dce-sheet{position:absolute;left:0;right:0;bottom:0;z-index:30;background:var(--dce-float);border-radius:18px 18px 0 0;box-shadow:0 -1px 0 color-mix(in srgb,var(--dce-text) 7%,transparent),0 -12px 40px rgba(0,0,0,.14);display:flex;flex-direction:column}
.dce-sheet:focus{outline:none}
.dce-sheet.medium{height:calc(var(--dce-sheet-medium) * 1%)}.dce-sheet.large{height:74%}
.dce-sheet.fit{max-height:74%}.dce-sheet.fit .sbody{flex:0 1 auto}
.dce-sheet .grab{height:22px;display:grid;place-items:center;flex:none}
.dce-sheet .grab i{width:36px;height:5px;border-radius:3px;background:color-mix(in srgb,var(--dce-text) 20%,transparent)}
.dce-sheet .sbody{flex:1;min-height:0;display:flex;flex-direction:column;padding:0 16px}
/* The sheet body already owns the 16 px gutter; the Inspector body inside it adds none */
.dce-sheet .dce-ibody{margin:0 -16px;padding:0 16px 16px}
/* Under the tabs, the layer this sheet changes */
.dce-sheet .dce-itabs{order:-1}
.dce-sheet .dce-ih{flex:none;padding:0 0 10px;border-bottom:1px solid var(--dce-divider)}
.dce-sheet .dce-ih .g{display:none}
.dce-sheethead{display:flex;align-items:center;gap:8px;height:40px;flex:none}
.dce-sheethead :is(b,h2){flex:1;font-size:17px;line-height:22px;font-weight:var(--dce-semi)}
.dce-sheethead h2{margin:0;min-width:0;overflow-wrap:anywhere}
.dce-sheethead:has(h2){height:auto;min-height:40px}
.dce-sheethead:has(em) h2{flex:0 1 auto}
.dce-sheethead em{margin-right:auto;font-style:normal;font-size:var(--dce-label-size);font-variant-numeric:tabular-nums;color:var(--dce-text3)}
.dce-sheethead>.dce-crumbw{min-width:0}
.dce-pagepick{display:inline-flex;align-items:center;gap:6px;min-width:0;max-width:100%;height:32px;padding:0 12px;border-radius:16px;background:var(--dce-field);font-size:var(--dce-label-size);font-weight:var(--dce-semi)}
.dce-pagepick svg{flex:none;color:var(--dce-text3)}
.dce-pagepick span{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 30 pt visual rows; the chevron and the eye extend an invisible 44 × 44 target past the row */
.dce-touch .dce-lr{height:30px;font-size:15px;border-radius:8px;--dce-lr-step:18px}
.dce-touch .dce-lr .g svg{width:15px;height:15px}
.dce-touch .dce-lr .car,.dce-touch .dce-lr .eye{position:relative}
.dce-touch .dce-lr .car::after,.dce-touch .dce-lr .eye::after{content:'';position:absolute;left:50%;top:50%;width:44px;height:44px;transform:translate(-50%,-50%)}
.dce-touch .dce-lr .eye{display:grid;place-items:center;width:24px;color:var(--dce-text3)}
.dce-touch .dce-lr .ag{margin-right:2px}
.dce-touch .dce-lr.on{background:color-mix(in srgb,var(--dce-sel) 13%,transparent)}
.dce-touch .dce-seg button{height:32px;font-size:15px}
.dce-touch .dce-itabs{margin:0 0 10px}
/* tokens body */
.dce-toktheme .dce-seg,.dce-tokview{flex:none;width:fit-content}
.dce-toktheme .dce-seg button,.dce-tokview button{flex:none}
.dce-tokmodes{font-size:var(--dce-meta-size);line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dce-toklist{display:flex;flex-direction:column;margin:0 -6px}
.dce-tokrow{display:flex;align-items:center;gap:10px;height:28px;padding:0 6px;border-radius:6px;width:100%;text-align:left}
.dce-tokrow:hover,.dce-tokrow.on{background:var(--dce-row-sel)}
.dce-tokrow .sw{width:16px;height:16px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 20%,transparent);flex:none}
.dce-tokrow.on .sw{box-shadow:0 0 0 1.5px var(--dce-base),0 0 0 3px var(--dce-text)}
.dce-tokrow .n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;font-size:var(--dce-meta-size)}
.dce-tokrow .v{color:var(--dce-text3);font-size:var(--dce-meta-size)}
.dce-tokens.phone .dce-tokrow{height:32px}
.dce-tokens.phone .dce-tokrow .sw{width:24px;height:24px;border-radius:6px}
.dce-tokens.phone .dce-tokrow .n{font-size:14px}
.dce-tokform{display:grid;gap:10px;padding:12px;border-radius:10px;background:color-mix(in srgb,var(--dce-text) 4%,transparent);font-size:var(--dce-meta-size)}
.dce-toklist .dce-tokform{margin:6px 6px 10px}
.dce-tokform .fld{display:flex;flex-direction:column;gap:4px;min-width:0}
.dce-tokform .fld > span:first-child{display:flex;align-items:center;gap:4px;font-weight:var(--dce-semi);line-height:var(--dce-meta-line);color:var(--dce-text2)}
.dce-tokform .dce-f{height:32px}
.dce-tokform .dce-f:not(:focus-within){background:none;box-shadow:inset 0 0 0 1px var(--dce-divider)}
.dce-tokform .dce-f input{font-size:var(--dce-meta-size)}
.dce-tokform .dce-f:has(input[aria-invalid=true]){box-shadow:inset 0 0 0 1.5px var(--happier-plugin-color-red,#d64545)}
.dce-tokform .vals{display:grid;grid-template-columns:repeat(auto-fit,minmax(100px,1fr));gap:8px}
.dce-tokform .well{position:relative;display:grid;flex:none}
.dce-tokform .well .sw{width:14px;height:14px;border-radius:4px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 20%,transparent)}
.dce-tokform .well input{position:absolute;inset:-8px -4px;width:calc(100% + 8px);height:calc(100% + 16px);opacity:0;cursor:pointer}
.dce-tokform .well:focus-within .sw{box-shadow:0 0 0 1.5px var(--dce-base),0 0 0 3px var(--dce-sel)}
.dce-tokform p{margin:0;line-height:var(--dce-meta-line);color:var(--dce-text3)}
.dce-tokform .acts{display:flex;justify-content:flex-end;gap:6px}
.dce-oklch{display:grid;gap:2px}
.dce-oklch .dce-tokrow.other.slider{padding:2px 0}
.dce-tokgrid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.dce-tokgrid button{display:flex;flex-direction:column;gap:4px;min-width:0;text-align:left}
.dce-tokgrid i{display:block;width:100%;aspect-ratio:1;border-radius:8px;box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--dce-text) 10%,transparent)}
.dce-tokgrid button.on i{box-shadow:0 0 0 2px var(--dce-base),0 0 0 4px var(--dce-text)}
.dce-tokgrid span{font-size:var(--dce-micro-size);color:var(--dce-text2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dce-tokother{padding-top:6px}
.dce-tokother .dce-tokrow.other{height:auto;padding:6px}
.dce-tokrow .nm{flex:1;display:flex;flex-direction:column}
.dce-tokrow .nm b{font-weight:var(--dce-regular);font-size:var(--dce-body-size)}
.dce-tokrow .nm span{font-size:var(--dce-micro-size);color:var(--dce-text3)}
.dce-tokens.phone .dce-tokrow .nm b{font-size:15px}
.dce-tokrow.slider{gap:12px}
.dce-tokrow.slider .nm{flex:none;min-width:72px}
/* The slider: plugin-ui's slider metrics (ink track and thumb, surface ring), as the hosted HTML kit draws it. */
input[type=range].dce-range{-webkit-appearance:none;appearance:none;flex:1;min-width:0;height:var(--dce-slider-thumb);margin:0;background:transparent;cursor:pointer}
input[type=range].dce-range::-webkit-slider-runnable-track{height:var(--dce-slider-track);border-radius:calc(var(--dce-slider-track) / 2);background:linear-gradient(to right,var(--dce-text) var(--fill,50%),var(--happier-plugin-color-control,var(--dce-field)) var(--fill,50%))}
input[type=range].dce-range::-moz-range-track{height:var(--dce-slider-track);border-radius:calc(var(--dce-slider-track) / 2);background:var(--happier-plugin-color-control,var(--dce-field))}
input[type=range].dce-range::-moz-range-progress{height:var(--dce-slider-track);border-radius:calc(var(--dce-slider-track) / 2);background:var(--dce-text)}
input[type=range].dce-range::-webkit-slider-thumb{-webkit-appearance:none;box-sizing:border-box;width:var(--dce-slider-thumb);height:var(--dce-slider-thumb);margin-top:calc((var(--dce-slider-track) - var(--dce-slider-thumb)) / 2);border-radius:50%;background:var(--dce-text);border:var(--dce-slider-ring) solid var(--dce-base)}
input[type=range].dce-range::-moz-range-thumb{box-sizing:border-box;width:var(--dce-slider-thumb);height:var(--dce-slider-thumb);border-radius:50%;background:var(--dce-text);border:var(--dce-slider-ring) solid var(--dce-base)}
.dce-tokrow.slider .v{min-width:24px;text-align:right;font-variant-numeric:tabular-nums}
.dce-step{display:inline-flex;align-items:center;gap:2px;height:32px;padding:0 2px;border-radius:16px;background:var(--dce-field)}
.dce-step button{width:28px;height:28px;border-radius:14px;display:grid;place-items:center;color:var(--dce-text)}
.dce-step button:disabled{color:var(--dce-text3);cursor:default}
.dce-step b{min-width:24px;text-align:center;font-weight:var(--dce-semi);font-variant-numeric:tabular-nums}
/* inspector editing */
.dce-cssedit{width:100%;resize:vertical;padding:8px;border-radius:6px;border:1px solid var(--dce-sel);background:var(--dce-base);color:var(--dce-text);font-family:var(--dce-mono);font-size:var(--dce-meta-size);line-height:20px;outline:0;user-select:text}
.dce-row2 .sp{flex:1}
.dce-btn.sm{height:28px;padding:0 10px;font-size:var(--dce-body-size)}
.dce-f.grow{flex:1}
/* markup: red marks, white halo, numbered steps */
.dce-markup{position:absolute;inset:0;width:100%;height:100%;pointer-events:none;z-index:8;overflow:visible}
.dce-markup.on{pointer-events:auto;cursor:crosshair;touch-action:none}
.dce-markup .halo{fill:none;stroke:#fff;stroke-linecap:round;stroke-linejoin:round;opacity:.9}
.dce-markup .mark{fill:none;stroke-linecap:round;stroke-linejoin:round}
.dce-markup .step{stroke:#fff;stroke-width:2}
.dce-markup .stepn{fill:#fff;font:600 11px/1 var(--dce-font);text-anchor:middle}
.dce-markbar{left:50%;bottom:76px;transform:translateX(-50%);width:min(560px,calc(100% - 32px));height:48px;border-radius:24px;display:flex;align-items:center;gap:8px;padding:0 6px 0 14px}
.dce-markbar .cnt{display:inline-flex;align-items:center;gap:6px;font-size:var(--dce-body-size);font-weight:var(--dce-semi);white-space:nowrap}
.dce-markbar .cnt i{width:8px;height:8px;border-radius:4px;background:#FF3B30}
.dce-markbar .dce-btn{height:36px;border-radius:18px}
.dce-touch .dce-markbar{bottom:92px}
.dce-touch .dce-markbar.raised{bottom:148px}
/* Phone: the bar becomes a footer: the note on its own line, then Clear beside Tell the agent, so the drawing keeps its room. */
@media (max-width:520px){
.dce-markbar{flex-wrap:wrap;width:calc(100% - 16px);height:auto;border-radius:16px;gap:8px;padding:10px}
.dce-markbar .dce-prompt{flex:1 1 calc(100% - 110px);min-width:0}
.dce-markbar .dce-btn{height:44px;border-radius:12px;justify-content:center}
.dce-markbar .dce-btn.primary{flex:1 1 0}
.dce-markbar>[role]{flex:1 0 100%}
.dce-penpill{padding-left:6px}
.dce-penpill .lbl{display:none}
}
/* A Board card on a phone: every ink and every word stays inside it. */
@media (max-width:360px){
.dce-penpill .sw{width:26px;height:26px}
.dce-penpill .dce-seg button{width:26px}
.dce-penpill .dce-dv{margin:0 3px}
.dce-tquick button{flex:1 1 auto}
.dce-tquick button.ask{flex:1 1 auto;padding:0 10px}
.dce-tquick button:not(.ask):not(.more) svg{display:none}
}
`;
