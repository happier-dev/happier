import { expect as playwrightExpect, test, type Locator, type Page } from '@playwright/test';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { basename, join, posix } from 'node:path';
import { promisify } from 'node:util';

import { ActionApprovalRequestCreatedResultSchema, ActionExecuteResultSchema } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { prepareSourceCliPluginUiArtifacts } from '../../../../apps/cli/scripts/prepareSourcePluginUiArtifacts.mjs';
import { prepareNativeCustody } from '../../../../apps/cli/src/test-setup';
import type { StartedDaemon } from '../../src/testkit/daemon/daemon';
import {
    createIsolatedFakeClaudeControlShim,
    readFakeClaudeLogEvents,
    waitForFakeClaudeUserText,
} from '../../src/testkit/fakeClaude';
import { repoRootDir } from '../../src/testkit/paths';
import { resolveTestDbProvider, startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { resolveUiWebBeforeAllTimeoutMs, startUiWeb, type StartedUiWeb } from '../../src/testkit/process/uiWeb';
import { createRunDirs } from '../../src/testkit/runDir';
import { authenticateAndStartDaemon } from '../../src/testkit/uiE2e/authenticateAndStartDaemon';
import { execGit } from '../../src/testkit/uiE2e/gitRepoFixtures';
import { gotoDomContentLoadedWithRetries } from '../../src/testkit/uiE2e/pageNavigation';
import { secretBearingBrowserCapturePolicy } from '../../src/testkit/uiE2e/secretBearingBrowserCapture';
import { spawnSessionFromDaemon } from '../../src/testkit/uiE2e/spawnSessionFromDaemon';
import { toTestIdSafeValue } from '../../src/testkit/uiE2e/testIdSafeValue';
import { OfficeAddressSchema } from '../../../plugins/document-previews/src/office/address';
import { OFFICE_ACTION_REFS } from '../../../plugins/document-previews/src/office/officeActionIds';

const run = createRunDirs({ runLabel: 'ui-e2e' });
const testDir = run.testDir('office-deck');
const fixtures = join(repoRootDir(), 'packages/tests/suites/ui-e2e/fixtures/office-deck');
const workspace = join(testDir, 'workspace');
const groupedDeck = 'deck-groups.pptx';
const deckNames = [groupedDeck, 'a.pptx', 'b.pptx', 'd-layout.pptx'];
const beforeTitle = 'Trial title before';
const afterTitle = 'Title approved in Session';
const newDescription = 'Desk review image';
const titleId = 'slide:0:256:shape:0';
// The title's own box: lower down another box with the same words lies over it.
const titleTop = 0.15;
const targetId = 'slide:0:256:shape:1';
const retainedPicture = 'ppt/media/image1.jpg';
const exec = promisify(execFile);
const uiEnv = { ...process.env, EXPO_PUBLIC_HAPPY_STORAGE_SCOPE: `e2e-${run.runId}-office-deck` };

test.use({ ...secretBearingBrowserCapturePolicy, viewport: { width: 390, height: 844 } });
// A dozen openings of a deck and seven edits by the real file engine took 14 minutes on a shared computer.
const journeyMs = 1_200_000;
test.describe.configure({ timeout: 2 * journeyMs });
// An edit ends when the engine is done, the first one after starting it. Only the journey's own time ends a wait.
const expect = playwrightExpect.configure({ timeout: journeyMs });
// An opening has its own end: a page that stays silent is a failure, not a slow edit.
const openingMs = 90_000;
/** How long an opening took stays readable in the run's log. */
async function timed<T>(what: string, work: () => Promise<T>): Promise<T> {
    const started = Date.now();
    const result = await work();
    console.info(`Opening ${what} took ${((Date.now() - started) / 1000).toFixed(1)} s`);
    return result;
}

let server: StartedServer | undefined;
let ui: StartedUiWeb | undefined;
let daemon: StartedDaemon | undefined;

test.beforeAll(async () => {
    test.setTimeout(resolveUiWebBeforeAllTimeoutMs(uiEnv));
    await mkdir(workspace, { recursive: true });
    // Its own repository: the run folder lies under the checkout's ignored .project, and Files hides ignored files.
    execGit(workspace, ['init']);
    await Promise.all([...deckNames, 'new.png'].map(name => copyFile(join(fixtures, name), join(workspace, name))));
    // The test computer offers a plugin page only when it holds that page itself.
    await prepareSourceCliPluginUiArtifacts({ repoRoot: repoRootDir(), workspaceNames: ['plugins-document-previews'] });
    await prepareNativeCustody(join(repoRootDir(), 'apps', 'cli'), undefined, { sessionTargets: false });
    server = await startServerLight({
        testDir,
        dbProvider: resolveTestDbProvider(process.env, { fallbackProvider: 'sqlite' }),
        extraEnv: {
            AUTH_ANONYMOUS_SIGNUP_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
            HAPPIER_FEATURE_AUTH_UI__AUTO_REDIRECT_ENABLED: '0',
        },
    });
    try {
        ui = await startUiWeb({ testDir, env: { ...uiEnv, EXPO_PUBLIC_HAPPY_SERVER_URL: server.baseUrl } });
    } catch (error) {
        await server.stop();
        server = undefined;
        throw error;
    }
});

test.afterAll(async () => {
    try {
        await daemon?.stop();
    } finally {
        try {
            await ui?.stop();
        } finally {
            await server?.stop();
        }
    }
});

function sha256(bytes: Buffer): string {
    return createHash('sha256').update(bytes).digest('hex');
}

async function fileState(path: string) {
    const [bytes, info] = await Promise.all([readFile(path), stat(path, { bigint: true })]);
    return { sha256: sha256(bytes), inode: info.ino, modified: info.mtimeNs, changed: info.ctimeNs };
}

async function archiveEntry(path: string, entry: string): Promise<Buffer> {
    const { stdout } = await exec('unzip', ['-p', path, entry], { encoding: 'buffer' });
    return stdout;
}

async function archiveNames(path: string): Promise<string[]> {
    const { stdout } = await exec('unzip', ['-Z1', path]);
    return stdout.trimEnd().split('\n');
}

// Resolve each fixture picture's own relationship. A ZIP-level media count alone misses duplicate uses.
async function pictureAt(path: string, slide: number, name: string) {
    const xml = String(await archiveEntry(path, `ppt/slides/slide${slide}.xml`));
    const picture = [...xml.matchAll(/<p:pic>.*?<\/p:pic>/gsu)].find(([tag]) => tag.includes(`name="${name}"`))?.[0];
    const embed = /r:embed="([^"]+)"/u.exec(picture ?? '')?.[1];
    if (!picture || !embed) throw new Error(`Fixture picture ${name} has no embedded resource`);
    const relationships = String(await archiveEntry(path, `ppt/slides/_rels/slide${slide}.xml.rels`));
    const relationship = [...relationships.matchAll(/<Relationship\s[^>]+>/gu)]
        .find(([tag]) => tag.includes(`Id="${embed}"`))?.[0];
    const target = /Target="([^"]+)"/u.exec(relationship ?? '')?.[1];
    if (!target) throw new Error(`No package relationship for ${name}`);
    const entry = target.startsWith('/') ? target.slice(1) : posix.join('ppt/slides', target);
    return { bytes: await archiveEntry(path, entry), description: /descr="([^"]*)"/u.exec(picture)?.[1] };
}

/** The Office page in its own frame, looked up after each opening. */
async function officePage(page: Page): Promise<Locator> {
    // page.frameLocator() reads the frame's element with the whole page inside its srcdoc: seconds and hundreds of megabytes a look.
    let office: Locator | undefined;
    await expect.poll(async () => {
        for (const frame of page.frames()) {
            if (frame === page.mainFrame()) continue;
            const holdsOffice = await Promise.race([
                frame.evaluate(() => document.querySelector('[data-testid="office-page"]') !== null).catch(() => false),
                new Promise<boolean>(resolve => { setTimeout(() => resolve(false), 3_000); }),
            ]);
            if (holdsOffice) office = frame.getByTestId('office-page');
        }
        return office !== undefined;
    }, { timeout: 90_000 }).toBe(true);
    if (!office) throw new Error('The Office page did not open');
    return office;
}

test('edits and keeps a workspace deck through Session Files at phone width', async ({ page }) => {
    if (!server || !ui) throw new Error('The App and Home must be running');
    const serverUrl = server.baseUrl;
    const vendor = await createIsolatedFakeClaudeControlShim({
        testDir, captureEnvironmentKeys: [], logFullStdin: true,
    });
    daemon = await authenticateAndStartDaemon({
        page, testDir, cliHomeDir: join(testDir, 'cli-home'), serverUrl, uiBaseUrl: ui.baseUrl,
        requireMachineControlReady: true,
        extraEnv: {
            HAPPIER_CLAUDE_PATH: vendor.executablePath,
            CLAUDE_CONFIG_DIR: vendor.configDir,
            HAPPIER_MACHINE_RPC_WORKING_DIRECTORY: workspace,
        },
    });
    const sessionId = await spawnSessionFromDaemon({
        daemon, directory: workspace, browserAccess: { page, serverUrl },
    });
    const sessionUrl = new URL(`/session/${sessionId}`, ui.baseUrl).href;
    const filesUrl = `${sessionUrl}/files`;
    const navigate = (url: string) => gotoDomContentLoadedWithRetries(page, url, 120_000);
    let office: Locator;
    const openFile = async (name: string) => {
        const files = page.getByTestId('session-files-screen');
        await timed('Session Files', async () => {
            await navigate(filesUrl);
            await expect(files).toBeVisible({ timeout: openingMs });
        });
        const row = files.getByTestId(`repository-tree-row-${toTestIdSafeValue(name)}`);
        try {
            await expect(row).toBeVisible({ timeout: 60_000 });
        } catch (error) {
            const ids = await files.locator('[data-testid]').evaluateAll(nodes => nodes.map(node => node.getAttribute('data-testid')));
            console.info('Session Files control IDs:', ids);
            throw error;
        }
        await row.click();
        await timed(name, async () => {
            office = await officePage(page);
            await expect(office).toHaveAttribute('data-viewer', 'ready', { timeout: openingMs });
        });
    };
    const composer = page.getByTestId('session-composer-input');
    const send = async (text: string) => {
        await composer.fill(text);
        await page.getByTestId('session-composer-send').click();
    };
    // On a phone the question stands at the file somebody asked from; elsewhere it stands in the Chat.
    const approve = () => page.getByTestId('approval-prompt-approve').first().click({ timeout: 60_000 });
    const control = (id: string) => office.getByTestId(id);
    const shape = (id: string) => office.locator(`[data-office-shape="${id}"]`);
    const pressShape = async (id: string, down = 0.5) => {
        const part = shape(id);
        await expect(part).toBeVisible();
        await part.scrollIntoViewIfNeeded();
        const box = await part.boundingBox();
        if (!box) throw new Error('The rendered slide part has no pressable area');
        await page.mouse.click(box.x + box.width / 2, box.y + box.height * down);
    };
    const notice = (surface: ReturnType<typeof control>) => surface.getByTestId('office-notice:previousPictureMayRemain');
    const grouped = join(workspace, groupedDeck);
    const beforeHash = sha256(await readFile(grouped));
    const nextPicture = await readFile(join(workspace, 'new.png'));

    await test.step('control: a real Session completes a turn and opens the selected File page', async () => {
        await navigate(sessionUrl);
        await send('Office deck setup control');
        await waitForFakeClaudeUserText(vendor.logPath, text => text.includes('Office deck setup control'));
        const transcript = page.locator('[data-testid^="transcript-message-"]:not([data-testid*=":"])');
        await expect(transcript.filter({ hasText: 'FAKE_CLAUDE_OK_1' }).first()).toBeVisible({ timeout: 60_000 });
        console.info('Office deck control passed: real Session turn');
        await openFile(groupedDeck);
        await expect(page.getByTestId('file-details-header')).toContainText(groupedDeck);
        console.info('Office deck control passed: real Session turn and File page');
    });

    await test.step('1. Show the slide and an image thumbnail for each slide', async () => {
        await expect(office, 'step 1: the PowerPoint slide viewer is mounted')
            .toHaveAttribute('data-viewer', 'ready', { timeout: 60_000 });
        await expect(office).toHaveAttribute('data-format', 'pptx');
        await expect(control('pptx-slide-canvas')).toBeVisible();
        const thumbnails = control('office-slides');
        await expect(thumbnails.getByTestId(/^office-slide-\d+$/u)).toHaveCount(2);
        for (const index of [0, 1]) {
            const image = thumbnails.getByTestId(`office-slide-${index}`).locator('img');
            await expect(image).toBeVisible();
            await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
        }
        await expect(page.getByTestId('document-preview-parts')).toHaveCount(0);
        await expect(control('document-preview-parts')).toHaveCount(0);
        const second = thumbnails.getByTestId('office-slide-1');
        await second.click();
        await expect(second).toHaveAttribute('aria-selected', 'true');
        const first = thumbnails.getByTestId('office-slide-0');
        await first.click();
        await expect(first).toHaveAttribute('aria-selected', 'true');
    });

    await test.step('2. Edit the attached title through the Agent, undo, ask again and keep', async () => {
        const askForTitle = async (requestId: string) => {
            await pressShape(titleId, titleTop);
            const addToMessage = control('office-add-to-message');
            await addToMessage.click();
            try {
                await expect(addToMessage, 'Office selection added to the Session draft').toBeHidden();
            } catch (error) {
                console.info('Office Add to message status:', await control('office-selection-status').allTextContents().catch(() => []));
                throw error;
            }
            if (!await composer.isVisible()) {
                await page.getByTestId('session-cockpit-tab-chat').click();
            }
            const attachment = page.getByTestId('agent-input-attachment-content-surface-band').getByTestId('office-attachment');
            await expect(attachment).toContainText(beforeTitle);
            await send(`SESSION_MCP_ACTION_JSON:${JSON.stringify({
                requestId,
                actionId: formatQualifiedPluginActionId(OFFICE_ACTION_REFS.edit),
                useOfficeSelection: true,
                input: { text: afterTitle },
            })}`);
            const prompt = await waitForFakeClaudeUserText(vendor.logPath, text => text.includes(requestId) && text.includes('Office address:'));
            const reference = /^context=("Slide .+")$/mu.exec(prompt)?.[1];
            const deliveredAddress = reference && /^Office address: (.+)$/mu.exec(JSON.parse(reference))?.[1];
            if (!deliveredAddress) throw new Error('The Claude stand-in did not receive an Office address');
            const address = OfficeAddressSchema.parse(JSON.parse(deliveredAddress));
            expect(address).toMatchObject({
                source: { kind: 'workspaceFile' },
                sha256: beforeHash,
                place: { format: 'pptx', slide: 0, shapeId: titleId, text: beforeTitle },
            });
            expect(basename(address.source.kind === 'workspaceFile' ? address.source.path : '')).toBe(groupedDeck);
            expect(prompt).toContain(address.label);
            const readActionResult = async () => (await readFakeClaudeLogEvents(vendor.logPath))
                .find(event => event.type === 'session_mcp_action_result' && event.requestId === requestId)?.result;
            await expect.poll(readActionResult).toBeDefined();
            const outcome = ActionExecuteResultSchema.parse(await readActionResult());
            if (!outcome.ok) throw new Error(`The Session Office Action failed (${outcome.errorCode})`);
            if (ActionApprovalRequestCreatedResultSchema.safeParse(outcome.result).success) {
                await approve();
                await expect.poll(async () => (await fileState(grouped)).sha256, { timeout: 90_000 }).not.toBe(beforeHash);
            } else {
                expect(outcome.result).toMatchObject({ kind: 'edited' });
            }
        };
        await askForTitle('deck-title-edit');

        await openFile(groupedDeck);
        await expect(control('office-slide-before')).toContainText(beforeTitle);
        const changedSlide = String(await archiveEntry(grouped, 'ppt/slides/slide1.xml'));
        expect(changedSlide.split(afterTitle)).toHaveLength(2);
        expect(changedSlide.split(beforeTitle)).toHaveLength(4);
        expect(await archiveEntry(grouped, 'ppt/slides/slide2.xml'))
            .toEqual(await archiveEntry(join(fixtures, groupedDeck), 'ppt/slides/slide2.xml'));
        await control('office-change-undo').click();
        // Taking it back ends that change: nothing is left to answer, and the file is the earlier one.
        await expect(control('office-change-card')).toBeHidden();
        await expect.poll(async () => (await fileState(grouped)).sha256).toBe(beforeHash);
        await expect(shape(titleId)).toHaveAccessibleName(beforeTitle);
        await askForTitle('deck-title-edit-again');
        await openFile(groupedDeck);
        await expect(control('office-change-undo')).toBeVisible();
        expect(String(await archiveEntry(grouped, 'ppt/slides/slide1.xml'))).toContain(afterTitle);
        const beforeKeep = await fileState(grouped);
        await control('office-change-keep').click();
        await expect(control('office-change-card')).toBeHidden();
        expect(await fileState(grouped)).toEqual(beforeKeep);
    });

    await test.step('3. Replace one picture, verify duplicate uses, then edit its description', async () => {
        const single = join(workspace, 'a.pptx');
        await openFile('a.pptx');
        await pressShape(targetId);
        await control('office-another-picture').click();
        const chooser = page.waitForEvent('filechooser');
        await control('office-picture-from-device').click();
        await (await chooser).setFiles(join(fixtures, 'new.png'));
        await expect(control('office-change-undo')).toBeVisible();
        expect((await pictureAt(single, 1, 'Target')).bytes).toEqual(nextPicture);
        expect(await archiveNames(single)).not.toContain(retainedPicture);
        await control('office-change-keep').click();
        await expect(control('office-change-card')).toBeHidden();

        const shared = join(workspace, 'b.pptx');
        const originalPicture = await archiveEntry(shared, retainedPicture);
        const originalHash = sha256(await readFile(shared));
        const saveCopy = async () => {
            await page.getByTestId('file-details-header.menu.trigger').click();
            await page.getByTestId('file-menu-saveAsArtifact').click();
        };
        const openSavedCopy = async () => {
            await page.getByTestId('save-as-artifact-save').click();
            await expect(page).toHaveURL(/\/artifacts\/[^/?#]+/, { timeout: openingMs });
            await timed('the saved copy', async () => {
                await navigate(page.url());
                office = await officePage(page);
                await expect(office).toHaveAttribute('data-viewer', 'ready', { timeout: openingMs });
                // A kept file's page has no height of its own: the slide itself must still have room.
                await expect.poll(async () => (await control('pptx-slide-canvas').boundingBox())?.height ?? 0, { timeout: openingMs }).toBeGreaterThan(150);
            });
        };
        await openFile('b.pptx');
        await expect(office).toHaveAttribute('data-viewer', 'ready');
        await saveCopy();
        await openSavedCopy();
        await expect(control('office-previous-picture')).toBeHidden();

        await openFile('b.pptx');
        await pressShape(targetId);
        await control('office-another-picture').click();
        await control('office-picture-from-files').click();
        const picker = page.getByTestId('path-browser-modal');
        await picker.getByTestId(`path-browser-row:${join(workspace, 'new.png')}`).click();
        await picker.getByTestId('path-browser-confirm').click();
        await expect(notice(control('office-change-card'))).toBeVisible();
        expect((await pictureAt(shared, 1, 'Target')).bytes).toEqual(nextPicture);
        expect((await pictureAt(shared, 1, 'Same-slide control')).bytes).toEqual(originalPicture);
        expect((await pictureAt(shared, 2, 'Other-slide control')).bytes).toEqual(originalPicture);
        expect(await archiveEntry(shared, retainedPicture)).toEqual(originalPicture);

        await openFile('b.pptx');
        await expect(notice(control('office-change-card'))).toHaveText('The one before is still in the file, on slides 1 and 2.');
        // File actions report the retained-picture warning without the Office review's slide details.
        const downloadWarning = 'The previous picture may still be inside this file.';
        await page.getByTestId('file-details-header.menu.trigger').click();
        await expect(page.getByTestId('file-menu-download')).toContainText(downloadWarning);
        await page.getByTestId('file-menu-saveAsArtifact').click();
        await expect(page.getByTestId('save-as-artifact-previous-picture')).toHaveText(downloadWarning);
        await openSavedCopy();
        // The kept file's page says it once, beside Download.
        await expect(control('office-previous-picture')).toBeHidden();
        await expect(page.getByTestId('artifact:download')).toBeVisible();
        await expect(page.getByTestId('artifact:download-picture-warning')).toHaveText(downloadWarning);

        // Words typed into the kept deck are saved there and are still there on reopening.
        await pressShape(titleId);
        await control('office-type').click();
        await office.locator('.office-typing-value').fill('Typed in the kept deck');
        await control('office-typing-save').click();
        await expect(shape(titleId)).toHaveAccessibleName('Typed in the kept deck');
        // Before the save is through, a page opened anew brings the typed words back unsaved.
        await expect(control('office-typing-save')).toBeHidden();
        await timed('the kept deck again', async () => {
            await navigate(page.url());
            office = await officePage(page);
            await expect(office).toHaveAttribute('data-viewer', 'ready', { timeout: openingMs });
            await expect(shape(titleId)).toHaveAccessibleName('Typed in the kept deck');
        });

        // A change can also wait in the kept deck. Its own page, opened anew, finds it and settles it.
        const targetInKeptDeck = async () => {
            const downloading = page.waitForEvent('download');
            await page.getByTestId('artifact:download').click();
            return (await pictureAt(await (await downloading).path(), 1, 'Target')).bytes;
        };
        const reopenKeptDeck = () => timed('the kept deck with its change', async () => {
            await navigate(page.url());
            office = await officePage(page);
            await expect(office).toHaveAttribute('data-viewer', 'ready', { timeout: openingMs });
        });
        for (const { answer, left } of [
            { answer: 'office-change-undo', left: nextPicture },
            { answer: 'office-change-keep', left: originalPicture },
        ]) {
            await pressShape(targetId);
            await control('office-another-picture').click();
            const choosing = page.waitForEvent('filechooser');
            await control('office-picture-from-device').click();
            await (await choosing).setFiles({ name: 'old.jpg', mimeType: 'image/jpeg', buffer: originalPicture });
            await expect(control('office-change-card')).toBeVisible();
            await reopenKeptDeck();
            await control(answer).click();
            await expect(control('office-change-card')).toBeHidden();
            await reopenKeptDeck();
            await expect(control('office-change-card')).toBeHidden();
            expect(await targetInKeptDeck()).toEqual(left);
        }

        await openFile('b.pptx');
        const description = control('office-picture-description');
        await description.fill(newDescription);
        await description.press('Enter');
        await expect.poll(async () => (await pictureAt(shared, 1, 'Target')).description).toBe(newDescription);
        await expect(notice(control('office-change-card'))).toBeVisible();
        // The words belong to the picture's change, so one Undo gives back the exact earlier file.
        await control('office-change-undo').click();
        await expect.poll(async () => sha256(await readFile(shared))).toBe(originalHash);
        await expect(control('office-change-card')).toBeHidden();
        await openFile('b.pptx');
        await expect(office).toHaveAttribute('data-viewer', 'ready');
        await saveCopy();
        await openSavedCopy();
        await expect(control('office-previous-picture')).toBeHidden();
    });

    await test.step('4. An inherited layout picture is view-only', async () => {
        await openFile('d-layout.pptx');
        const layout = join(workspace, 'd-layout.pptx');
        const beforeLayout = await fileState(layout);
        await pressShape('layout:ppt/slideLayouts/slideLayout7.xml:0');
        const selection = control('office-selection-bar');
        await expect(selection.getByTestId('office-selection-status')).toBeVisible();
        await expect(selection.getByTestId('office-add-to-message')).toBeHidden();
        await expect(control('office-another-picture')).toBeHidden();
        await expect(control('office-picture-description')).toBeHidden();
        expect(await fileState(layout)).toEqual(beforeLayout);
    });

    await test.step('5. Undo cannot overwrite somebody else’s replacement', async () => {
        const shared = join(workspace, 'b.pptx');
        await openFile('b.pptx');
        await pressShape(targetId);
        await control('office-picture-describe').click();
        await control('office-picture-description').fill(newDescription);
        await control('office-picture-words-save').click();
        const undo = control('office-change-undo');
        await expect(undo).toBeVisible();
        const competingDeck = join(fixtures, groupedDeck);
        const competingHash = sha256(await readFile(competingDeck));
        await copyFile(competingDeck, shared);
        const review = control('office-review-state');
        // If the file watcher wins this race, the review has already refused Undo.
        if (await undo.isVisible()) {
            await undo.click().catch(async error => {
                if (await review.getAttribute('data-state') !== 'changed') throw error;
            });
        }
        await expect(review).toHaveAttribute('data-state', 'changed');
        expect((await fileState(shared)).sha256).toBe(competingHash);
    });

    await test.step('6. Reopening the App shows the kept deck', async () => {
        const kept = await fileState(grouped);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await openFile(groupedDeck);
        await expect(shape(titleId)).toHaveAccessibleName(afterTitle, { timeout: openingMs });
        await expect(control('office-change-card')).toBeHidden();
        expect(await fileState(grouped)).toEqual(kept);
    });
});
