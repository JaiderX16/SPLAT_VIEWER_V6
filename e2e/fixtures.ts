import { test as base, expect, type Page } from '@playwright/test';

/** Escena .splat sintética: 32 bytes por splat (posición f32×3, escala f32×3, rgba, rotación). */
export function syntheticSplat(count = 20_000): Buffer {
  const buffer = Buffer.alloc(count * 32);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < count; i++) {
    const o = i * 32;
    const x = (random() - 0.5) * 4, z = (random() - 0.5) * 4, y = random() * 0.5;
    buffer.writeFloatLE(x, o); buffer.writeFloatLE(y, o + 4); buffer.writeFloatLE(z, o + 8);
    for (let k = 0; k < 3; k++) buffer.writeFloatLE(0.04, o + 12 + k * 4);
    buffer[o + 24] = 60 + Math.round(random() * 190); buffer[o + 25] = 120; buffer[o + 26] = 200; buffer[o + 27] = 255;
    buffer[o + 28] = 255; buffer[o + 29] = 128; buffer[o + 30] = 128; buffer[o + 31] = 128;
  }
  return buffer;
}

const SCENE_HOSTS = /huggingface\.co|hf\.co/;

type Scenes = {
  /** Cómo responden las descargas de escenas de demo: 'ok' (escena sintética), 'offline' o un código HTTP. */
  sceneResponse: { mode: 'ok' | 'offline' | number };
  /** Errores de página (excepciones sin capturar) durante la prueba. */
  pageErrors: string[];
};

export const test = base.extend<Scenes>({
  sceneResponse: async ({ page }, use) => {
    const response: Scenes['sceneResponse'] = { mode: 'ok' };
    const body = syntheticSplat();
    await page.route(SCENE_HOSTS, (route) => {
      if (response.mode === 'offline') return route.abort('failed');
      if (typeof response.mode === 'number') return route.fulfill({ status: response.mode, body: 'error' });
      return route.fulfill({ status: 200, body, headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length), 'access-control-allow-origin': '*' } });
    });
    await use(response);
  },
  pageErrors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await use(errors);
    expect(errors, 'sin excepciones sin capturar').toEqual([]);
  },
});

export { expect };

export const isMobile = (page: Page) => (page.viewportSize()?.width ?? 1280) < 768;

/** Muestra la lista de escenas: en escritorio ya está en la barra lateral; en móvil se abre la hoja. */
export async function openSceneList(page: Page) {
  if (isMobile(page)) await page.getByRole('button', { name: 'Buscar escenas', exact: true }).click();
  await expect(page.getByText('Taza', { exact: true })).toBeVisible();
}

export async function chooseScene(page: Page, name: string) {
  await openSceneList(page);
  await page.getByText(name, { exact: true }).click();
}

/** La píldora de rendimiento muestra los splats activos ("20K") cuando hay escena en pantalla. */
export const splatCounter = (page: Page) => page.getByRole('img', { name: /^\d+(\.\d+)?K splats activos$/ });
export async function expectSceneLoaded(page: Page) {
  await expect(splatCounter(page)).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
}
