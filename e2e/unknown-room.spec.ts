import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { REMOTE_WEB_URL, ROOM_DURABLE_OBJECT_STATE_DIR } from "./support/environment";
import { type Client, createRoom, newClient, submitJoin } from "./support/room";

const clients: Client[] = [];

test.afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.context.close()));
});

/** Number of Room Durable Object instances that Wrangler has persisted locally. */
function roomDurableObjectCount(): number {
  if (!existsSync(ROOM_DURABLE_OBJECT_STATE_DIR)) return 0;
  return readdirSync(ROOM_DURABLE_OBJECT_STATE_DIR).filter(
    (file) => file.endsWith(".sqlite") && file !== "metadata.sqlite",
  ).length;
}

function randomRoomCode(): string {
  return randomBytes(16).toString("base64url").slice(0, 10);
}

test("12. an unknown room code shows the room as unavailable and creates no Room Durable Object", async ({
  browser,
}) => {
  // Durable Object instances can only be counted in the local Wrangler state of the e2e worker.
  const inspectsDurableObjects = REMOTE_WEB_URL === undefined;
  if (!inspectsDurableObjects) {
    test.info().annotations.push({
      type: "note",
      description: "Room Durable Object count is only asserted against the local e2e Realtime Worker.",
    });
  }

  const visitor = await newClient(browser, "Victor");
  clients.push(visitor);

  if (inspectsDurableObjects) {
    await test.step("control: creating a room persists exactly one new Room Durable Object", async () => {
      const owner = await newClient(browser, "Uma");
      clients.push(owner);
      const before = roomDurableObjectCount();
      await createRoom(owner);
      await expect.poll(roomDurableObjectCount).toBe(before + 1);
    });
  }

  await test.step("joining an unknown code is refused without creating a room", async () => {
    const before = inspectsDurableObjects ? roomDurableObjectCount() : 0;
    await visitor.page.goto(`/room/${randomRoomCode()}`);
    await submitJoin(visitor);
    await expect(visitor.page.getByRole("heading", { name: "Room unavailable" })).toBeVisible();
    await expect(visitor.page.getByRole("link", { name: "Create a new room" })).toBeVisible();
    if (inspectsDurableObjects) expect(roomDurableObjectCount()).toBe(before);
  });
});
