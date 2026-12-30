// Temporary: the bench as it was and as it is, in Real and Simulado, for the eye to compare.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
const out = process.argv[2]; mkdirSync(out, { recursive: true });
const port = 4812;
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { env: { ...process.env, ELECTROWRIGHT_PORT: String(port), ELECTROWRIGHT_OPEN: '0', ELECTROWRIGHT_DATA_DIR: mkdtempSync(join(tmpdir(), 'kit-')) }, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((r) => server.stdout.on('data', (d) => String(d).includes('Saved in') && r()));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'] });
let wired = false;
for (const [name, width, height] of [['wide', 1440, 900], ['panel', 650, 900], ['phone', 390, 844]]) {
  const page = await browser.newPage({ viewport: { width, height }, hasTouch: width < 600, reducedMotion: 'reduce' });
  await page.addInitScript(() => { const real = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (cb) => real((t) => { cb(t); const gl = document.querySelector('canvas')?.getContext('webgl2'); gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4)); }); });
  await page.goto(`http://127.0.0.1:${port}/?test`);
  await page.waitForFunction(() => window.__stage?.ws, null, { timeout: 60000 });
  if (!wired) {
    wired = true;
    await page.evaluate(async () => {
      const call = (t, i) => __client.call(t, i);
      await call('clear_workspace');
      for (const kind of ['led', 'push-button', 'relay-2ch', 'potentiometer']) await call('add_part', { kind });
      for (const [from, to] of [['board1.D1', 'led1.A'], ['led1.K', 'board1.G_1'], ['board1.D2', 'btn1.1a'], ['btn1.2a', 'board1.G_2'], ['board1.D5', 'relay1.IN1'], ['board1.3V_1', 'relay1.VCC'], ['board1.G_3', 'relay1.GND'], ['board1.3V_2', 'pot1.2'], ['board1.G_4', 'pot1.1'], ['pot1.W', 'board1.A0']]) await call('connect', { from, to });
      await call('set_view', { view: 'top' }); await call('set_view', { view: 'iso' });
    });
  }
  const shot = async (what) => { await page.waitForTimeout(200); await page.evaluate(() => { __stage.settle(); __stage.settle(); }); await page.screenshot({ path: join(out, `${name}-${what}.jpg`), quality: 88, timeout: 30000 }); };
  await shot('real');
  await page.evaluate(() => { __stage.settle(); }); await shot('real2');
  await page.locator('.source').getByRole('button', { name: 'Simulado', exact: true }).click();
  await page.waitForFunction(() => window.__client.sim);
  await page.evaluate(async () => { await __client.call('set_input', { target: 'btn1', value: 1 }); await __client.call('set_input', { target: 'btn1', value: 0 }); });
  await shot('sim');
  await page.locator('.source').getByRole('button', { name: 'Real', exact: true }).click();
  await page.waitForFunction(() => !window.__client.sim);
  await page.close();
}
await browser.close(); server.kill();
