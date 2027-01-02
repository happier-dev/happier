import { promisify } from "node:util";
import { gzip } from "node:zlib";

import { ACTION_OUTCOME_UNKNOWN_ERROR_CODES_V1 } from "@happier-dev/protocol/actions/actionExecutionResult";

import { drawSessionRequestCardPlanet } from "./sessionRequestCardPlanet";
import { SESSION_REQUEST_CARD_SCRIPT } from "./sessionRequestCardScript";
import { SESSION_REQUEST_CARD_STYLES } from "./sessionRequestCardStyles";
import { SESSION_REQUEST_CARD_WORDS } from "./sessionRequestCardWords";

async function composePage(): Promise<string> {
    const planet = await promisify(gzip)(JSON.stringify(await drawSessionRequestCardPlanet()), { level: 9 });
    const words = JSON.stringify(SESSION_REQUEST_CARD_WORDS).replaceAll("<", "\\u003c");
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Happier Session request</title>
<style>${SESSION_REQUEST_CARD_STYLES}</style>
</head>
<body>
<main id="card"></main>
<p id="announcement" role="status"></p>
<script type="application/json" id="words">${words}</script>
<script type="application/json" id="unknown-outcomes">${JSON.stringify(ACTION_OUTCOME_UNKNOWN_ERROR_CODES_V1)}</script>
<script type="text/plain" id="planet">${planet.toString("base64")}</script>
<script>${SESSION_REQUEST_CARD_SCRIPT}</script>
</body>
</html>
`;
}

let page: Promise<string> | undefined;

/** One self-contained document: an MCP Apps host runs it in a sandbox without network access. */
export function renderSessionRequestCardPage(): Promise<string> {
    return page ??= composePage();
}
