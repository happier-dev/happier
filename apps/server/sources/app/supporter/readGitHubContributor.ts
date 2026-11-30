import { z } from "zod";

/** A provider error remains distinguishable from a successful search with zero merged pull requests. */
export async function readGitHubContributor(login: string, fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
    const url = new URL("https://api.github.com/search/issues");
    url.search = new URLSearchParams({ q: `repo:happier-dev/happier is:pr is:merged author:${login}`, per_page: "1" }).toString();
    try {
        const response = await fetchImpl(url, {
            headers: { accept: "application/vnd.github+json", "user-agent": "Happier" },
            redirect: "error",
        });
        if (!response.ok) return null;
        return z.object({ total_count: z.number().int().nonnegative() }).parse(await response.json()).total_count > 0;
    } catch {
        return null;
    }
}
