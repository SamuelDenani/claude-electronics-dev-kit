// The Replay mode on a real screen, with the invented days of scripts/invented-day.ts.
// node scripts/replay.mjs <data folder> <out folder>, after npm run build. CHROMIUM_PATH names the browser.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';

const [data, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const port = 4811;
const env = {
  ...process.env, ELECTROWRIGHT_PORT: String(port), ELECTROWRIGHT_OPEN: '0', ELECTROWRIGHT_DATA_DIR: data, ELECTROWRIGHT_FIRMWARE_DIR: join(data, 'firmware'),
};
const server = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((resolve) => server.stdout.on('data', (d) => String(d).includes('Saved in') && resolve()));
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) process.exitCode = 1; };

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'],
});
/** One page at a time: they starve each other under software rendering. */
async function at(name, width, height, steps, ratio = 1) {
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: ratio, hasTouch: width < 600, reducedMotion: 'reduce' });
  page.on('pageerror', (e) => check(`${name}: ${e.message}`, false));
  await page.addInitScript(() => {
    const real = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => real((time) => {
      callback(time);
      const gl = document.querySelector('canvas')?.getContext('webgl2');
      gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    });
  });
  await page.goto(`http://127.0.0.1:${port}/?test`);
  await page.waitForFunction(() => window.__stage?.ws, null, { timeout: 60_000 });
  const shot = async (what) => {
    await page.waitForTimeout(150);
    await page.evaluate(() => { __stage.settle(); __stage.settle(); });
    await page.screenshot({ path: join(out, `${name}-${what}.jpg`), quality: 88, timeout: 30_000 });
    // Nothing of the bar is cut by the window or lies under another panel.
    const clash = await page.evaluate(() => {
      const box = (el) => el.getBoundingClientRect();
      const bar = box(document.querySelector('.source'));
      const cut = [...document.querySelectorAll('.source, .source button, .source select, .source p, .source time, .track')].map(box)
        .some((r) => r.width && (r.left < -0.5 || r.right > innerWidth + 0.5 || r.left < bar.left - 1 || r.right > bar.right + 1));
      const over = [...document.querySelectorAll('.brand, .views, .side > [data-glass], .dock, .callout, .reading')]
        .filter((el) => { const r = box(el); return r.width && r.height && getComputedStyle(el).visibility !== 'hidden' && r.left < bar.right && r.right > bar.left && r.top < bar.bottom && r.bottom > bar.top; })
        .map((el) => el.className);
      const details = document.querySelector('.inspector.is-open');
      const under = details ? [...document.querySelectorAll('.callout')]
        .filter((el) => { const r = box(el); const d = box(details); return getComputedStyle(el).visibility !== 'hidden' && r.left < d.right && r.right > d.left && r.top < d.bottom && r.bottom > d.top; })
        .map(() => 'a balloon over the details') : [];
      return [cut && 'cut', ...over, ...under].filter(Boolean).join(', ');
    });
    check(`${name}, ${what}: nothing is cut or on top of something else${clash && ` (${clash})`}`, !clash);
  };
  await steps(page, shot);
  await page.close();
}

const bar = (page) => page.locator('.source');
const state = (page) => page.evaluate(() => __client.replay);
const until = (page, test) => page.waitForFunction(test, null, { timeout: 20_000 });
const press = (page, name) => bar(page).getByRole('button', { name, exact: true }).click();

try {
  await at('wide', 1440, 900, async (page, shot) => {
    await shot('real');
    await press(page, 'Replay');
    await until(page, () => window.__client.replay);
    check('the Replay button opens the newest day on the recorded version', (await state(page)).sameVersion && await bar(page).getByRole('button', { name: 'Replay' }).getAttribute('aria-pressed') === 'true');
    check('the same version gives no difference', (await state(page)).provenDifferences === 0);
    check('the screen says that the recording does not react', (await bar(page).innerText()).includes('não reage à decisão nova'));
    await shot('same');
    await page.getByLabel('Firmware').selectOption('porch-light-slow');
    await until(page, () => window.__client.replay?.firmware === 'porch-light-slow');
    const found = await state(page);
    check(`the broken version is caught (${found.provenDifferences})`, found.verdict === 'different' && found.at === found.differences.find((d) => d.proven).from);
    check('the pin shows both answers', (await page.locator('.reading.is-different').innerText()).replace(/\s+/g, ' ') === 'D1 1 gravado 0');
    await shot('different');
    await page.getByRole('button', { name: 'Próxima diferença' }).click();
    await until(page, () => window.__client.replay.at === window.__client.replay.differences[1].from);
    check('the next difference is one press away', true);
    // Dragged to the end, which is after the hole.
    const track = await page.locator('.track').boundingBox();
    await page.mouse.move(track.x + track.width / 2, track.y + track.height / 2);
    await page.mouse.down();
    await page.mouse.move(track.x + track.width - 10, track.y + track.height / 2, { steps: 4 });
    await page.mouse.up();
    await until(page, () => window.__client.replay.moment === 'unproven');
    check('dragging the line goes to a moment that proves nothing, and the pins say so', (await page.locator('.reading').first().innerText()).includes('?'));
    await shot('unproven');
    await page.getByLabel('Gravação', { exact: true }).selectOption({ index: 1 });
    await until(page, () => window.__client.replay.day === window.__client.replay.days[1].day);
    check('the day before opens from the bar', true);
    await shot('day-before');
    await press(page, 'Simulado');
    await until(page, () => window.__client.sim && !window.__client.replay);
    await press(page, 'Replay');
    await until(page, () => !window.__client.sim && window.__client.replay);
    await press(page, 'Real');
    await until(page, () => !window.__client.sim && !window.__client.replay);
    check('the three sources take turns', true);
  });
  for (const [name, width, height, ratio] of [['panel', 650, 900, 1.5], ['edge', 820, 760, 1], ['narrow', 940, 760, 1], ['phone', 390, 844, 2]]) {
    await at(name, width, height, async (page, shot) => {
      await press(page, 'Replay');
      await until(page, () => window.__client.replay);
      await page.getByLabel('Firmware').selectOption('porch-light-slow');
      await until(page, () => window.__client.replay?.firmware === 'porch-light-slow');
      await shot('different');
      await bar(page).locator('button.news').click();
      await page.locator('.replay').waitFor();
      await shot('details');
      await press(page, 'Real');
      await until(page, () => !window.__client.replay);
    }, ratio);
  }
} finally {
  await browser.close();
  server.kill();
}
