/**
 * The card's own script, run by the browser inside the host's sandboxed frame.
 * It speaks the MCP Apps protocol, keeps no data of its own, and writes every Session text with textContent.
 * Plain JavaScript without template literals, so this file stays readable as it is sent.
 */
export const SESSION_REQUEST_CARD_SCRIPT = String.raw`
(async () => {
  "use strict";
  const root = document.documentElement;
  const slot = document.getElementById("card");
  const wordsByLanguage = JSON.parse(document.getElementById("words").textContent);
  const unknownOutcomes = JSON.parse(document.getElementById("unknown-outcomes").textContent);
  let words = wordsByLanguage.en;
  let host = {};
  let sessionId = null;
  // What the card shows: the latest read, the choice made here, and what became of sending it.
  let request = null;
  let picked = null;
  let sending = null;
  // An earlier answer to this request may have arrived, although nobody confirmed it.
  let mayHaveArrived = false;
  let reads = 0;

  // --- The host around the card ---

  const pending = new Map();
  let lastId = 0;
  const post = (message) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");
  const call = (method, params) => new Promise((resolve, reject) => {
    pending.set(++lastId, { resolve, reject });
    post({ id: lastId, method, params });
  });
  const callTool = (name, args) => call("tools/call", { name, arguments: args });

  const reducedMotion = () => matchMedia("(prefers-reduced-motion: reduce)").matches;
  const darkScreen = matchMedia("(prefers-color-scheme: dark)");

  function chooseWords(locale) {
    const language = String(locale || "en").replace(/_/g, "-").toLowerCase();
    const key = /^zh\b/.test(language)
      ? (/hant|-(tw|hk|mo)\b/.test(language) ? "zh-Hant" : "zh-Hans")
      : language.split("-")[0];
    const chosen = Object.hasOwn(wordsByLanguage, key) ? key : "en";
    words = wordsByLanguage[chosen];
    root.lang = chosen;
  }

  function applyHost(context) {
    host = { ...host, ...context };
    const theme = host.theme || (darkScreen.matches ? "dark" : "light");
    root.dataset.theme = theme === "dark" ? "dark" : "light";
    root.style.colorScheme = root.dataset.theme;
    for (const [name, value] of Object.entries(host.styles?.variables || {})) {
      if (/^--[\w-]+$/.test(name) && value) root.style.setProperty(name, value);
    }
    const edges = host.safeAreaInsets || {};
    document.body.style.padding = ["top", "right", "bottom", "left"].map((side) => (Number(edges[side]) || 0) + "px").join(" ");
    const width = Number(host.containerDimensions?.maxWidth);
    root.style.maxWidth = width ? width + "px" : "";
    chooseWords(host.locale);
    // A host reports every change of size. Only another theme or language needs new content.
    const look = root.dataset.theme + root.lang;
    if (look !== drawnLook) draw(false);
    drawnLook = look;
  }

  let drawnLook = null;
  let reportedHeight = 0;
  function reportHeight() {
    const height = Math.ceil(document.body.getBoundingClientRect().height);
    if (height !== reportedHeight) post({ method: "ui/notifications/size-changed", params: { height: reportedHeight = height } });
  }

  // --- What the request needs ---

  const asksOne = () => request.kind === "question" && request.questions.length === 1;
  const canAnswer = () => asksOne() && request.canAnswer === true && Boolean(request.session && request.request)
    && typeof request.questions[0].key === "string"
    && request.questions[0].choices.length > 0
    && request.questions[0].choices.every((choice) => typeof choice.value === "string");
  const isOver = (read) => read.kind === null && (read.state === "closed" || read.state === "nothing_waiting");

  /** Which card to show. "sending" holds what happened to an answer sent from here. */
  function phase() {
    if (!request) return "loading";
    if (sending) return sending.phase;
    if (request.over) return "closed";
    if (request.kind === "several") return "several";
    if (request.kind === "permission") return "permission";
    if (request.kind !== "question") return request.state === "nothing_waiting" ? "nothing" : request.state === "closed" ? "closed" : "unreadable";
    if (request.questions.length > 1) return "several";
    if (canAnswer()) return "ask";
    return request.computer.online === false ? "asleep" : "read";
  }

  /** A newer read replaces the card. When it has no content, the request already shown stays readable. */
  function take(read) {
    const shown = request;
    if (read.kind || !shown?.kind) {
      if (JSON.stringify(shown?.refresh) !== JSON.stringify(read.refresh)) mayHaveArrived = false;
      request = read;
      if (JSON.stringify(shown?.questions) !== JSON.stringify(read.questions)) picked = null;
      return;
    }
    request = {
      ...shown,
      canAnswer: false,
      over: isOver(read),
      computer: { name: read.computer.name ?? shown.computer.name, online: read.computer.online },
    };
  }

  async function read() {
    const args = { sessionId };
    if (request?.refresh) args.pendingRequest = request.refresh;
    const card = (await callTool("session_request_show", args))?.structuredContent;
    if (!card) throw new Error("no card");
    return card;
  }

  /** An old conversation shows its old result first, so ask what is true now. */
  async function readAgain() {
    if (!sessionId || ["loading", "sending", "answered", "closed"].includes(phase())) return;
    const turn = ++reads;
    const card = await read().catch(() => null);
    if (!card || turn !== reads) return;
    // A refused answer keeps its reason until the request is over.
    if (sending?.final && !isOver(card)) return;
    const before = JSON.stringify([request, sending]);
    sending = null;
    take(card);
    if (JSON.stringify([request, sending]) !== before) draw(true);
  }

  // --- Sending an answer ---

  /** The refusal a tool result names, or null when the answer was taken. Happier names every refusal, so one without a name is the host's own. */
  function refusalOf(result) {
    let body = null;
    try { body = JSON.parse(result.content[0].text); } catch { /* A result without a readable body. */ }
    const code = body?.errorCode || body?.code;
    return result.isError || body?.ok === false ? code || NO_REPLY : null;
  }

  const NO_REPLY = "no_reply";
  const NOT_ALLOWED = ["present_user_required", "credential_scope_denied", "session_access_forbidden", "client_required"];

  async function send() {
    const question = request.questions[0];
    ++reads;
    sending = { phase: "sending" };
    draw(true);
    let refusal;
    try {
      refusal = refusalOf(await callTool("action_execute", {
        actionId: "session.user_action.answer",
        input: { sessionId: request.session.id, ...request.request, answers: [{ question: question.key, values: [question.choices[picked].value] }] },
      }));
    } catch {
      refusal = NO_REPLY;
    }
    if (refusal === null) {
      sending = { phase: "answered" };
      draw(true);
      call("ui/update-model-context", { content: [{
        type: "text",
        text: "The question \"" + question.text + "\" was answered from the card with \"" + question.choices[picked].title + "\".",
      }] }).catch(() => {});
      return;
    }
    const unknown = refusal === NO_REPLY || unknownOutcomes.includes(refusal);
    const now = await read().catch(() => null);
    if (now) take(now);
    if (unknown) mayHaveArrived = true;
    // A different kind of request in its place speaks for itself.
    sending = now?.kind && !asksOne() ? null : outcome(refusal, unknown, now);
    draw(true);
  }

  /** What to say after a refusal or a lost reply, together with the state read right after it. */
  function outcome(refusal, unknown, now) {
    if (now ? isOver(now) : refusal === "permission_request_not_found") return { phase: "closed" };
    if (refusal === "approval_required") return { phase: "refused", final: true, title: "approval", why: "approvalWhy", action: "open" };
    if (NOT_ALLOWED.includes(refusal)) return { phase: "refused", final: true, title: "notSent", why: "notAllowed", action: "answerInHappier" };
    if (refusal === "e2ee_machine_required") return { phase: "again", title: "notSent", why: "encrypted" };
    if (refusal === "machine_offline") return { phase: "again", title: "notSent", why: "offline" };
    if (unknown) {
      const why = now?.kind === "question" ? "unclearWaiting" : now?.computer.online === false ? "unclearOffline" : "unclearWhy";
      return { phase: "again", title: "unclear", why };
    }
    if (now?.computer.online === false) return { phase: "again", title: "notSent", why: "offline" };
    return { phase: "again", title: "notSent", why: "failed" };
  }

  // --- Drawing ---

  function element(tag, className, ...children) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    node.append(...children.filter((child) => child !== null && child !== undefined));
    return node;
  }
  /** Session text has its own direction and is never markup. */
  function said(tag, className, text) {
    const node = element(tag, className);
    node.dir = "auto";
    node.textContent = text;
    return node;
  }
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, name) => values[name]);
  const computerName = () => request?.computer?.name || words.theComputer;
  const say = (key) => element("p", "say", fill(words[key], { computer: computerName() }));

  const PATHS = { tick: "M5 12.5l4.5 4.5L19 7.5", out: "M8 16L17 7M9 7h8v8" };
  function icon(name, size) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    for (const [key, value] of Object.entries({ class: "icon", width: size, height: size, viewBox: "0 0 24 24", "aria-hidden": "true" })) svg.setAttribute(key, value);
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", PATHS[name]);
    svg.append(path);
    return svg;
  }

  function heading(now) {
    if (sending?.title) return words[sending.title];
    if (now === "several") {
      const onlyQuestions = request.kind === "question" || request.items.every((item) => item.kind === "question");
      const count = request.kind === "question" ? request.questions.length : request.items.length;
      return fill(onlyQuestions ? words.questions : words.requests, { count });
    }
    if (now === "closed") return request.kind === "question" ? words.closed : words.closedRequest;
    if (now === "permission" && request.permission.plan) return words.planWaiting;
    return { loading: words.loading, sending: words.sending, answered: words.answered, permission: words.permission, nothing: words.nothing, unreadable: words.unreadable }[now] || words.question;
  }
  function place() {
    const session = request?.session?.title, computer = request?.computer?.name;
    const text = session && computer ? fill(words.place, { session, computer }) : session || computer;
    return text ? said("span", "", text) : null;
  }

  const choiceWords = (choice) => element("span", "words", said("b", "", choice.title), choice.reason ? said("span", "", choice.reason) : null);
  function question(past) {
    const text = request.questions[0].text;
    return said("h2", "ask" + (text.length > 120 ? " much" : "") + (past ? " past" : ""), text);
  }
  function radios() {
    const busy = phase() === "sending";
    const group = element("div", "choices", ...request.questions[0].choices.map((choice, index) => {
      const button = element("button", "choice", element("i", "ring"), choiceWords(choice));
      button.type = "button";
      button.setAttribute("role", "radio");
      button.setAttribute("aria-checked", String(picked === index));
      button.tabIndex = index === (picked ?? 0) ? 0 : -1;
      if (busy) button.setAttribute("aria-disabled", "true");
      button.addEventListener("click", () => pick(index));
      button.addEventListener("keydown", (event) => {
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        const count = request.questions[0].choices.length;
        pick((index + step + count) % count);
      });
      return button;
    }));
    group.setAttribute("role", "radiogroup");
    group.setAttribute("aria-label", request.questions[0].text);
    return group;
  }
  function readable() {
    const choices = request.questions[0].choices;
    return choices.length ? element("ul", "choices still", ...choices.map((choice) => element("li", "choice", choiceWords(choice)))) : null;
  }
  function chosen() {
    return element("div", "choices still one", element("div", "choice mine",
      element("i", "tick", icon("tick", 13)), choiceWords(request.questions[0].choices[picked])));
  }
  function list() {
    const texts = request.kind === "question" ? request.questions.map((item) => item.text) : request.items.map(permissionTitle);
    return element("ol", "list", ...texts.map((text) => element("li", "", said("span", "", text))));
  }
  // A plan goes by the card's own word; the title is then only the name of the agent's tool.
  const permissionTitle = (item) => item.plan ? words.plan : item.title;
  function permission(past) {
    const detail = request.permission.detail;
    const parts = [said("h2", "ask" + (past ? " past" : ""), permissionTitle(request.permission))];
    if (detail) {
      const long = detail.length > 120 || detail.includes("\n");
      const box = request.permission.plan ? said("div", "plan", detail) : said("code", "command" + (long ? " long" : ""), detail);
      // A long detail scrolls in its own box, which a keyboard has to reach.
      if (long) box.tabIndex = 0;
      parts.push(box);
    }
    return parts;
  }

  function button(action, label, main, ...extra) {
    const node = element("button", "button" + (main ? " main" : ""), element("span", "", label), ...extra);
    node.type = "button";
    node.dataset.action = action;
    return node;
  }
  function openButton(key, main) {
    if (!request?.url) return null;
    const node = button("open", words[key], main, icon("out", 14));
    node.addEventListener("click", openHappier);
    return node;
  }
  function sendButton(key) {
    const busy = phase() === "sending";
    const node = button("send", words[key], true, busy ? element("i", "spinner") : null);
    node.classList.toggle("busy", busy);
    if (busy || picked === null) node.setAttribute("aria-disabled", "true");
    node.addEventListener("click", () => { if (node.getAttribute("aria-disabled") !== "true") send(); });
    return node;
  }
  const bar = (...buttons) => element("div", "bar", ...buttons);

  function body(now) {
    switch (now) {
      case "ask":
      case "sending": {
        const foot = element("p", now === "sending" ? "foot gone" : "foot", words.ownAnswer);
        return [question(), radios(), bar(sendButton("send"), openButton("open")), foot];
      }
      case "again": return canAnswerAgain()
        ? [question(), radios(), say(sending.why), bar(sendButton("sendAgain"), openButton("open"))]
        : [question(), readable(), say(sending.why), bar(openButton("answerInHappier", true))];
      case "refused": return [question(), readable(), say(sending.why), bar(openButton(sending.action, true))];
      case "answered": return [question(), chosen(), bar(openButton("open"))];
      case "read": return [question(), readable(), bar(openButton("answerInHappier", true))];
      case "asleep": return [question(), readable(), say("asleepWhy"), bar(openButton("open", true))];
      case "several": return [list(), bar(openButton(request.kind === "question" || request.items.every((item) => item.kind === "question") ? "answerInHappier" : "open", true))];
      case "permission": return [...permission(), say("permissionWhy"), bar(openButton("open", true))];
      case "closed": return [
        ...(request.kind === "question" && asksOne() ? [question(true), readable()] : request.kind === "permission" ? permission(true) : request.kind ? [list()] : []),
        say(mayHaveArrived ? "closedUnclear" : "closedWhy"), bar(openButton("open")),
      ];
      case "nothing": return [say("nothingWhy"), bar(openButton("open"))];
      case "unreadable": return [say(request.computer?.online === false ? "asleepWhy" : "unreadableWhy"), bar(openButton("open", true))];
      default: return [];
    }
  }
  /** The choices and the exact occurrence stay known while the computer is away. */
  const canAnswerAgain = () => asksOne() && Boolean(request.request) && request.questions[0].choices.every((choice) => typeof choice.value === "string");

  const SKY = { sending: "sending", answered: "day", closed: "dark", nothing: "dark", asleep: "dark", unreadable: "dark", again: "dark", refused: "dark" };

  /** One lasting region, because a screen reader doesn't read out a region that arrives with its text. */
  function announce(text) {
    const region = document.getElementById("announcement");
    if (region.textContent !== text) region.textContent = text;
  }

  function draw(live) {
    const now = phase();
    const before = { planet: slot.querySelector(".planet"), card: slot.querySelector('[aria-checked="true"]')?.getBoundingClientRect() };
    const from = before.planet && getComputedStyle(before.planet).transform;
    const held = slot.contains(document.activeElement) ? document.activeElement.dataset.action || "choice" : null;

    const title = element("b", "", heading(now));
    const planet = element("canvas", "planet");
    planet.setAttribute("aria-hidden", "true");
    const card = element("div", "card",
      element("div", "sky", planet),
      element("div", "content", element("p", "state", title, place()), ...body(now)));
    card.dataset.phase = now;
    card.dataset.sky = SKY[now] || "waiting";
    card.setAttribute("role", "group");
    card.setAttribute("aria-label", request?.session?.title || words.loading);
    card.setAttribute("aria-busy", String(now === "loading" || now === "sending"));
    slot.replaceChildren(card);
    announce([title.textContent, slot.querySelector(".say")?.textContent].filter(Boolean).join(". "));

    if (live && !reducedMotion()) {
      const move = { duration: 420, easing: "cubic-bezier(.2,.8,.2,1)" };
      if (from) planet.animate([{ transform: from }, { transform: getComputedStyle(planet).transform }], { ...move, duration: 900 });
      // The chosen answer moves to its place.
      const mine = slot.querySelector(".mine"), to = mine?.getBoundingClientRect();
      if (before.card && to) mine.animate([{ transform: "translate(" + (before.card.left - to.left) + "px, " + (before.card.top - to.top) + "px)" }, { transform: "none" }], move);
    }
    lightPlanet(planet, card.dataset.sky, live);
    // Keyboard users go on where they were, or at the next thing to do.
    if (held) (held !== "choice" && slot.querySelector('[data-action="' + held + '"]') || slot.querySelector('[role="radio"][tabindex="0"]') || slot.querySelector("[data-action]"))?.focus({ preventScroll: true });
    reportHeight();
  }

  /** Choosing changes the cards in place, so a press keeps its focus and nothing blinks. */
  function pick(index) {
    if (phase() === "sending") return;
    picked = index;
    slot.querySelectorAll('[role="radio"]').forEach((node, position) => {
      node.setAttribute("aria-checked", String(position === index));
      node.tabIndex = position === index ? 0 : -1;
      if (position === index) node.focus({ preventScroll: true });
    });
    slot.querySelector('[data-action="send"]').removeAttribute("aria-disabled");
  }

  function openHappier() {
    call("ui/open-link", { url: request.url }).then((result) => { if (result?.isError) throw new Error("refused"); }).catch(() => {
      if (slot.querySelector(".link")) return;
      const note = element("p", "foot link", words.linkFailed);
      slot.querySelector(".content").append(note);
      announce(note.textContent);
      reportHeight();
    });
  }

  // --- The planet: position 0 of the light is full, 12 is new ---

  const LIGHT = { waiting: 17.5, sending: 20, day: 22, dark: 12 };
  let scenes = null;
  let lightWas = null;
  function lightPlanet(canvas, sky, live) {
    const to = LIGHT[sky], from = lightWas ?? to;
    lightWas = to;
    if (!scenes) return;
    if (!live || reducedMotion() || sky === "dark") {
      paint(canvas, to, sky === "dark");
      if (sky !== "day" || reducedMotion()) return;
    }
    const start = performance.now();
    let painted = 0;
    requestAnimationFrame(function step(time) {
      if (!canvas.isConnected) return;
      const part = Math.min(1, (time - start) / 900);
      let position = from + (to - from) * (1 - (1 - part) ** 3);
      // While the agent works, a day takes 16 seconds.
      if (part === 1) {
        if (sky !== "day") return paint(canvas, to, false);
        position = to + ((time - start - 900) / 1000) * 24 / 16;
      }
      if (time - painted > 60) { painted = time; paint(canvas, position, false); }
      requestAnimationFrame(step);
    });
  }
  function paint(canvas, position, unlit) {
    const scene = scenes[root.dataset.theme], width = canvas.clientWidth, density = devicePixelRatio || 1;
    const context = canvas.getContext("2d");
    if (!context || !width) return;
    if (canvas.width !== Math.round(width * density)) canvas.width = canvas.height = Math.round(width * density);
    const scale = density * width / scene.size;
    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, scene.size, scene.size);
    const dark = root.dataset.theme === "dark";
    const low = ((Math.floor(position) % 24) + 24) % 24, high = (low + 1) % 24, share = position - Math.floor(position);
    const dot = (x, y, radius, color) => {
      context.fillStyle = "rgba(" + color + ")";
      context.beginPath();
      context.arc(x, y, radius, 0, 7);
      context.fill();
    };
    scene.dots.forEach(([x, y, body], index) => {
      if (body) dot(x, y, scene.radius * (unlit ? 0.8 : 0.72), (dark ? "255,255,255," : "30,30,30,") + (unlit ? 0.34 : dark ? 0.13 : 0.12));
      if (unlit) return;
      for (const [at, weight] of [[low, 1 - share], [high, share]]) {
        const entry = scene.positions[at][index];
        if (entry < 0 || weight < 0.02) continue;
        const color = scene.palette[entry].split(",");
        dot(x, y, scene.radius * 1.15, color.slice(0, 3).join(",") + "," + color[3] * weight);
      }
    });
  }

  // --- Start ---

  addEventListener("message", ({ source, data: message }) => {
    if (source !== parent || !message || message.jsonrpc !== "2.0") return;
    if (!message.method) {
      const waiter = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) waiter?.reject(message.error); else waiter?.resolve(message.result);
      return;
    }
    const params = message.params || {};
    if (message.method === "ui/notifications/host-context-changed") applyHost(params);
    if (message.method === "ui/notifications/tool-input") sessionId = params.arguments?.sessionId || sessionId;
    if (message.method === "ui/notifications/tool-cancelled" && !request) receive(null);
    if (message.method === "ui/notifications/tool-result") receive(params.structuredContent);
    if (message.id !== undefined && ["ping", "ui/resource-teardown"].includes(message.method)) post({ id: message.id, result: {} });
  });
  function receive(card) {
    sending = null;
    picked = null;
    request = card || { kind: null, state: "unreadable", session: null, computer: { name: null, online: null }, canAnswer: false, url: null };
    sessionId = request.session?.id || sessionId;
    draw(false);
    readAgain();
  }
  document.addEventListener("visibilitychange", () => { if (!document.hidden) readAgain(); });
  darkScreen.addEventListener("change", () => applyHost({}));
  new ResizeObserver(reportHeight).observe(document.body);
  applyHost({});

  call("ui/initialize", {
    appInfo: { name: "Happier Session request", version: "1" }, appCapabilities: {}, protocolVersion: "2026-01-26",
  }).then((result) => {
    applyHost(result?.hostContext);
    post({ method: "ui/notifications/initialized", params: {} });
  }, () => {});

  try {
    const packed = Uint8Array.from(atob(document.getElementById("planet").textContent), (character) => character.charCodeAt(0));
    scenes = await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"))).json();
    lightPlanet(slot.querySelector(".planet"), slot.querySelector(".card").dataset.sky, false);
  } catch { /* The card works without its planet where a browser can't unpack it. */ }
})();
`;
