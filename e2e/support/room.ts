import { type Browser, type BrowserContext, type Locator, type Page, expect } from "@playwright/test";

export const ROOM_PATH = /\/room\/([A-Za-z0-9_-]{10})$/;

/** One participant: an isolated browser context, like a separate person on a separate device. */
export interface Client {
  readonly name: string;
  readonly context: BrowserContext;
  readonly page: Page;
  /** Every WebSocket frame this page received from the Realtime Worker, in arrival order. */
  readonly receivedFrames: string[];
}

export async function newClient(browser: Browser, name: string): Promise<Client> {
  const context = await browser.newContext();
  const page = await context.newPage();
  const receivedFrames: string[] = [];
  page.on("websocket", (socket) => {
    socket.on("framereceived", ({ payload }) => {
      receivedFrames.push(typeof payload === "string" ? payload : payload.toString("utf8"));
    });
  });
  return { name, context, page, receivedFrames };
}

/**
 * Waits until React has hydrated the element. Server-rendered forms are visible before hydration,
 * and submitting one earlier would fall back to a native GET submission.
 */
export async function waitForHydration(locator: Locator): Promise<void> {
  await expect
    .poll(() => locator.evaluate((element) => Object.keys(element).some((key) => key.startsWith("__reactProps$"))))
    .toBe(true);
}

export function roomCodeOf(page: Page): string {
  const match = ROOM_PATH.exec(new URL(page.url()).pathname);
  if (!match?.[1]) throw new Error(`Not on a room page: ${page.url()}`);
  return match[1];
}

export async function expectConnected(page: Page): Promise<void> {
  await expect(page.getByTestId("connection-status")).toHaveText("Connected");
}

/** Creates a room from the home page and returns its code once the creator is connected. */
export async function createRoom(client: Client, options: { password?: string } = {}): Promise<string> {
  const { page } = client;
  await page.goto("/");
  const form = page.getByRole("form", { name: "Create a room" });
  await waitForHydration(form);
  await form.getByLabel("Your display name").fill(client.name);
  if (options.password !== undefined) {
    await form.getByLabel("Require a password to join").check();
    await form.getByLabel("Room password").fill(options.password);
  }
  await form.getByRole("button", { name: "Create room" }).click();
  await page.waitForURL(ROOM_PATH);
  await expectConnected(page);
  return roomCodeOf(page);
}

/** Submits the room page's join form. The caller asserts the outcome. */
export async function submitJoin(client: Client, password?: string): Promise<void> {
  const form = client.page.getByRole("form", { name: "Join room" });
  await form.getByLabel("Your display name").fill(client.name);
  if (password !== undefined) await form.getByLabel("Room password").fill(password);
  await form.getByRole("button", { name: "Join room" }).click();
}

export async function joinByLink(client: Client, roomUrl: string): Promise<void> {
  await client.page.goto(roomUrl);
  await submitJoin(client);
  await expectConnected(client.page);
}

/** Joins through the home page's "Join a room" form, typing only the room code. */
export async function joinByCode(client: Client, roomCode: string): Promise<void> {
  const { page } = client;
  await page.goto("/");
  const form = page.getByRole("form", { name: "Join a room" });
  await waitForHydration(form);
  await form.getByLabel("Room code or link").fill(roomCode);
  await form.getByRole("button", { name: "Join room" }).click();
  await page.waitForURL(ROOM_PATH);
  expect(roomCodeOf(page)).toBe(roomCode);
  await submitJoin(client);
  await expectConnected(page);
}

export function participantRow(page: Page, name: string): Locator {
  return page.locator(`[data-testid="participant"][data-participant-name="${name}"]`);
}

/** Asserts the exact participant list a page shows, in any order. */
export async function expectParticipants(page: Page, names: readonly string[]): Promise<void> {
  await expect(page.getByTestId("participant")).toHaveCount(names.length);
  for (const name of names) await expect(participantRow(page, name)).toBeVisible();
}

export async function startRound(client: Client, title: string): Promise<void> {
  const form = client.page.getByRole("form", { name: "Start a round" });
  await form.getByLabel("Story or topic (optional)").fill(title);
  await form.getByRole("button", { name: /^Start (next )?round$/ }).click();
}

export function card(page: Page, value: string): Locator {
  return page.getByRole("group", { name: "Estimation cards" }).getByRole("button", { name: value, exact: true });
}

/** Votes and waits until the server has recorded it (the voted indicator comes from the server). */
export async function vote(client: Client, value: string): Promise<void> {
  await card(client.page, value).click();
  await expect(card(client.page, value)).toHaveAttribute("aria-pressed", "true");
  await expect(participantRow(client.page, client.name)).toContainText("✓ Voted");
}

export async function reveal(client: Client): Promise<void> {
  await client.page.getByRole("button", { name: "Reveal cards" }).click();
}

/** The revealed cards as sorted `name=value` pairs; an empty card is `name=—`. */
export async function revealedCards(page: Page): Promise<string[]> {
  const cards = await page.getByTestId("revealed-card").evaluateAll((items) =>
    items.map((item) => {
      const [value, name] = Array.from(item.children, (child) => child.textContent?.trim() ?? "");
      return `${(name ?? "").replace(/ \(you\)$/u, "")}=${value ?? ""}`;
    }),
  );
  return cards.sort();
}

/** The Votes/Min/Median/Max summary shown with revealed results. */
export async function revealedSummary(page: Page): Promise<string> {
  return page.getByTestId("revealed-results").locator("dl").innerText();
}
