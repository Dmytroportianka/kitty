import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60_000,
  use: {
    baseURL: "http://localhost:3000",
    video: process.env.E2E_VIDEO === "on" ? "on" : "retain-on-failure",
  },
  webServer: {
    command: "bun src/server.ts",
    url: "http://localhost:3000/",
    reuseExistingServer: true,
    timeout: 30_000,
  },
});
