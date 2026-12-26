// Screenshots of the demo build: node scripts/shot.mjs <out-dir> [name:WxH[:ratio]:script ...]
import { mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const [out = 'shots', ...jobs] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const launch = () => chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'],
});
const shoot = async (job) => {
  const browser = await launch();
  const [name, size, ratio, ...rest] = job.split(':');
  const [width, height] = size.split('x').map(Number);
  const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: Number(ratio), hasTouch: width < 700, reducedMotion: 'reduce' });
  // Software rendering queues frames faster than it draws them. Reading a pixel back after each one keeps the queue empty.
  await page.addInitScript(() => {
    const real = window.requestAnimationFrame.bind(window);
    window.requestAnimationFrame = (callback) => real((time) => {
      callback(time);
      const gl = document.querySelector('canvas')?.getContext('webgl2');
      gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    });
  });
  page.on('console', (m) => ['error', 'warning'].includes(m.type()) && !m.text().includes('ReadPixels') && console.log(name, m.type(), m.text().slice(0, 400)));
  page.on('pageerror', (e) => console.log(name, 'pageerror', e.message));
  await page.goto(`${process.env.SHOT_URL ?? pathToFileURL('dist/demo/index.html')}?test`);
  await page.waitForFunction(() => window.__stage?.ws, null, { timeout: 50000 });
  if (rest.length) await page.evaluate(`(async () => { const call = (t, i) => __client.call(t, i, 'agent'); ${rest.join(':')} })()`);
  await page.waitForTimeout(200);
  await page.evaluate(() => { 
    __stage.settle();
    __stage.settle();
  });
  await page.screenshot({ timeout: 15000, path: `${out}/${name}.png` });
  console.log(name, 'ok');
  await browser.close();
};
// One browser per picture, two at a time: pages that share one starve each other under software rendering.
await Promise.all([0, 1].map(async (lane) => {
  for (let i = lane; i < jobs.length; i += 2) await shoot(jobs[i]);
}));
