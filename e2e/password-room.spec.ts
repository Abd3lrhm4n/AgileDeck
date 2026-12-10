import { expect, test } from "@playwright/test";
import { WEB_URL } from "./support/environment";
import { type Client, createRoom, expectConnected, expectParticipants, newClient, submitJoin } from "./support/room";

const clients: Client[] = [];

test.afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.context.close()));
});

test("3. a password-protected room admits only participants who know the password", async ({ browser }) => {
  const owner = await newClient(browser, "Priya");
  const guest = await newClient(browser, "Quinn");
  clients.push(owner, guest);

  const roomCode = await createRoom(owner, { password: "correct horse battery" });
  await expect(owner.page.getByText("Password protected")).toBeVisible();

  await guest.page.goto(`/room/${roomCode}`);
  const form = guest.page.getByRole("form", { name: "Join room" });
  await expect(form.getByLabel("Room password")).toHaveCount(0);

  await test.step("joining without a password asks for one", async () => {
    await submitJoin(guest);
    await expect(form.getByLabel("Room password")).toBeVisible();
    await expect(form.getByRole("alert")).toHaveCount(0);
    await expectParticipants(owner.page, ["Priya"]);
  });

  await test.step("a wrong password is rejected", async () => {
    await form.getByLabel("Room password").fill("wrong password");
    await form.getByRole("button", { name: "Join room" }).click();
    await expect(form.getByRole("alert")).toHaveText("That password is not correct.");
    await expectParticipants(owner.page, ["Priya"]);
  });

  await test.step("the correct password lets the guest in", async () => {
    await form.getByLabel("Room password").fill("correct horse battery");
    await form.getByRole("button", { name: "Join room" }).click();
    await expectConnected(guest.page);
    await expect(guest.page.getByText("Password protected")).toBeVisible();
    for (const { page } of [owner, guest]) await expectParticipants(page, ["Priya", "Quinn"]);
    // Neither the password nor the reconnect credential ever appears in the URL.
    expect(guest.page.url()).toBe(`${WEB_URL}/room/${roomCode}`);
  });
});
