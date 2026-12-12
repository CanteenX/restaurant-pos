import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './control',
  workers: 1,
  preserveOutput: 'never',
  use: { baseURL: process.env.CONTROL_QA_WEB_URL ?? 'http://localhost:4172', launchOptions: { executablePath: process.env.CHROME_PATH } },
});