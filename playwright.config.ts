import { defineConfig, devices } from '@playwright/test';

// E2E del visor sobre el build de producción (vite preview). Las escenas de demo se sirven con una
// escena sintética (e2e/fixtures.ts), así que las pruebas no dependen de la red ni de Hugging Face.
const PORT = 4173;

// Sin GPU (CI, contenedores) WebGPU no arranca y el visor usa WebGL: SwiftShader lo dibuja por software.
const launchOptions = { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] };

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 20_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'escritorio', grepInvert: /@webgpu/, use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions } },
    { name: 'movil', grepInvert: /@webgpu/, use: { ...devices['Pixel 7'], launchOptions } },
    // WebGPU on SwiftShader: with a real GPU the scene draws with WebGPU; here the device is usually lost and the
    // viewer must move the scene to WebGL by itself.
    {
      name: 'escritorio-webgpu',
      grep: /@webgpu/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions: { args: [...launchOptions.args, '--enable-unsafe-webgpu'] } },
    },
  ],
  webServer: {
    command: `npm run build && npx vite preview --port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}`,
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
});
