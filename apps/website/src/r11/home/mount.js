// Each of Home's scenes starts when it comes near the screen, and its code is fetched then, one scene at a time.
const SCENES = import.meta.glob('./scenes/*.js', { import: 'mount' });

export function mountScenes(root = document) {
  const near = new IntersectionObserver((entries) => {
    for (const { isIntersecting, target } of entries) {
      if (!isIntersecting) continue;
      near.unobserve(target);
      // A scene that can't start stays the readable HTML it already is.
      SCENES[`./scenes/${target.dataset.scene}.js`]().then((mount) => mount(target)).catch((error) => console.error(`home scene "${target.dataset.scene}" did not start`, error));
    }
  }, { rootMargin: '100% 0px' });
  root.querySelectorAll('[data-scene]').forEach((el) => near.observe(el));
}
