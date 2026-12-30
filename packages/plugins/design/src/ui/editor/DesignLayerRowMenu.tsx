import type { DesignFrameV1 } from '../../artifacts/designWorkV1.js';
import { say } from '../designText.js';
import { DesignMenu } from './DesignMenu.js';
import { DesignIcon, type DesignIconName } from './designIcons.js';
import { designSelectionLock } from './designInspectorLayout.js';
import { designGroupingTarget } from './designLayerCommands.js';

export type DesignLayerRowActions = {
  open: () => void;
  frame: DesignFrameV1;
  selection: readonly string[];
  command: (command: { kind: 'group' | 'ungroup' | 'lock' }) => void;
  duplicate: () => void;
  remove: () => void;
  up?: () => void;
  down?: () => void;
  masking?: boolean;
  useAsMask?: () => void;
  releaseMask?: () => void;
  saveToLibrary?: () => void;
  askAgent?: () => void;
};

/** Resolve the current selection only after opening the menu has selected its row. */
function choices(actions: DesignLayerRowActions): ReadonlyArray<readonly [string, DesignIconName, (() => void) | undefined, string | null]> {
  const { frame, selection, command } = actions;
  const lock = designSelectionLock(frame, selection);
  const target = designGroupingTarget(frame.layerTree, selection);
  return [
    ...(actions.askAgent ? [[say('plugins.design.ui.askTheAgentAboutThis', 'Ask the agent about this'), 'sparkle', actions.askAgent, null] as const] : []),
    [say('plugins.design.ui.useAsMask', 'Use as mask'), 'mask', actions.useAsMask, '⌃⌘M'],
    [say('plugins.design.ui.releaseMask', 'Release mask'), 'unmask', actions.releaseMask, null],
    ...(actions.saveToLibrary ? [[say('plugins.design.ui.saveToLibrary', 'Save to library…'), 'books', actions.saveToLibrary, null] as const] : []),
    [say('plugins.design.ui.duplicate', 'Duplicate'), 'copy', actions.duplicate, '⌘D'],
    [say('plugins.design.ui.group', 'Group'), 'group', target ? () => command({ kind: 'group' }) : undefined, '⌘G'],
    [say('plugins.design.ui.ungroup', 'Ungroup'), 'ungroup', target?.group ? () => command({ kind: 'ungroup' }) : undefined, '⇧⌘G'],
    [lock?.unlock ? say('plugins.design.ui.unlock', 'Unlock') : say('plugins.design.ui.lock', 'Lock'),
      lock?.unlock ? 'unlock' : 'lock', lock ? () => command({ kind: 'lock' }) : undefined, '⇧⌘L'],
    [say('plugins.design.ui.moveUp', 'Move up'), 'arrowUp', actions.up, null],
    [say('plugins.design.ui.moveDown', 'Move down'), 'arrowDown', actions.down, null],
    [say('plugins.design.ui.delete', 'Delete'), 'trash', actions.remove, '⌫'],
  ];
}

export function DesignLayerRowMenu({ name, actions }: { name: string; actions: DesignLayerRowActions }) {
  return (
    // The row selects on a press. A press in its menu belongs to the menu.
    <span className="act" onClick={(event) => event.stopPropagation()} onDoubleClick={(event) => event.stopPropagation()}>
      <DesignMenu label={say('plugins.design.ui.actions', '{name} actions', { name })} triggerLabel={say('plugins.design.ui.actionsFor', 'Actions for {name}', { name })} trigger={<DesignIcon name="more" size={14} />}
        triggerClassName="dce-ib" menuClassName="dce-rowmenu" align="end" onOpen={actions.open}>
        {(close) => choices(actions).map(([label, icon, run, key]) => (
          <button key={icon} type="button" role={icon === 'mask' ? 'menuitemcheckbox' : 'menuitem'}
            aria-checked={icon === 'mask' ? Boolean(actions.masking) : undefined}
            className={`dce-mi2${icon === 'trash' ? ' danger' : ''}`} disabled={!run}
            onClick={() => { close(); run?.(); }}>
            <DesignIcon name={icon} />
            <span className="t">{label}</span>
            {key ? <span className="c">{key}</span> : null}
          </button>
        ))}
      </DesignMenu>
    </span>
  );
}
