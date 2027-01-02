// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { renderSessionRequestCardPage } from "./sessionRequestCardPage";

const OCCURRENCE = { requestId: "request-1", turnId: "turn-1", requestCreatedAt: 1_798_800_000_000 };
const URL = "https://app.happier.dev/session/session-1/message/server%3Am1?serverId=home-1";
const BASE = {
    session: { id: "session-1", title: "Prepare the launch" },
    computer: { name: "Dev box", online: true },
    canAnswer: false, url: URL,
};
const CHOICES = [
    { title: "Canary", reason: "Limits the first wave", value: "canary" },
    { title: "Everyone <b>now</b>", reason: null, value: "all" },
];
const QUESTION = {
    ...BASE, kind: "question", canAnswer: true, refresh: OCCURRENCE, request: OCCURRENCE,
    questions: [{ key: "rollout", text: "Which rollout?", choices: CHOICES }],
};
const READ_ONLY = {
    ...BASE, kind: "question", refresh: OCCURRENCE,
    questions: [{ text: "Which rollout?", choices: CHOICES.map(({ title, reason }) => ({ title, reason })) }],
};
const CLOSED = { ...BASE, kind: null, state: "closed" };
const OFFLINE = { session: null, computer: { name: null, online: false }, kind: null, state: "unreadable", canAnswer: false, url: "https://app.happier.dev/" };

type Message = Readonly<{ id?: number; method?: string; params?: Record<string, unknown> }>;
type ToolCall = Readonly<{ name: string; arguments: Record<string, unknown> }>;

const shows = (card: unknown) => ({ content: [], structuredContent: card });
const accepted = { content: [{ type: "text", text: JSON.stringify({ ok: true }) }] };
const refused = (errorCode: string) => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ errorCode, error: errorCode }) }] });

/** A minimal MCP Apps host: the real page in a frame, with the Home's answers decided by the test. */
async function openCard(first: unknown, options: Readonly<{
    tool?: (call: ToolCall) => unknown; link?: () => unknown; context?: Record<string, unknown>;
}> = {}) {
    const page = await renderSessionRequestCardPage();
    const frame = document.body.appendChild(document.createElement("iframe"));
    const view = frame.contentWindow as Window & typeof globalThis;
    Object.assign(view, {
        matchMedia: () => ({ matches: true, addEventListener() {} }),
        ResizeObserver: class { observe() {} },
    });
    const calls: Message[] = [];
    const answer = (message: object) => view.dispatchEvent(new view.MessageEvent("message", {
        data: { jsonrpc: "2.0", ...message }, source: view.parent,
    }));
    const onMessage = async ({ data: message }: MessageEvent<Message>) => {
        if (!message.method || message.id === undefined) {
            if (message.method === "ui/notifications/initialized") {
                answer({ method: "ui/notifications/tool-input", params: { arguments: { sessionId: "session-1" } } });
                if (first) answer({ method: "ui/notifications/tool-result", params: shows(first) });
            }
            return;
        }
        calls.push(message);
        try {
            const result = message.method === "ui/initialize"
                ? { hostCapabilities: { serverTools: {}, openLinks: {} }, hostContext: { theme: "light", ...options.context } }
                : message.method === "tools/call" ? await (options.tool ?? (() => shows(first)))(message.params as ToolCall)
                    : message.method === "ui/open-link" ? await options.link?.() ?? {} : {};
            answer({ id: message.id, result });
        } catch (error) {
            answer({ id: message.id, error: { code: -32000, message: String(error) } });
        }
    };
    window.addEventListener("message", onMessage);
    cleanups.push(() => { window.removeEventListener("message", onMessage); frame.remove(); });
    view.document.open();
    view.document.write(page);
    view.document.close();
    const find = (selector: string) => [...view.document.querySelectorAll<HTMLElement>(selector)];
    return {
        calls, answer, find,
        text: () => view.document.querySelector("main")?.textContent ?? "",
        toolCalls: (name: string) => calls.filter(call => call.method === "tools/call" && call.params?.name === name).map(call => call.params?.arguments),
        button: (label: string) => find("button").find(button => button.textContent === label),
        return: () => view.document.dispatchEvent(new view.Event("visibilitychange")),
        press: (target: HTMLElement, key: string) => target.dispatchEvent(new view.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
        focused: () => view.document.activeElement,
    };
}

const cleanups: (() => void)[] = [];
afterEach(() => { for (const cleanup of cleanups.splice(0)) cleanup(); });

/** Open an answerable question, choose the second answer and send it. The Home then answers as given. */
async function sendSecondChoice(send: () => unknown, then: () => unknown) {
    let sent = false;
    const card = await openCard(QUESTION, {
        tool: call => {
            if (call.name !== "action_execute") return sent ? then() : shows(QUESTION);
            sent = true;
            return send();
        },
    });
    await vi.waitFor(() => expect(card.find('[role="radio"]')).toHaveLength(2));
    card.find('[role="radio"]')[1]!.click();
    card.button("Send answer")!.click();
    return card;
}

describe("Session request card page", () => {
    it("sends the chosen answer for the exact occurrence", async () => {
        const card = await openCard(QUESTION, { tool: call => call.name === "action_execute" ? accepted : shows(QUESTION) });
        await vi.waitFor(() => expect(card.find('[role="radio"]')).toHaveLength(2));
        expect(card.find("b b, script b")).toEqual([]);
        expect(card.text()).toContain("Everyone <b>now</b>");
        const [first, second] = card.find('[role="radio"]');
        card.button("Send answer")!.click();
        expect(card.toolCalls("action_execute")).toEqual([]);

        first!.focus();
        card.press(first!, "ArrowDown");
        expect(card.focused()).toBe(second);
        expect(second!.getAttribute("aria-checked")).toBe("true");
        card.button("Send answer")!.click();

        await vi.waitFor(() => expect(card.text()).toContain("Your agent is working again"));
        expect(card.toolCalls("action_execute")).toEqual([{
            actionId: "session.user_action.answer",
            input: { sessionId: "session-1", ...OCCURRENCE, answers: [{ question: "rollout", values: ["all"] }] },
        }]);
        expect(card.find('[role="radio"]')).toEqual([]);
        expect(card.text()).not.toContain("Canary");
    });

    it("reads the same occurrence again when it opens, and shows that it closed", async () => {
        const card = await openCard(QUESTION, { tool: () => shows(CLOSED) });
        await vi.waitFor(() => expect(card.text()).toContain("This question is closed"));
        expect(card.toolCalls("session_request_show")).toEqual([{ sessionId: "session-1", pendingRequest: OCCURRENCE }]);
        expect(card.text()).toContain("Which rollout?");
        expect(card.find('[role="radio"]')).toEqual([]);
        expect(card.button("Send answer")).toBeUndefined();
    });

    it("shows a question it may not answer, and opens it in Happier", async () => {
        const card = await openCard(READ_ONLY);
        await vi.waitFor(() => expect(card.button("Answer in Happier")).toBeDefined());
        expect(card.text()).toContain("Limits the first wave");
        expect(card.find('[role="radio"]')).toEqual([]);
        card.button("Answer in Happier")!.click();
        await vi.waitFor(() => expect(card.calls.find(call => call.method === "ui/open-link")?.params).toEqual({ url: URL }));
    });

    const PLAN = "# Launch page\n\n1. Write the <b>headline</b>.\n2. Add the photos.";
    const PLAN_CARD = { ...BASE, kind: "permission", refresh: OCCURRENCE, permission: { title: "ExitPlanMode", detail: PLAN, plan: true } };

    it("shows a waiting plan as a plan, readable to its end", async () => {
        const card = await openCard(PLAN_CARD);
        await vi.waitFor(() => expect(card.text()).toContain("Your agent’s plan is waiting for you"));
        expect(card.find("h2").map(title => title.textContent)).toEqual(["Plan proposal"]);
        expect(card.text()).not.toContain("ExitPlanMode");
        const box = card.find('[tabindex="0"]');
        expect(box.map(element => element.textContent)).toEqual([PLAN]);
        expect(card.find("code, h2 ~ * b")).toEqual([]);
        expect(card.find("button").map(button => button.textContent)).toEqual(["Open in Happier"]);
    });

    it("keeps the plan in its own words when it closes", async () => {
        const card = await openCard(PLAN_CARD, { tool: () => shows(CLOSED) });
        await vi.waitFor(() => expect(card.text()).toContain("This request is closed"));
        expect(card.find("h2").map(title => title.textContent)).toEqual(["Plan proposal"]);
        expect(card.text()).toContain("Add the photos.");
    });

    it("names a plan among several requests in the reader's language", async () => {
        const card = await openCard({ ...BASE, kind: "several", items: [
            { kind: "permission", title: "ExitPlanMode", plan: true }, { kind: "permission", title: "Write" },
        ] }, { context: { locale: "de-DE" } });
        await vi.waitFor(() => expect(card.find("li").map(item => item.textContent)).toEqual(["Planvorschlag", "Write"]));
    });

    it.each([
        ["a permission", { ...BASE, kind: "permission", refresh: OCCURRENCE, permission: { title: "Put the page online", detail: "npm run deploy" } }, "npm run deploy"],
        ["several requests", { ...BASE, kind: "several", items: [{ kind: "question", title: "Which color?" }, { kind: "permission", title: "Write a file" }] }, "Write a file"],
        ["several questions", { ...READ_ONLY, questions: [...READ_ONLY.questions, { text: "And when?", choices: [] }] }, "And when?"],
        ["nothing waiting", { ...BASE, kind: null, state: "nothing_waiting" }, "Nothing is waiting for you"],
        ["an unreadable request", OFFLINE, "The computer is offline"],
    ])("offers only Happier for %s", async (_name, shown, text) => {
        const card = await openCard(shown);
        await vi.waitFor(() => expect(card.text()).toContain(text));
        expect(card.find("button")).toHaveLength(1);
        card.find("button")[0]!.click();
        await vi.waitFor(() => expect(card.calls.find(call => call.method === "ui/open-link")?.params).toEqual({ url: shown.url }));
        expect(card.toolCalls("action_execute")).toEqual([]);
    });

    it.each([
        ["the question closed meanwhile", "permission_request_not_found", CLOSED, "This question is closed", undefined],
        ["the computer went offline", "machine_offline", OFFLINE, "Dev box is offline", "Send again"],
        ["this connection may not answer", "credential_scope_denied", READ_ONLY, "This connection may not answer this", "Answer in Happier"],
        ["the Session is encrypted", "e2ee_machine_required", QUESTION, "This Session is encrypted", "Send again"],
        ["the answer needs an approval", "approval_required", QUESTION, "Your answer needs your approval", "Open in Happier"],
        ["something else went wrong", "internal_error", QUESTION, "Something went wrong on the way", "Send again"],
    ])("says in plain words when %s", async (_name, code, then, text, next) => {
        const card = await sendSecondChoice(() => refused(code), () => shows(then));
        await vi.waitFor(() => expect(card.text()).toContain(text));
        expect(card.text()).not.toContain(code);
        expect(card.text()).not.toContain("Your agent is working again");
        if (next) expect(card.button(next)).toBeDefined();
        expect(card.toolCalls("session_request_show").at(-1)).toEqual({ sessionId: "session-1", pendingRequest: OCCURRENCE });
    });

    it("keeps the choice and sends again", async () => {
        let times = 0;
        const card = await sendSecondChoice(() => ++times === 1 ? refused("machine_offline") : accepted, () => shows(OFFLINE));
        await vi.waitFor(() => expect(card.button("Send again")).toBeDefined());
        card.button("Send again")!.click();
        await vi.waitFor(() => expect(card.text()).toContain("Your agent is working again"));
        expect(card.toolCalls("action_execute")).toHaveLength(2);
        expect(card.text()).toContain("Everyone <b>now</b>");
    });

    it("doesn't know whether an answer arrived when its reply is lost", async () => {
        let reachable = false;
        const card = await sendSecondChoice(() => { throw new Error("lost"); }, () => {
            if (!reachable) throw new Error("lost");
            return shows(CLOSED);
        });
        await vi.waitFor(() => expect(card.text()).toContain("it isn’t known whether it arrived"));
        reachable = true;
        card.return();
        await vi.waitFor(() => expect(card.text()).toContain("Your answer may have arrived, or another one came first"));
        expect(card.text()).not.toContain("Your agent is working again");
    });

    it.each([
        ["Happier lost the reply", () => refused("RPC_OUTCOME_UNKNOWN")],
        ["the app gave up on the reply", () => { throw new Error("timed out"); }],
        ["the app names no reason", () => ({ isError: true, content: [{ type: "text", text: "Request timed out" }] })],
    ])("never says that an answer failed when %s", async (_name, send) => {
        const waiting = await sendSecondChoice(send, () => shows(QUESTION));
        await vi.waitFor(() => expect(waiting.text()).toContain("It isn’t known whether it arrived. The question still waits"));
        expect(waiting.button("Send again")).toBeDefined();

        const closed = await sendSecondChoice(send, () => shows(CLOSED));
        await vi.waitFor(() => expect(closed.text()).toContain("Your answer may have arrived, or another one came first"));
    });

    it("remembers an answer that may have arrived when the next one comes too late", async () => {
        let times = 0;
        const card = await sendSecondChoice(
            () => refused(++times === 1 ? "RPC_OUTCOME_UNKNOWN" : "permission_request_not_found"),
            () => shows(times === 1 ? QUESTION : CLOSED),
        );
        await vi.waitFor(() => expect(card.button("Send again")).toBeDefined());
        // Coming back to the card reads the question again and forgets nothing.
        card.return();
        await vi.waitFor(() => expect(card.button("Send answer")).toBeDefined());
        card.button("Send answer")!.click();
        await vi.waitFor(() => expect(card.text()).toContain("Your answer may have arrived, or another one came first"));
        expect(card.text()).not.toContain("It was answered somewhere else");
    });

    it("says when the app didn't open the link", async () => {
        const card = await openCard(READ_ONLY, { link: () => { throw new Error("no"); } });
        await vi.waitFor(() => expect(card.button("Answer in Happier")).toBeDefined());
        card.button("Answer in Happier")!.click();
        await vi.waitFor(() => expect(card.text()).toContain("This app didn’t open the link"));
    });

    it("speaks the host's language and leaves out a name it doesn't know", async () => {
        const card = await openCard({ ...READ_ONLY, session: { id: "session-1", title: null }, computer: { name: null, online: null } }, { context: { locale: "de-AT" } });
        await vi.waitFor(() => expect(card.button("In Happier antworten")).toBeDefined());
        expect(card.text()).not.toMatch(/null|undefined/);
    });
});
