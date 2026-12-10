import { expect, test } from "@playwright/test";
import { WEB_URL } from "./support/environment";
import {
  type Client,
  card,
  createRoom,
  expectConnected,
  expectParticipants,
  joinByCode,
  joinByLink,
  newClient,
  participantRow,
  reveal,
  revealedCards,
  revealedSummary,
  startRound,
  vote,
} from "./support/room";

const clients: Client[] = [];

test.afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.context.close()));
});

interface SessionReady {
  participantId: string;
  resumed: boolean;
  reconnectToken?: string;
}

function sessionReadyEvents(frames: readonly string[]): SessionReady[] {
  return frames
    .map((frame) => JSON.parse(frame) as { type?: string; payload?: unknown })
    .filter((event) => event.type === "session.ready")
    .map((event) => event.payload as SessionReady);
}

test("a team estimates together in real time", async ({ browser }) => {
  const alice = await newClient(browser, "Alice");
  const bob = await newClient(browser, "Bob");
  const carol = await newClient(browser, "Carol");
  const dave = await newClient(browser, "Dave");
  const erin = await newClient(browser, "Erin");
  clients.push(alice, bob, carol, dave, erin);

  let roomCode = "";
  let inviteUrl = "";

  await test.step("1. Alice creates an unprotected room", async () => {
    roomCode = await createRoom(alice);
    await expect(alice.page.getByRole("heading", { name: "No round in progress" })).toBeVisible();
    await expect(alice.page.getByText("Password protected")).toHaveCount(0);
    await expectParticipants(alice.page, ["Alice"]);
    inviteUrl = await alice.page.getByLabel("Invite link").inputValue();
    expect(inviteUrl).toBe(`${WEB_URL}/room/${roomCode}`);
  });

  await test.step("2. Bob joins with the shared link and Carol with the room code", async () => {
    await joinByLink(bob, inviteUrl);
    await joinByCode(carol, roomCode);
    for (const { page } of [alice, bob, carol]) await expectParticipants(page, ["Alice", "Bob", "Carol"]);
  });

  await test.step("4. Bob, who did not create the room, starts a round", async () => {
    await startRound(bob, "Checkout redesign");
    for (const { page } of [alice, bob, carol]) {
      await expect(page.getByRole("heading", { name: "Round 1 · Voting" })).toBeVisible();
      await expect(page.getByTestId("round-title")).toHaveText("Checkout redesign");
      await expect(page.getByTestId("vote-progress")).toHaveText("0 of 3 voted");
    }
  });

  await test.step("5–6. Each vote updates every client's voted indicators", async () => {
    await vote(alice, "13");
    for (const { page } of [alice, bob, carol]) {
      await expect(page.getByTestId("vote-progress")).toHaveText("1 of 3 voted");
      await expect(participantRow(page, "Alice")).toContainText("✓ Voted");
      await expect(participantRow(page, "Bob")).toContainText("Not voted");
      await expect(participantRow(page, "Carol")).toContainText("Not voted");
    }

    await vote(bob, "8");
    for (const { page } of [alice, bob, carol]) {
      await expect(page.getByTestId("vote-progress")).toHaveText("2 of 3 voted");
      await expect(participantRow(page, "Bob")).toContainText("✓ Voted");
      await expect(participantRow(page, "Carol")).toContainText("Not voted");
    }
  });

  await test.step("8. Dave joins while voting is in progress and votes in that round", async () => {
    await joinByLink(dave, inviteUrl);
    await expect(dave.page.getByRole("heading", { name: "Round 1 · Voting" })).toBeVisible();
    for (const { page } of [alice, bob, carol, dave]) {
      await expectParticipants(page, ["Alice", "Bob", "Carol", "Dave"]);
      await expect(page.getByTestId("vote-progress")).toHaveText("2 of 4 voted");
      await expect(participantRow(page, "Dave")).toContainText("Not voted");
    }
    await expect(participantRow(dave.page, "Alice")).toContainText("✓ Voted");

    await vote(dave, "5");
    await vote(carol, "13");
  });

  await test.step("6. Everyone has voted, yet no client has seen a single card value", async () => {
    for (const { page } of [alice, bob, carol, dave]) {
      await expect(page.getByTestId("vote-progress")).toHaveText("4 of 4 voted");
      for (const name of ["Alice", "Bob", "Carol", "Dave"]) {
        await expect(participantRow(page, name)).toContainText("✓ Voted");
      }
      await expect(page.getByRole("list", { name: "Participants" })).not.toContainText(/\d/u);
      await expect(page.getByTestId("revealed-card")).toHaveCount(0);
    }
    // Not just hidden in the UI: no vote value has been sent to any browser before the reveal.
    for (const client of [alice, bob, carol, dave]) {
      expect(client.receivedFrames.filter((frame) => frame.includes('"value"'))).toEqual([]);
    }
  });

  await test.step("7. Carol, who did not create the room, reveals; every client gets the same results", async () => {
    await reveal(carol);
    const expected = ["Alice=13", "Bob=8", "Carol=13", "Dave=5"];
    const summaries = new Set<string>();
    for (const { page } of [alice, bob, carol, dave]) {
      await expect(page.getByRole("heading", { name: "Round 1 · Results" })).toBeVisible();
      await expect.poll(() => revealedCards(page)).toEqual(expected);
      await expect(participantRow(page, "Bob")).toContainText("8");
      summaries.add(await revealedSummary(page));
    }
    expect(summaries.size).toBe(1);
    await expect(carol.page.getByTestId("revealed-results").locator("dl")).toHaveText(
      /Votes\s*4 \/ 4\s*Min\s*5\s*Median\s*10\.5\s*Max\s*13/u,
    );
  });

  await test.step("9. Erin joins after the reveal and appears with an empty card", async () => {
    await joinByCode(erin, roomCode);
    const expected = ["Alice=13", "Bob=8", "Carol=13", "Dave=5", "Erin=—"];
    for (const { page } of [alice, bob, carol, dave, erin]) {
      await expectParticipants(page, ["Alice", "Bob", "Carol", "Dave", "Erin"]);
      await expect(page.getByRole("heading", { name: "Round 1 · Results" })).toBeVisible();
      await expect.poll(() => revealedCards(page)).toEqual(expected);
      await expect(participantRow(page, "Erin")).toContainText("—");
    }
  });

  const remaining = [bob, carol, dave, erin];

  await test.step("10. Alice closes her browser and the room carries on without its creator", async () => {
    await alice.context.close();
    for (const { page } of remaining) await expect(participantRow(page, "Alice")).toContainText("offline");

    await startRound(bob, "Payment retries");
    for (const { page } of remaining) {
      await expect(page.getByRole("heading", { name: "Round 2 · Voting" })).toBeVisible();
      await expect(page.getByTestId("round-title")).toHaveText("Payment retries");
      // Disconnected participants stay on the roster until they explicitly leave.
      await expect(page.getByTestId("vote-progress")).toHaveText("0 of 5 voted");
    }
    await vote(carol, "3");
    await vote(erin, "5");
    await vote(bob, "8");
  });

  await test.step("11. Bob refreshes and resumes his session with the same credential", async () => {
    const sessionKey = `scrum-poker:session:${roomCode}`;
    const readStoredSession = () => bob.page.evaluate((key) => sessionStorage.getItem(key), sessionKey);
    const stored = await readStoredSession();
    expect(stored).not.toBeNull();
    const { participantId } = JSON.parse(stored ?? "{}") as { participantId: string };
    const framesBeforeReload = bob.receivedFrames.length;

    await bob.page.reload();
    await expectConnected(bob.page);

    expect(await readStoredSession()).toBe(stored);
    const ready = sessionReadyEvents(bob.receivedFrames.slice(framesBeforeReload));
    expect(ready.length).toBeGreaterThan(0);
    for (const event of ready) {
      expect(event).toEqual({ participantId, resumed: true });
    }
    await expect(participantRow(bob.page, "Bob")).toContainText("(you)");
    await expect(card(bob.page, "8")).toHaveAttribute("aria-pressed", "true");
    for (const { page } of remaining) {
      await expectParticipants(page, ["Alice", "Bob", "Carol", "Dave", "Erin"]);
      await expect(page.getByTestId("vote-progress")).toHaveText("3 of 5 voted");
    }
  });

  await test.step("the round completes normally after the creator left and Bob resumed", async () => {
    await vote(dave, "5");
    await reveal(dave);
    const expected = ["Alice=—", "Bob=8", "Carol=3", "Dave=5", "Erin=5"];
    for (const { page } of remaining) {
      await expect(page.getByRole("heading", { name: "Round 2 · Results" })).toBeVisible();
      await expect.poll(() => revealedCards(page)).toEqual(expected);
    }
  });
});
