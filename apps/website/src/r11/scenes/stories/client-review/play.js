// Of two answers to one question only one can be pressed.
export function play(stage) {
  for (const group of stage.querySelectorAll('.pick')) {
    const all = [...group.querySelectorAll('button')];
    group.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { const [name, value] = b.dataset.set.split('='); stage.dataset[name] = value; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
  }
}
