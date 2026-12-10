import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./src/rooms/room-schema.ts",
  out: "./drizzle/room-migrations",
});
