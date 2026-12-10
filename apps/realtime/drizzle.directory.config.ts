import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "sqlite",
  driver: "durable-sqlite",
  schema: "./src/directory/directory-schema.ts",
  out: "./drizzle/directory-migrations",
});
