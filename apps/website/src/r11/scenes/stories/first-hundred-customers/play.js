// Of two pictures only one can be on the posters.
export function play(stage) {
  const all = [...stage.querySelectorAll('.pick button')];
  stage.querySelector('.pick').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) setTimeout(() => { stage.dataset.pic = b.dataset.set.split('=')[1]; all.forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }); });
}
