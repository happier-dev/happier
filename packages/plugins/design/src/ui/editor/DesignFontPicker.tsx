import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
} from 'react';

import type { DesignFontFace } from '../../render/renderDesignFrame.js';
import { DesignStylesheet } from '../DesignStylesheet.js';
import { DesignIcon } from './designIcons.js';
import { DesignMenu } from './DesignMenu.js';

type Generic = 'sans-serif' | 'serif' | 'monospace' | 'cursive';

/**
 * Families people reach for first. Any other Google Fonts family works by its exact name (`fonts/add` fetches it);
 * this list only seeds the picker, it is not the catalogue.
 */
const GOOGLE_FONTS: readonly (readonly [string, Generic, string])[] = [
  ['Inter', 'sans-serif', 'Sans'],
  ['Roboto', 'sans-serif', 'Sans'],
  ['Open Sans', 'sans-serif', 'Sans'],
  ['Lato', 'sans-serif', 'Sans'],
  ['Montserrat', 'sans-serif', 'Sans'],
  ['Poppins', 'sans-serif', 'Sans'],
  ['Nunito', 'sans-serif', 'Rounded'],
  ['Work Sans', 'sans-serif', 'Sans'],
  ['DM Sans', 'sans-serif', 'Sans'],
  ['Manrope', 'sans-serif', 'Sans'],
  ['Plus Jakarta Sans', 'sans-serif', 'Sans'],
  ['Space Grotesk', 'sans-serif', 'Display'],
  ['Bricolage Grotesque', 'sans-serif', 'Display'],
  ['Outfit', 'sans-serif', 'Sans'],
  ['Sora', 'sans-serif', 'Sans'],
  ['Raleway', 'sans-serif', 'Sans'],
  ['IBM Plex Sans', 'sans-serif', 'Sans'],
  ['Archivo', 'sans-serif', 'Sans'],
  ['Oswald', 'sans-serif', 'Condensed'],
  ['Bebas Neue', 'sans-serif', 'Display'],
  ['Playfair Display', 'serif', 'Serif display'],
  ['Merriweather', 'serif', 'Serif'],
  ['Lora', 'serif', 'Serif'],
  ['Libre Baskerville', 'serif', 'Serif'],
  ['Source Serif 4', 'serif', 'Serif'],
  ['Fraunces', 'serif', 'Serif display'],
  ['DM Serif Display', 'serif', 'Serif display'],
  ['Cormorant Garamond', 'serif', 'Serif'],
  ['EB Garamond', 'serif', 'Serif'],
  ['JetBrains Mono', 'monospace', 'Mono'],
  ['IBM Plex Mono', 'monospace', 'Mono'],
  ['Space Mono', 'monospace', 'Mono'],
  ['Fira Code', 'monospace', 'Mono'],
  ['Caveat', 'cursive', 'Handwriting'],
  ['Dancing Script', 'cursive', 'Handwriting'],
];

const GOOGLE_FONT_FAMILIES: ReadonlySet<string> = new Set(
  GOOGLE_FONTS.map(([family]) => family),
);

/** What the Typography font field can offer: the families already in this Work, and `fonts/add` when the viewer can write. */
type DesignFontControlsValue = Readonly<{
  families: readonly string[];
  familySet: ReadonlySet<string>;
  add?: (family: string) => void;
}>;
const DesignFontControls = createContext<DesignFontControlsValue>({
  families: [],
  familySet: new Set(),
});

export function DesignFontControlsProvider({
  fonts,
  add,
  children,
}: {
  fonts?: readonly DesignFontFace[];
  add?: (family: string) => void;
  children: ReactNode;
}) {
  const value = useMemo(() => {
    const familySet = new Set((fonts ?? []).map((face) => face.family));
    return {
      families: [...familySet].sort((a, b) => a.localeCompare(b)),
      familySet,
      ...(add ? { add } : {}),
    };
  }, [fonts, add]);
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
  google: boolean;
}>;

/**
 * The Typography font field (Design Lab 4 · type): the family drawn in its own face with where it comes from; it opens
 * the Font picker: this Work's fonts first, then Google Fonts, each row in its own face. Picking a Google family sets
 * it and adds it to this Work through `fonts/add`. There is no file upload.
 */
export function DesignFontFamilyField({
  value,
  onPick,
}: {
  value: string;
  onPick?: (value: string) => void;
}) {
  const controls = useContext(DesignFontControls);
  const [query, setQuery] = useState('');
  const current = designFirstFontFamily(value);
  const inWork = controls.familySet.has(current);
  const source = inWork
    ? 'In this Work'
    : GOOGLE_FONT_FAMILIES.has(current)
      ? 'Google Fonts'
      : current
        ? 'Not in this Work'
        : 'Inherited';
  if (!onPick) {
    return (
      <span className="dce-fbox quiet dce-fontfld" aria-label="Font">
        <span className="v" style={{ fontFamily: value || undefined }}>
          {current || 'Inherited'}
        </span>
      </span>
    );
  }
  const add = controls.add;
  const row = (option: Row, close: () => void) => (
    <button
      key={`${option.google ? 'g' : 'w'}:${option.family}`}
      type="button"
      role="option"
      aria-selected={option.family === current}
      className={`dce-mi2 dce-fontrow${option.family === current ? ' on' : ''}`}
      onClick={() => {
        close();
        setQuery('');
        onPick(designFontFamilyValue(option.family, option.generic));
        if (option.google) add?.(option.family);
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
        label="Font"
        role="dialog"
        triggerLabel={`Font: ${current || 'Inherited'}`}
        triggerClassName="dce-fbox dce-fontfld"
        menuClassName="dce-fontpop" side="beside"
        onOpen={() => setQuery('')}
        trigger={
          <>
            <span className="v" style={{ fontFamily: value || undefined }}>
              {current || 'Inherited'}
            </span>
            {/* An inherited font already says so in its name; the source names where a set family comes from. */}
            {current ? <span className="s">{source}</span> : null}
            <DesignIcon name="chevD" size={12} />
          </>
        }
      >
        {(close) => {
          const q = query.trim().toLowerCase();
          const matches = (candidate: Row) =>
            !q || `${candidate.family} ${candidate.caption}`.toLowerCase().includes(q);
          const work: readonly Row[] = controls.families
            .map((family) => ({ family, caption: 'In this Work', google: false }))
            .filter(matches);
          const googleRows: readonly Row[] = add
            ? GOOGLE_FONTS.filter(([family]) => !controls.familySet.has(family))
                .map(([family, generic, caption]) => ({
                  family,
                  generic,
                  caption,
                  google: true,
                }))
                .filter(matches)
            : [];
          const exact = query.trim();
          const tryExact = Boolean(add && exact) && !work.length && !googleRows.length
            && !controls.families.some((family) => family.toLowerCase() === exact.toLowerCase());
          return (
            <>
              <span className="dce-fbox dce-fontq">
                <DesignIcon name="search" size={14} />
                <input
                  aria-label="Search fonts"
                  placeholder={
                    add
                      ? 'Search fonts or type a Google Fonts name'
                      : 'Search fonts'
                  }
                  value={query}
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  onChange={(event) => setQuery(event.currentTarget.value)}
                />
              </span>
              <div role="listbox" aria-label="Fonts" className="dce-fontlist">
                {work.length ? <div className="h">In this Work</div> : null}
                {work.map((option) => row(option, close))}
                {googleRows.length ? <div className="h">Google Fonts</div> : null}
                {googleRows.map((option) => row(option, close))}
                {tryExact ? (
                  <>
                    {!work.length && !googleRows.length ? (
                      <p className="dce-hint dce-fontnone">
                        No font in the list matches “{exact}”.
                      </p>
                    ) : null}
                    {row(
                      {
                        family: exact,
                        caption: 'Google Fonts by name',
                        google: true,
                      },
                      close,
                    )}
                  </>
                ) : null}
                {!work.length && !googleRows.length && !tryExact ? (
                  <p className="dce-hint dce-fontnone">
                    {q
                      ? `No font in this Work matches “${query.trim()}”.`
                      : 'This Work has no fonts of its own yet.'}
                  </p>
                ) : null}
              </div>
              {add ? (
                <p className="dce-hint dce-fontfoot">
                  Picking a Google family adds it to this Work.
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
.dce-fontfld .v{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:15px}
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
