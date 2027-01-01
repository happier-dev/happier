import { useRef } from 'react';
import { createPortal } from 'react-dom';

import { formatHappierDataBytes } from '@happier-dev/plugin-ui/components';

import { formatDesignDay, formatDesignTime } from '../designIntlCache.js';
import { designLocale, say } from '../designText.js';
import { DesignMenu } from '../editor/DesignMenu.js';
import { DesignIcon } from '../editor/designIcons.js';
import { DesignSheet } from '../editor/designEditorParts.js';
import type { DesignBuiltVersion } from './designBuiltView.js';

export const designBuiltName = (number: number) => say('plugins.design.built.number', 'Built {number}', { number });

export function designBuiltTime(at: number) {
    const time = formatDesignTime(at);
    return new Date(at).toDateString() === new Date().toDateString()
        ? say('plugins.design.built.todayAt', 'today at {time}', { time }) : say('plugins.design.built.dayAt', '{date} at {time}', { date: formatDesignDay(at), time });
}

const sentence = (text: string) => text.charAt(0).toLocaleUpperCase() + text.slice(1);
/** “Claude, today at 14:05”, or the time alone while nobody opened it yet. */
export function designBuiltBy({ by, createdAt }: Pick<DesignBuiltVersion, 'by' | 'createdAt'>) {
    const time = designBuiltTime(createdAt);
    return by ? `${by.you ? say('plugins.design.built.you', 'You') : by.name}, ${time}` : sentence(time);
}

/** “Today at 14:05 · Claude”, in the list. */
function designBuiltListed({ by, added, createdAt }: DesignBuiltVersion) {
    const who = added && by?.you ? say('plugins.design.built.yourPictureListed', 'Your picture') : by?.you ? say('plugins.design.built.you', 'You') : by?.name;
    const time = sentence(designBuiltTime(createdAt));
    return who ? `${time} · ${who}` : time;
}

type SwitchProps = Readonly<{
    surface: string;
    /** What the design offers beside itself: Fill, on a design with parameters. */
    surfaces: ReadonlyArray<readonly [id: string, text: string]>;
    onSurface: (id: string) => void;
    versions: readonly DesignBuiltVersion[];
    number: number | undefined;
    onNumber: (number: number) => void;
    onAddPicture?: (file: File) => void;
    onDelete?: () => void;
    touch: boolean;
    /** On a phone the list is a sheet, which the bar's menu button opens too. */
    listOpen: boolean;
    onListOpen: (open: boolean) => void;
    onMenuOpen?: () => void;
}>;

/** Design · Built 3: what was drawn and what was made of it, one press apart, with every built version under it. */
export function DesignBuiltSwitch(props: SwitchProps) {
    const { versions, touch } = props;
    const on = props.surface === 'built';
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const picker = useRef<HTMLInputElement>(null);
    const name = props.number ?? versions[0]?.number;
    const label = name === undefined ? say('plugins.design.built.built', 'Built') : designBuiltName(name);
    const title = say('plugins.design.built.whatWasBuilt', 'What was built');
    const closeSheet = () => { props.onListOpen(false); trigger.current?.focus({ preventScroll: true }); };
    const list = (close: () => void) => <div className="dce-builtlist">
        {versions.map((version) => (
            <button key={version.number} type="button" role={touch ? undefined : 'menuitemradio'} className="dce-mi2 dce-builtversion"
                {...(touch ? { 'aria-pressed': version.number === name } : { 'aria-checked': version.number === name })}
                onClick={() => { close(); props.onNumber(version.number); }}>
                <span className="dce-mit"><b>{designBuiltName(version.number)}</b>
                    <span>{designBuiltListed(version)}</span></span>
                {version.number === name ? <DesignIcon name="check" size={16} /> : null}
            </button>
        ))}
        {versions.length && (props.onAddPicture || props.onDelete) ? <hr /> : null}
        {props.onAddPicture ? <button type="button" role={touch ? undefined : 'menuitem'} className="dce-mi2" onClick={() => { close(); picker.current?.click(); }}>
            <DesignIcon name="image" size={16} />
            <span className="dce-mit"><b>{say('plugins.design.built.addAPicture', 'Add a picture…')}</b>
                <span>{say('plugins.design.built.addAPictureFrom', 'From a real phone, or anything the agent can’t reach')}</span></span>
        </button> : null}
        {props.onDelete && name !== undefined ? <button type="button" role={touch ? undefined : 'menuitem'} className="dce-mi2 danger" onClick={() => { close(); props.onDelete?.(); }}>
            <DesignIcon name="trash" size={16} />
            <span className="dce-mit"><b>{say('plugins.design.built.deleteNumber', 'Delete Built {number}…', { number: name })}</b>
                <span>{formatHappierDataBytes(versions.find(({ number }) => number === name)?.bytes ?? 0, { kind: 'storage', locale: designLocale() })}</span></span>
        </button> : null}
    </div>;
    return <div ref={root} className="dce-seg dce-builtswitch" role="group" aria-label={say('plugins.design.built.designOrBuilt', 'Design or built')}>
        {props.surfaces.map(([id, text]) => (
            <button key={id} type="button" className={props.surface === id ? 'on' : ''} aria-pressed={props.surface === id} onClick={() => props.onSurface(id)}>{text}</button>
        ))}
        {!on || !versions.length ? <button type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => props.onSurface('built')}>{label}</button>
            : touch ? <button ref={trigger} type="button" className="on" aria-pressed aria-haspopup="dialog" aria-expanded={props.listOpen} onClick={() => props.onListOpen(true)}>{label}<DesignIcon name="chevD" size={12} /></button>
                : <DesignMenu label={title} triggerLabel={label} triggerClassName="on" menuClassName="dce-builtmenu" onOpen={props.onMenuOpen} trigger={<>{label}<DesignIcon name="chevD" size={12} /></>}>{list}</DesignMenu>}
        {/* The bar's capsule would cut the sheet off. */}
        {props.listOpen && root.current ? createPortal(<>
            <div className="dce-builtshut" aria-hidden="true" onClick={closeSheet} />
            <DesignSheet label={title} title={title} detent="fit" onClose={closeSheet}>{list(closeSheet)}</DesignSheet>
        </>, root.current.closest('.dce') ?? document.body) : null}
        {props.onAddPicture ? <input ref={picker} type="file" accept="image/*" hidden onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file) props.onAddPicture?.(file);
        }} /> : null}
    </div>;
}
