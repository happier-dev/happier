/**
 * Brand lock: Unlocked · Style locked · Full lock, written as `data-design-lock` (`content` keeps text and images
 * editable while position and style hold; `full` holds text and style too). The lock owner (`applyDesignLayerEdits`)
 * refuses edits a lock covers, including a change to the lock itself, so a locked layer changes its lock only through
 * the host's confirmed unlock (`allowLocked`); without one the other choices stay disabled.
 */
import { Segmented } from './designEffectControls.js';
import { DesignIcon } from './designIcons.js';
import type { DesignBrandLock } from './designLayerCommands.js';
import { say } from '../designText.js';

type Choice = 'none' | 'style' | 'full';
const CHOICES: ReadonlyArray<readonly [Choice, string]> = [
  ['none', say('plugins.design.ui.unlocked', 'Unlocked')],
  ['style', say('plugins.design.ui.styleLocked', 'Style locked')],
  ['full', say('plugins.design.ui.fullLock', 'Full lock')],
];
const toLock = (choice: Choice): DesignBrandLock | null =>
  choice === 'none' ? null : choice === 'style' ? 'content' : 'full';

/** The lock a layer's own attribute sets, if any. */
export const designBrandLockOf = (
  attributes: Readonly<Record<string, string>>,
): DesignBrandLock | null =>
  attributes['data-design-lock'] === 'full' ||
  attributes['data-design-lock'] === 'content'
    ? attributes['data-design-lock']
    : null;

export function DesignBrandLockSection({
  lock,
  onLock,
  onUnlock,
}: {
  lock: DesignBrandLock | null;
  /** Lock an unlocked layer. */
  onLock?: (lock: DesignBrandLock) => void;
  /** Change or remove a lock, after the person confirms it. */
  onUnlock?: (lock: DesignBrandLock | null) => void;
}) {
  const current: Choice =
    lock === 'full' ? 'full' : lock === 'content' ? 'style' : 'none';
  const write = lock
    ? onUnlock
    : onLock &&
      ((next: DesignBrandLock | null) => {
        if (next) onLock(next);
      });
  return (
    <section className="dce-sec dce-lockable">
      <div className="dce-sh">
        <span>{say('plugins.design.ui.keepUnchanged', 'Keep unchanged')}</span>
      </div>
      <div className="dce-lockseg">
        <Segmented
          name={say('plugins.design.ui.keepUnchanged', 'Keep unchanged')}
          value={current}
          options={CHOICES}
          disabled={!write}
          onPick={(next) => write?.(toLock(next))}
        />
      </div>
    </section>
  );
}

/** Under the Inspector header while a lock holds: what it covers, and Unlock where the host can confirm it. */
export function DesignBrandLockPill({
  lock,
  onUnlock,
}: {
  lock: DesignBrandLock | null;
  onUnlock?: () => void;
}) {
  if (!lock) return null;
  return (
    <div className="dce-under">
      <span className="dce-lockpill">
        <DesignIcon name="lock" size={11} />
        {lock === 'full'
          ? say('plugins.design.ui.fullLockTextAndStyle', 'Full lock · text and style')
          : say('plugins.design.ui.positionStyleLocked', 'Position & style locked')}
        {onUnlock ? (
          <button type="button" className="ln" onClick={onUnlock}>
            {say('plugins.design.ui.unlock', 'Unlock')}
          </button>
        ) : null}
      </span>
    </div>
  );
}
