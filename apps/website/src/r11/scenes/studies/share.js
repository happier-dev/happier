// "Show it to somebody": a post on X that is filled in and not sent, and the page's address to copy. Both take the address you are on.
/** `count`: how many studies the page has. */
const text = (count) => `${count} studies about working with AI agents, played again in pictures: what works, what doesn’t, and how many agents took part.`;
export const share = (count) => `<p class="sy-sh"><a data-x href="https://x.com/intent/post?text=${encodeURIComponent(text(count))}" target="_blank" rel="noopener">Post it on X</a><button type="button">Copy the link</button><span role="status"></span></p>`;
export function mount(host) {
  const el = host.querySelector('.sy-sh'); if (!el) return; const here = `${location.origin}/studies`, said = el.querySelector('span');
  el.querySelector('[data-x]').href += `&url=${encodeURIComponent(here)}`;
  el.querySelector('button').onclick = async () => { try { await navigator.clipboard.writeText(here); said.textContent = 'Copied'; } catch { said.textContent = here; } };
}
