/**
 * Browser test of the real web app: the built `dist/`, a real server, an
 * in-memory store and the offline echo model, driven through Google Chrome
 * with Playwright. Run `pnpm build` first (`pnpm test:e2e` does).
 *
 * Set SCREENSHOT_DIR to keep screenshots of the tree and branch views.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { chromium, type Browser, type Page } from "playwright";
import { createApp, type App } from "../../server/app.ts";
import { Store } from "../../server/store.ts";

process.env.ECHO_DELAY_MS = "1";

const dist = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist");
const screenshots = process.env.SCREENSHOT_DIR;

let app: App;
let store: Store;
let browser: Browser;
let page: Page;
let base: string;

before(async () => {
  assert.ok(existsSync(join(dist, "index.html")), "run `pnpm build` first");
  store = new Store(":memory:");
  app = createApp({ store, models: [{ id: "echo:echo", label: "Echo" }], staticDir: dist });
  await new Promise<void>((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL ?? "chrome" });
  page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on("dialog", (dialog) => dialog.accept());
});

after(async () => {
  await browser?.close();
  await app?.close();
  store?.close();
});

async function send(text: string, replies = 1): Promise<void> {
  await page.getByLabel("Replies").selectOption(String(replies));
  await page.getByPlaceholder(/^Message/).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

async function waitForDoneReplies(count: number): Promise<void> {
  await page.locator(".conversation .message.assistant.done").nth(count - 1).waitFor();
  await app.chat.idle();
}

/** The bubble whose text contains `text`, inside the main conversation pane. */
function bubble(text: string) {
  return page.locator(".conversation .bubble", { hasText: text }).first();
}

test("a server that answers /api without JSON shows a plain message, not a parse error", async () => {
  // Stands in for the Vite proxy when the Tree Chat server is down: the page
  // loads, but every /api call gets an empty 502.
  const broken = createServer((request, response) => {
    if (!request.url?.startsWith("/api")) return app.server.emit("request", request, response);
    response.writeHead(502);
    response.end();
  });
  await new Promise<void>((resolve) => broken.listen(0, "127.0.0.1", resolve));
  const brokenPage = await browser.newPage();
  try {
    await brokenPage.goto(`http://127.0.0.1:${(broken.address() as AddressInfo).port}`);
    const banner = brokenPage.locator(".error-banner");
    await banner.waitFor();
    assert.match(await banner.innerText(), /The server answered HTTP 502 without JSON/);
    assert.doesNotMatch(await banner.innerText(), /JSON\.parse|Unexpected end/i);
  } finally {
    await brokenPage.close();
    broken.closeAllConnections();
    await new Promise((resolve) => broken.close(resolve));
  }
});

async function shot(name: string): Promise<void> {
  if (!screenshots) return;
  mkdirSync(screenshots, { recursive: true });
  await page.screenshot({ path: join(screenshots, `${name}.png`) });
}

test("a branching conversation, end to end in the browser", async () => {
  await page.goto(base);
  await page.getByText("Conversations that branch").waitFor();

  // One question, two answers side by side: a fork right at the start.
  await send("What is a tree?", 2);
  await waitForDoneReplies(2);
  assert.equal(await page.locator(".conversation .fork").count(), 2);
  assert.equal(await page.locator(".fork-badge").first().innerText(), "2 replies");
  assert.match(await page.locator(".sidebar .conversations").innerText(), /What is a tree\?/);

  // Follow up on the first answer. Ids are taken now: new replies change the DOM order later.
  const answerIds = await page
    .locator(".conversation .message.assistant")
    .evaluateAll((els) => els.map((el) => el.getAttribute("data-node") as string));
  const answer = (i: number) => page.locator(`.conversation [data-node="${answerIds[i]}"] .bubble`);
  await answer(0).click();
  assert.match(await page.locator(".composer .target").innerText(), /Replying to reply/);
  await send("Go deeper");
  await waitForDoneReplies(3);
  const deeper = await bubble("You said: Go deeper").innerText();
  assert.match(deeper, /I see 3 messages on this path/);

  // Follow up on the second answer: that reply must not see the first branch.
  await answer(1).click();
  await send("Other side");
  await waitForDoneReplies(4);
  const other = await bubble("You said: Other side").innerText();
  assert.match(other, /I see 3 messages on this path/);
  assert.doesNotMatch(other, /Go deeper/);

  // The context panel lists exactly the selected path: system, 4 turns, next.
  assert.equal(await page.locator(".context .ctx").count(), 6);
  assert.doesNotMatch(await page.locator(".context").innerText(), /Go deeper/);
  assert.equal(await page.locator(".minimap .dot").count(), 7);
  await shot("tree-view");

  // Branch view shows one path, with a switcher to flip to the other branch.
  await page.getByRole("button", { name: "Branch", exact: true }).click();
  const pane = page.locator(".conversation");
  assert.doesNotMatch(await pane.innerText(), /Go deeper/);
  const switcher = pane.locator(".switcher").first();
  assert.match(await switcher.innerText(), /2 \/ 2/);
  await switcher.getByTitle("Previous alternative").click();
  assert.match(await pane.innerText(), /Go deeper/);
  assert.doesNotMatch(await pane.innerText(), /Other side/);
  await shot("branch-view");

  // Arrow keys walk the tree: up from the selected reply reaches its question.
  await bubble("You said: Go deeper").click();
  await page.keyboard.press("ArrowUp");
  assert.match(await page.locator(".conversation .message.selected").innerText(), /Go deeper/);
  assert.match(await page.locator(".composer .target").innerText(), /Replying to your message: “Go deeper”/);

  // A reload restores the same conversation from the server.
  await page.reload();
  await page.getByRole("button", { name: "Tree", exact: true }).click();
  await bubble("You said: Other side").waitFor();
  assert.equal(await page.locator(".conversation .message").count(), 7);

  // Deleting a message removes its subtree only.
  const otherQuestion = page.locator(".conversation .message.user", { hasText: "Other side" });
  await otherQuestion.hover();
  await otherQuestion.getByRole("button", { name: "Delete" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".conversation .message").length === 5);
  assert.doesNotMatch(await pane.innerText(), /Other side/);
});

test("the sidebar expands a conversation into its subchats, like a file tree", async () => {
  await page.goto(base);
  await page.getByRole("button", { name: "New conversation" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".conversation .message").length === 0);
  await send("Plan a trip", 2);
  await waitForDoneReplies(2);
  const trip = page.locator(".sidebar li[data-conversation]", { hasText: "Plan a trip" });
  const tripId = (await trip.getAttribute("data-conversation")) as string;
  await page.locator(".conversation .message.assistant .bubble").nth(1).click();
  await send("By train");
  await waitForDoneReplies(3);

  // The open conversation is expanded: one entry per branch of the fork.
  const subchats = trip.locator(".subchat");
  await page.waitForFunction(() => document.querySelectorAll(".sidebar .subchat").length === 2);
  assert.equal(await trip.getAttribute("aria-expanded"), "true");
  assert.match(await subchats.nth(1).innerText(), /By train\s*3/);
  assert.match(await trip.locator(".subchat.current").innerText(), /By train/);
  await shot("sidebar-tree");

  // Clicking the other subchat moves the cursor to its last message.
  await subchats.nth(0).locator(".open").click();
  assert.match(await page.locator(".composer .target").innerText(), /Replying to reply/);
  assert.doesNotMatch(await page.locator(".context").innerText(), /By train/);
  assert.equal(await trip.locator(".subchat.current").count(), 1);
  assert.doesNotMatch(await trip.locator(".subchat.current").innerText(), /By train/);

  // The caret collapses and expands it again.
  await trip.getByTitle("Hide subchats").click();
  assert.equal(await trip.locator(".subchat").count(), 0);
  await trip.getByTitle("Show subchats").click();
  assert.equal(await trip.locator(".subchat").count(), 2);

  // From another conversation, a subchat of the trip opens it at that message.
  await page.getByRole("button", { name: "New conversation" }).click();
  await page.waitForFunction(() => document.querySelectorAll(".conversation .message").length === 0);
  await send("Unrelated", 0);
  await page.locator(".conversation .message.user").waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".sidebar .row.active").length === 1);
  assert.equal(await trip.locator(".subchat").count(), 2, "the trip stays expanded with a loaded tree");
  await trip.locator(".subchat", { hasText: "By train" }).locator(".open").click();
  await page.waitForFunction((id) => window.location.hash === `#${id}`, tripId);
  await page.locator(".conversation .message.selected", { hasText: "By train" }).waitFor();
  assert.match(await page.locator(".context").innerText(), /By train/);

  // A closed conversation loads its tree when expanded.
  const unrelated = page.locator(".sidebar li[data-conversation]", { hasText: "Unrelated" });
  assert.equal(await unrelated.getAttribute("aria-expanded"), "true");
  await unrelated.getByTitle("Hide subchats").click();
  await unrelated.getByTitle("Show subchats").click();
  assert.equal(await unrelated.locator(".subchat").count(), 0, "a thread with no fork has no subchats");
});
