import { test, expect, openSceneList, chooseScene, expectSceneLoaded, isMobile, syntheticSplat } from './fixtures';

test.beforeEach(async ({ page, sceneResponse, pageErrors }) => {
  void sceneResponse;
  void pageErrors;
  await page.goto('/');
});

test('abre sin errores, con título y sin scroll horizontal', async ({ page }) => {
  await expect(page).toHaveTitle(/MemorIA/);
  await expect(page.getByRole('button', { name: 'Mostrar herramientas' }).or(page.getByRole('button', { name: 'Cerrar herramientas' }))).toBeVisible();
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
});

test('carga una escena de demo', async ({ page }) => {
  await chooseScene(page, 'Taza');
  await expectSceneLoaded(page);
});

test('cambia de escena', async ({ page }) => {
  await chooseScene(page, 'Taza');
  await expectSceneLoaded(page);
  await chooseScene(page, 'Torre');
  await expectSceneLoaded(page);
});

test('la búsqueda filtra y avisa cuando no hay resultados', async ({ page }) => {
  await openSceneList(page);
  const search = page.getByRole('searchbox').or(page.getByPlaceholder('Buscar escenas…')).first();
  await search.fill('taza');
  await expect(page.getByText('Taza', { exact: true })).toBeVisible();
  await expect(page.getByText('Torre', { exact: true })).toHaveCount(0);
  await search.fill('no-existe-esta-escena');
  await expect(page.getByText('Ninguna escena coincide')).toBeVisible();
});

test('sin conexión muestra el error y Reintentar carga la escena', async ({ page, sceneResponse }) => {
  sceneResponse.mode = 'offline';
  await chooseScene(page, 'Taza');
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('No se pudo descargar la escena');
  sceneResponse.mode = 'ok';
  await alert.getByRole('button', { name: 'Reintentar' }).click();
  await expectSceneLoaded(page);
});

test('una escena que ya no existe (404) lo dice', async ({ page, sceneResponse }) => {
  sceneResponse.mode = 404;
  await chooseScene(page, 'Torre');
  await expect(page.getByRole('alert')).toContainText('error 404');
});

test('carga un archivo .splat local', async ({ page }) => {
  if (isMobile(page)) {
    await page.getByRole('button', { name: 'Buscar escenas', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Cargar escena' }).click();
  await page.locator('input[type=file]').first().setInputFiles({ name: 'prueba.splat', mimeType: 'application/octet-stream', buffer: syntheticSplat() });
  await expectSceneLoaded(page);
});

test('las herramientas cambian el tema', async ({ page }) => {
  const open = page.getByRole('button', { name: 'Mostrar herramientas' });
  if (await open.isVisible()) await open.click();
  const wasDark = await page.evaluate(() => document.documentElement.classList.contains('dark'));
  await page.getByRole('button', { name: wasDark ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro' }).click();
  await expect.poll(() => page.evaluate(() => document.documentElement.classList.contains('dark'))).toBe(!wasDark);
});

test('el foco del teclado se ve', async ({ page }) => {
  test.skip(isMobile(page), 'sin teclado en móvil');
  await page.keyboard.press('Tab');
  const outline = await page.evaluate(() => {
    const style = getComputedStyle(document.activeElement as Element);
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) };
  });
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBeGreaterThanOrEqual(2);
});

for (const size of [null, { width: 320, height: 568 }, { width: 375, height: 667 }, { width: 568, height: 320 }]) {
  const name = size ? `${size.width}×${size.height}` : 'el tamaño del móvil';
  test(`los botones táctiles miden al menos 44×44 px (${name})`, async ({ page }) => {
    test.skip(!isMobile(page), 'solo en móvil');
    if (size) {
      await page.setViewportSize(size);
      await page.reload();
    }
    const open = page.getByRole('button', { name: 'Mostrar herramientas' });
    if (await open.isVisible()) await open.click();
    await page.waitForTimeout(500); // el panel termina de abrirse
    const small = await page.evaluate(() => [...document.querySelectorAll('button, [role=button]')]
      .map((el) => ({ label: el.getAttribute('aria-label') || el.textContent?.trim(), box: el.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && box.height > 0 && (box.width < 44 || box.height < 44))
      .map(({ label, box }) => `${label} ${Math.round(box.width)}×${Math.round(box.height)}`));
    expect(small).toEqual([]);
  });
}

test('cambiar de escena a mitad de una descarga no muestra errores', async ({ page }) => {
  // Torre tarda en llegar: se elige Taza mientras tanto.
  await page.route(/Torre/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    await route.fallback().catch(() => {});
  });
  await chooseScene(page, 'Torre');
  await chooseScene(page, 'Taza');
  await expectSceneLoaded(page);
  await page.waitForTimeout(4000); // la descarga de Torre termina o se cancela
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('con WebGPU la escena se ve, aunque la GPU falle y haya que pasar a WebGL @webgpu', async ({ page }) => {
  // Del tamaño de Taza: con pocos splats SwiftShader no pierde el dispositivo y el cambio a WebGL no se prueba.
  const body = syntheticSplat(190_000);
  await page.route(/Taza/, (route) => route.fulfill({ status: 200, body, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' } }));
  await chooseScene(page, 'Taza');
  await expectSceneLoaded(page);
  await page.waitForTimeout(3000); // un fallo de la GPU llega con los primeros fotogramas
  await expectSceneLoaded(page);
});

test.describe('movimiento', () => {
  const sceneStill = async (page: import('@playwright/test').Page) => {
    await chooseScene(page, 'Taza');
    await expectSceneLoaded(page);
    await page.waitForTimeout(6000); // pasada la entrada de la cámara
    // Solo la escena: los paneles de cristal (el contador de FPS cambia) quedan tapados.
    const shot = () => page.screenshot({ mask: [page.locator('.lg-glass')], animations: 'disabled' });
    const before = await shot();
    await page.waitForTimeout(1500);
    return before.equals(await shot());
  };

  test('sin preferencia, la cámara gira sola', async ({ page }) => {
    expect(await sceneStill(page)).toBe(false);
  });

  test('con movimiento reducido, la cámara se queda quieta', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.reload();
    expect(await sceneStill(page)).toBe(true);
  });
});
