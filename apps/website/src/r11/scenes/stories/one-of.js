// A question with several answers in a story (`.pick`, its buttons carry data-set like every choice): exactly one of them is pressed.
export function oneOf(stage) {
  for (const group of stage.querySelectorAll('.pick')) {
    const all = [...group.querySelectorAll('button')];
    group.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { const [name, value] = b.dataset.set.split('='); stage.dataset[name] = value; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
  }
}
