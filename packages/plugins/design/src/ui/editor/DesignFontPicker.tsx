import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { ArtifactRevisionV1 } from '@happier-dev/plugin-sdk/resources';
import { createDesignFontRegistration, type DesignFontFace } from '../../render/renderDesignFrame.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu, DesignMenuHead } from './DesignMenu.js';
import { say } from '../designText.js';

type Generic = 'sans-serif' | 'serif' | 'monospace' | 'cursive';

/**
 * Families people reach for first. Any other Google Fonts family works by its exact name (`fonts/add` fetches it);
 * this list only seeds the picker, it is not the catalogue.
 */
const GOOGLE_FONTS: readonly (readonly [string, Generic, string])[] = [
  ['Inter', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Roboto', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Open Sans', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Lato', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Montserrat', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Poppins', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Nunito', 'sans-serif', say('plugins.design.ui.rounded', 'Rounded')],
  ['Work Sans', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['DM Sans', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Manrope', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Plus Jakarta Sans', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Space Grotesk', 'sans-serif', say('plugins.design.ui.display', 'Display')],
  ['Bricolage Grotesque', 'sans-serif', say('plugins.design.ui.display', 'Display')],
  ['Outfit', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Sora', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Raleway', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['IBM Plex Sans', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Archivo', 'sans-serif', say('plugins.design.ui.sans', 'Sans')],
  ['Oswald', 'sans-serif', say('plugins.design.ui.condensed', 'Condensed')],
  ['Bebas Neue', 'sans-serif', say('plugins.design.ui.display', 'Display')],
  ['Playfair Display', 'serif', say('plugins.design.ui.serifDisplay', 'Serif display')],
  ['Merriweather', 'serif', say('plugins.design.ui.serif', 'Serif')],
  ['Lora', 'serif', say('plugins.design.ui.serif', 'Serif')],
  ['Libre Baskerville', 'serif', say('plugins.design.ui.serif', 'Serif')],
  ['Source Serif 4', 'serif', say('plugins.design.ui.serif', 'Serif')],
  ['Fraunces', 'serif', say('plugins.design.ui.serifDisplay', 'Serif display')],
  ['DM Serif Display', 'serif', say('plugins.design.ui.serifDisplay', 'Serif display')],
  ['Cormorant Garamond', 'serif', say('plugins.design.ui.serif', 'Serif')],
  ['EB Garamond', 'serif', say('plugins.design.ui.serif', 'Serif')],
  ['JetBrains Mono', 'monospace', say('plugins.design.ui.mono', 'Mono')],
  ['IBM Plex Mono', 'monospace', say('plugins.design.ui.mono', 'Mono')],
  ['Space Mono', 'monospace', say('plugins.design.ui.mono', 'Mono')],
  ['Fira Code', 'monospace', say('plugins.design.ui.mono', 'Mono')],
  ['Caveat', 'cursive', say('plugins.design.ui.handwriting', 'Handwriting')],
  ['Dancing Script', 'cursive', say('plugins.design.ui.handwriting', 'Handwriting')],
];

const GOOGLE_FONT_FAMILIES: ReadonlySet<string> = new Set(
  GOOGLE_FONTS.map(([family]) => family),
);

export type DesignSystemFontSource = Readonly<{ artifactId: string; revision: ArtifactRevisionV1 }>;
export type DesignSystemFonts = Readonly<{ source: DesignSystemFontSource; faces: readonly DesignFontFace[] }>;

/** What the Typography font field can offer: the families already in this Work, and `fonts/add` when the viewer can write. */
type DesignFontControlsValue = Readonly<{
  families: readonly string[];
  familySet: ReadonlySet<string>;
  add?: (family: string, onAdded: () => void, system?: DesignSystemFontSource) => void;
  readSystemFonts?: () => Promise<DesignSystemFonts | undefined>;
}>;
const DesignFontControls = createContext<DesignFontControlsValue>({
  families: [],
  familySet: new Set(),
});

export function DesignFontControlsProvider({
  fonts,
  add,
  readSystemFonts,
  children,
}: {
  fonts?: readonly DesignFontFace[];
  add?: DesignFontControlsValue['add'];
  readSystemFonts?: DesignFontControlsValue['readSystemFonts'];
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const familySet = new Set((fonts ?? []).map((face) => face.family));
    return {
      families: [...familySet].sort((a, b) => a.localeCompare(b)),
      familySet,
      add,
      readSystemFonts,
    };
  }, [fonts, add, readSystemFonts]);
  return (
    <DesignFontControls.Provider value={value}>
      {children}
    </DesignFontControls.Provider>
  );
}

/** The first family a `font-family` value names, unquoted; a token reference reads as its token. */
export function designFirstFontFamily(value: string): string {
  const first = value.split(',')[0]?.trim() ?? '';
  return first.replace(/^(['"])(.*)\1$/u, '$2');
}

/** A family as a `font-family` value: quoted, with its generic fallback when it is known. */
export function designFontFamilyValue(
  family: string,
  generic?: Generic,
): string {
  const quoted = `"${family.replace(/["\\]/gu, '')}"`;
  return generic ? `${quoted}, ${generic}` : quoted;
}

type Row = Readonly<{
  family: string;
  caption: string;
  generic?: Generic;
  source: 'work' | 'system' | 'google';
}>;

/**
 * The Typography font field (Design Lab 4 · type): the family drawn in its own face with where it comes from; it opens
 * the Font picker: this Work’s fonts, the linked System’s fonts, then Google Fonts. Picking a family from outside
 * the Work adds its faces through `fonts/add` before applying the family. A layer without a font of its own names the
 * one it takes over (`inherited`), when that is known.
 */
export function DesignFontFamilyField({
  value,
  inherited,
  onPick,
}: {
  value: string;
  inherited?: string;
  onPick?: (value: string) => void;
}) {
  const controls = useContext(DesignFontControls);
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [systemFonts, setSystemFonts] = useState<DesignSystemFonts>();
  const anchor = useRef<HTMLSpanElement>(null);
  const { readSystemFonts } = controls;
  useEffect(() => {
    if (!open || !readSystemFonts || !anchor.current) return;
    let active = true;
    const updateFonts = createDesignFontRegistration(anchor.current.ownerDocument);
    void readSystemFonts().then(result => {
      if (!active) return;
      updateFonts(result?.faces.filter(face => !controls.familySet.has(face.family)));
      setSystemFonts(result);
    });
    return () => { active = false; updateFonts(); };
  }, [open, readSystemFonts, controls.familySet]);
  const current = designFirstFontFamily(value);
  const inheritedFamily = current ? '' : designFirstFontFamily(inherited ?? '');
  const shown = current || inheritedFamily || say('plugins.design.ui.inherited', 'Inherited');
  const shownFace = { fontFamily: value || (inheritedFamily ? inherited : undefined) };
  const inWork = controls.familySet.has(current);
  const source = inWork
    ? say('plugins.design.ui.inThisWork', 'In this design')
    : GOOGLE_FONT_FAMILIES.has(current)
      ? 'Google Fonts'
      : current
        ? say('plugins.design.ui.notInThisWork', 'Not in this design')
        : say('plugins.design.ui.inherited', 'Inherited');
  if (!onPick) {
    return (
      <span className="dce-fbox quiet dce-fontfld" aria-label={say('plugins.design.ui.font', 'Font')}>
        <span className="v" style={shownFace}>{shown}</span>
        {inheritedFamily ? <span className="s">{source}</span> : null}
      </span>
    );
  }
  const add = controls.add;
  const row = (option: Row, close: () => void) => (
    <button
      key={`${option.source}:${option.family}`}
      type="button"
      role="option"
      aria-selected={option.family === current}
      className={`dce-mi2 dce-fontrow${option.family === current ? ' on' : ''}`}
      onClick={() => {
        close();
        setQuery('');
        const pick = () => onPick(designFontFamilyValue(option.family, option.generic));
        if (option.source === 'work') pick();
        else add?.(option.family, pick, option.source === 'system' ? systemFonts?.source : undefined);
      }}
    >
      <span
        className="t"
        style={{
          fontFamily: designFontFamilyValue(option.family, option.generic),
        }}
      >
        {option.family}
      </span>
      <span className="c">{option.caption}</span>
      {option.family === current ? <DesignIcon name="check" size={14} /> : null}
    </button>
  );
  return (
    <>
      <DesignStylesheet css={DESIGN_FONT_PICKER_CSS} />
      <DesignMenu
        label={say('plugins.design.ui.font', 'Font')}
        role="dialog"
        triggerLabel={say('plugins.design.ui.font2', 'Font: {Inherited}', { Inherited: inheritedFamily ? `${shown} · ${source}` : shown })}
        triggerClassName="dce-fbox dce-fontfld"
        menuClassName="dce-fontpop" side="beside"
        onOpen={() => { setQuery(''); setOpen(true); }}
        onClose={() => { setOpen(false); setSystemFonts(undefined); }}
        trigger={
          <>
            <span ref={anchor} className="v" style={shownFace}>
              {shown}
            </span>
            {/* The source names where the family comes from; a field that only says Inherited needs no second word. */}
            {current || inheritedFamily ? <span className="s">{source}</span> : null}
            <DesignIcon name="chevD" size={12} />
          </>
        }
      >
        {(close) => {
          const exact = query.trim();
          const q = exact.toLowerCase();
          const matches = (candidate: Row) =>
            !q || `${candidate.family} ${candidate.caption}`.toLowerCase().includes(q);
          const work: readonly Row[] = controls.families
            .map((family): Row => ({ family, caption: say('plugins.design.ui.inThisWork', 'In this design'), source: 'work' }))
            .filter(matches);
          const systemFamilies = new Set(systemFonts?.faces.map(face => face.family));
          const systemLabel = say('plugins.design.ui.designSystem', 'Design system');
          const systemRows = [...systemFamilies].filter(family => !controls.familySet.has(family)).sort((a, b) => a.localeCompare(b))
            .map((family): Row => ({ family, caption: systemLabel, source: 'system' })).filter(matches);
          const googleRows: readonly Row[] = add
            ? GOOGLE_FONTS.filter(([family]) => !controls.familySet.has(family) && !systemFamilies.has(family))
                .map(([family, generic, caption]): Row => ({
                  family,
                  generic,
                  caption,
                  source: 'google',
                }))
                .filter(matches)
            : [];
          const exactMatch = (option: Row) => option.family.toLowerCase() === q;
          const tryExact = Boolean(add && q) && !work.some(exactMatch) && !systemRows.some(exactMatch) && !googleRows.some(exactMatch);
          return (
            <>
              <DesignMenuHead title={say('plugins.design.ui.font', 'Font')} onClose={close} />
              <span className="dce-fbox dce-fontq">
                <DesignIcon name="search" size={14} />
                <input
                  aria-label={say('plugins.design.ui.searchFonts', 'Search fonts')}
                  placeholder={
                    add
                      ? say('plugins.design.ui.searchFontsOrTypeA', 'Search fonts or type a Google Fonts name')
                      : say('plugins.design.ui.searchFonts', 'Search fonts')
                  }
                  value={query}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
              </span>
              <div role="listbox" aria-label={say('plugins.design.ui.fonts', 'Fonts')} className="dce-fontlist">
                {work.length ? <div className="h">{say('plugins.design.ui.inThisWork', 'In this design')}</div> : null}
                {work.map((option) => row(option, close))}
                {systemRows.length ? <div className="h">{systemLabel}</div> : null}
                {systemRows.map((option) => row(option, close))}
                {googleRows.length ? <div className="h">Google Fonts</div> : null}
                {googleRows.map((option) => row(option, close))}
                {tryExact ? (
                  <>
                    {!work.length && !systemRows.length && !googleRows.length ? (
                      <p className="dce-hint dce-fontnone">
                        {say('plugins.design.ui.noFontInTheList', 'No font in the list matches “{exact}”.', { exact })}
                      </p>
                    ) : null}
                    {row(
                      {
                        family: exact,
                        caption: say('plugins.design.ui.googleFontsByName', 'Google Fonts by name'),
                        source: 'google',
                      },
                      close,
                    )}
                  </>
                ) : null}
                {!work.length && !systemRows.length && !googleRows.length && !tryExact ? (
                  <p className="dce-hint dce-fontnone">
                    {q
                      ? say('plugins.design.ui.noFontInThisWork', 'No font in this design matches “{trim}”.', { trim: exact })
                      : say('plugins.design.ui.thisWorkHasNoFonts', 'This design has no fonts of its own yet.')}
                  </p>
                ) : null}
              </div>
              {add ? (
                <p className="dce-hint dce-fontfoot">
                  {say('plugins.design.ui.pickingAGoogleFamilyAdds', 'Picking a Google family adds it to this design.')}
                </p>
              ) : null}
            </>
          );
        }}
      </DesignMenu>
    </>
  );
}

const DESIGN_FONT_PICKER_CSS = `
.dce-fontfld{width:100%}
.dce-fontfld .v{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dce-body-size)}
.dce-fontfld .s{color:var(--dce-text3);font-size:var(--dce-meta-size);white-space:nowrap}
.dce-fontpop{width:300px;padding:6px;display:flex;flex-direction:column;gap:4px}
.dce-fontq{height:30px;padding:0 8px;color:var(--dce-text3)}
.dce-fontq input{flex:1;min-width:0;border:0;background:none;font:inherit;color:var(--dce-text);outline:none}
.dce-fontlist{display:flex;flex-direction:column;gap:1px;max-height:320px;overflow-y:auto;scrollbar-width:thin}
.dce-fontlist .h{padding:6px 10px 2px;font-size:var(--dce-meta-size);color:var(--dce-text3);font-weight:var(--dce-medium)}
.dce-fontrow{height:34px}
.dce-fontrow .t{font-size:16px;color:var(--dce-text)}
.dce-fontnone{margin:0;padding:6px 10px}
.dce-fontfoot{margin:0;padding:4px 10px 2px;border-top:1px solid var(--dce-divider)}
`;
