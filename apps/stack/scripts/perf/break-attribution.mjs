// Lanes name the commits they land in their board posts.
export function parseBoardPosts(text) {
  const posts = [];
  for (const chunk of String(text).split(/^(?=### )/m)) {
    const heading = /^### (\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}) UTC — (.+?) → (.+?) — [A-Z]+ — /.exec(chunk);
    if (!heading) continue;
    const at = Date.parse(`${heading[1]}T${heading[2]}:00Z`);
    if (Number.isFinite(at)) posts.push({ at, from: heading[3].trim(), text: chunk });
  }
  return posts.sort((a, b) => b.at - a.at);
}

export function namesCommit(text, sha) {
  for (const [token] of text.matchAll(/\b[0-9a-f]{7,40}\b/g)) if (sha.startsWith(token)) return true;
  return false;
}
