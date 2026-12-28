// One morning at Rye & Co.: the small database every scene on this page reads. What a scene says about it is worked out from these
// rows, so a question, its SQL and its answer always agree.
export const PRODUCTS = [[1, 'Rye loaf', 'rye loaves', 5.4], [2, 'Country loaf', 'country loaves', 5.8], [3, 'Baguette', 'baguettes', 2.6], [4, 'Butter roll', 'butter rolls', 1.2], [5, 'Cinnamon bun', 'cinnamon buns', 3.2], [6, 'Walnut bread', 'walnut breads', 6.9], [7, 'Focaccia', 'focaccias', 4.5]]
  .map(([id, name, many, price]) => ({ id, name, many, price }));
export const CUSTOMERS = ['Priya', 'Jonas', 'Maya', 'Tea Room', 'Book Club', 'Café Linden', 'Corner Deli', 'Hotel Bellevue'].map((name, i) => ({ id: i + 1, name }));
/** id, customer, pickup, paid, what they take ([product, how many]), a note. */
export const ORDERS = [
  [4801, 6, '06:30', true, [[1, 12], [3, 20], [4, 40]], 'Side door'], [4802, 8, '06:45', false, [[4, 60], [2, 10], [5, 24]], 'Invoice at month end'],
  [4803, 7, '07:00', true, [[7, 12], [2, 8]], ''], [4804, 1, '07:30', true, [[1, 1], [4, 4]], ''], [4805, 2, '07:45', false, [[3, 2]], 'Pays at the counter'],
  [4806, 4, '08:00', true, [[5, 18], [6, 4]], 'Two boxes'], [4807, 3, '08:15', true, [[2, 1], [5, 2]], ''], [4808, 5, '09:00', false, [[7, 3], [6, 1]], 'Cut the focaccia'],
  [4809, 2, '09:30', true, [[1, 1], [4, 6]], ''], [4810, 6, '10:00', true, [[7, 6]], 'Side door'], [4811, 1, '10:15', true, [[1, 2], [6, 1]], 'Sliced, please'],
  [4812, 7, '11:00', false, [[3, 15]], ''], [4813, 3, '11:30', true, [[1, 1]], ''], [4814, 8, '12:00', false, [[2, 6], [7, 8]], 'Invoice at month end'],
].map(([id, customer, pickup, paid, items, note]) => ({ id, customer, pickup, paid, items, note, total: items.reduce((sum, [p, n]) => sum + PRODUCTS[p - 1].price * n, 0), rye: items.find(([p]) => p === 1)?.[1] || 0 }));

export const nameOf = (order) => CUSTOMERS[order.customer - 1].name;
export const money = (n) => `€${n.toFixed(2)}`;
export const some = (product, n) => `${n} ${n === 1 ? product.name.toLowerCase() : product.many}`;
/** "a, b and c" */
export const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`);
export const breads = (order) => list(order.items.map(([p, n]) => some(PRODUCTS[p - 1], n)));

const WORDS = /('[^']*'|\$\{[^}]*\}|--[^\n]*)|\b(SELECT|FROM|WHERE|ORDER BY|GROUP BY|LIMIT|DESC|ASC|AND|OR|NOT|UPDATE|SET|DELETE|INSERT|INTO|VALUES|sum|count|CREATE|INDEX|CONCURRENTLY|ON|AS|JOIN)\b|\b(\d[\d.]*)\b/g;
/** SQL with its words in the colours of the app's own editor. */
export const sql = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(WORDS, (all, text1, word, number) => (text1 ? `<i class="${text1.startsWith('--') ? 'q-c' : 'q-s'}">${text1}</i>` : word ? `<i class="q-k">${word}</i>` : `<i class="q-n">${number}</i>`));
