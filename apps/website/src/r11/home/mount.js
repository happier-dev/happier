// Each of Home's scenes starts when it comes near the screen, and its code is fetched then, one scene at a time.
const SCENES = import.meta.glob('./scenes/*.js');

/** Puts the drawings back that the page left out (html.js, `light`): the scene's own markup has the same pictures in the same order. */
export function draw(section, html) {
  const whole = document.createElement('template'); whole.innerHTML = html({ id: section.id, more: '' });
  const drawings = (root) => [...root.querySelectorAll('svg')].filter((svg) => !svg.parentElement?.closest('svg')), drawn = drawings(whole.content);
  drawings(section).forEach((svg, i) => { if (!svg.childNodes.length && drawn[i]) svg.replaceChildren(...drawn[i].childNodes); });
}

export function mountScenes(root = document) {
  const near = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      near.unobserve(target);
      // A scene that can't start stays the readable HTML it already is.
      SCENES[`./scenes/${target.dataset.scene}.js`]().then(({ html, mount }) => { draw(target, html); mount(target); }).catch((error) => console.error(`home scene "${target.dataset.scene}" did not start`, error));
    }
  }, { rootMargin: '100% 0px' });
  root.querySelectorAll('[data-scene]').forEach((el) => near.observe(el));
}
