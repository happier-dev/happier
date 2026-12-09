type Link = Readonly<{ source_url: string; target_url: string }>;

/** Work from retained internal navigation only. An unreachable URL has no observed depth. */
export function analyzeLinkGraph(urls: readonly string[], root: string, links: readonly Link[]) {
    const outbound = new Map(urls.map(url => [url, new Set<string>()]));
    const attachments = new Map(urls.map(url => [url, 0]));
    for (const { source_url: source, target_url: target } of links) {
        const targets = outbound.get(source);
        if (!targets || !attachments.has(target) || source === target || targets.has(target)) continue;
        targets.add(target);
        attachments.set(target, attachments.get(target)! + 1);
    }
    const depth = new Map<string, number>();
    if (outbound.has(root)) {
        depth.set(root, 0);
        const queue = [root];
        for (const url of queue) for (const target of outbound.get(url)!) {
            if (depth.has(target)) continue;
            depth.set(target, depth.get(url)! + 1);
            queue.push(target);
        }
    }

    // Standard random-surfer damping. The contraction converges to the precision of the reported ranks.
    const damping = 0.85;
    let rank = new Map(urls.map(url => [url, 1 / urls.length]));
    while (urls.length) {
        const dangling = urls.reduce((sum, url) => sum + (outbound.get(url)!.size ? 0 : rank.get(url)!), 0);
        const baseline = (1 - damping + damping * dangling) / urls.length;
        const next = new Map(urls.map(url => [url, baseline]));
        for (const [source, targets] of outbound) {
            if (!targets.size) continue;
            const contribution = damping * rank.get(source)! / targets.size;
            for (const target of targets) next.set(target, next.get(target)! + contribution);
        }
        const difference = urls.reduce((sum, url) => sum + Math.abs(next.get(url)! - rank.get(url)!), 0);
        rank = next;
        if (difference <= Math.sqrt(Number.EPSILON)) break;
    }
    return urls.map(url => ({ url, depth: depth.get(url) ?? null, inlinks: attachments.get(url)!, pageRank: rank.get(url)! }));
}
