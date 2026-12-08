import { useEffect, useMemo, useRef, useState } from 'react';

import { CopyButton } from './controls';
import {
  buildAuditPrompt,
  CHECKLIST,
  CHECKLIST_ITEMS,
  CHECKLIST_STORAGE_KEY,
  parseProgress,
  type Progress,
} from './checklist';

function readProgress(): Progress {
  try {
    return parseProgress(window.localStorage.getItem(CHECKLIST_STORAGE_KEY));
  } catch {
    // Private windows and blocked storage throw; the list still works for this visit.
    return {};
  }
}

function writeProgress(progress: Progress) {
  try {
    window.localStorage.setItem(
      CHECKLIST_STORAGE_KEY,
      JSON.stringify(progress),
    );
  } catch {
    // Not saved; nothing else to do.
  }
}

export function ChecklistIsland() {
  // Empty on the server and the first client render so hydration matches; stored progress loads right after.
  const [progress, setProgress] = useState<Progress>({});
  const loaded = useRef(false);
  useEffect(() => {
    // Merge, not replace: a box ticked between hydration and this effect must survive the load, and is saved here.
    loaded.current = true;
    setProgress((current) => {
      const merged = { ...readProgress(), ...current };
      writeProgress(merged); // idempotent, so a repeated updater call is harmless
      return merged;
    });
  }, []);

  const done = CHECKLIST_ITEMS.filter((item) => progress[item.id]).length;
  const total = CHECKLIST_ITEMS.length;
  const prompt = useMemo(() => buildAuditPrompt(progress), [progress]);

  // Saved in the click itself, not in an effect: a reload or tab close in the same frame must not lose it.
  const update = (next: Progress) => {
    setProgress(next);
    if (loaded.current) writeProgress(next);
  };
  const toggle = (id: string, checked: boolean) => {
    const next = { ...progress };
    if (checked) next[id] = true;
    else delete next[id];
    update(next);
  };

  return (
    <div className="tl-check">
      <div className="tl-check__bar">
        <div className="tl-check__progress">
          <span className="tl-check__count">
            <span className="tnum">{done}</span> of{' '}
            <span className="tnum">{total}</span> done
          </span>
          <span
            className="tl-meter__bar tl-meter__bar--wide"
            role="progressbar"
            aria-label="Checklist progress"
            aria-valuemin={0}
            aria-valuemax={total}
            aria-valuenow={done}
          >
            <span style={{ width: `${(done / total) * 100}%` }} />
          </span>
        </div>
        <div className="tl-check__acts">
          <CopyButton
            text={prompt}
            variant="solid"
            label="Copy prompt to audit & fix this in my repo with Happier"
          />
          {done > 0 ? (
            <button
              type="button"
              className="tl-link"
              onClick={() => update({})}
            >
              Reset
            </button>
          ) : null}
        </div>
      </div>
      <p className="tl-check__hint">
        {done === total
          ? 'All done. The prompt now asks an agent to verify each item instead.'
          : `The prompt lists the ${total - done} unchecked items. Progress is saved in this browser.`}
      </p>

      <div className="tl-check__groups">
        {CHECKLIST.map((group) => {
          const groupDone = group.items.filter(
            (item) => progress[item.id],
          ).length;
          return (
            <fieldset key={group.id} className="tl-check__group">
              <legend>
                <span>{group.title}</span>
                <span className="tl-check__n tnum">
                  {groupDone}/{group.items.length}
                </span>
              </legend>
              <ul>
                {group.items.map((item) => (
                  <li key={item.id}>
                    <label
                      className="tl-item"
                      data-done={progress[item.id] ? '' : undefined}
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(progress[item.id])}
                        onChange={(event) =>
                          toggle(item.id, event.currentTarget.checked)
                        }
                      />
                      <span className="tl-item__box" aria-hidden="true" />
                      <span className="tl-item__words">
                        <span className="tl-item__title">{item.title}</span>
                        <span className="tl-item__why">{item.why}</span>
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
          );
        })}
      </div>

      <details className="tl-prompt">
        <summary>Read the prompt</summary>
        <pre className="tl-out__code" tabIndex={0}>
          <code>{prompt}</code>
        </pre>
      </details>
    </div>
  );
}
