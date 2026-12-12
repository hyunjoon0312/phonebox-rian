const { defineConfig } = require('@playwright/test');

module.exports = defineConfig({
  testDir: __dirname,
  testMatch: 'rian-orca.spec.js',
  timeout: 15000,
  fullyParallel: true,
  reporter: 'list',
  use: { browserName: 'chromium', trace: 'retain-on-failure' },
});
