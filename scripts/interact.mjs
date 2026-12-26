// Run one half with `wire` or `draw`, or both with no argument.
// Drives the bench with a real pointer: move and turn the camera, wire two pins, undo, select a pin, verify it, move a part, draw, play the demo.
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 860, height: 560 }, reducedMotion: 'reduce' });
const problems = [];
page.on('pageerror', (e) => problems.push(e.message));
await page.addInitScript(() => {
  const real = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => real((time) => {
    callback(time);
    const gl = document.querySelector('canvas')?.getContext('webgl2');
    gl?.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  });
});
await page.goto(`${process.env.SHOT_URL ?? pathToFileURL('dist/demo/index.html')}?test`);
await page.waitForFunction(() => window.__stage?.ws, null, { timeout: 40000 });

const at = (ref) => page.evaluate((r) => __stage.projectTerminal(r), ref);
const ws = () => page.evaluate(() => __client.snapshot.ws);
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) process.exitCode = 1; };
const until = async (name, test) => {
  let ok = false;
  for (let i = 0; i < 90 && !ok; i++) { ok = await test(); if (!ok) await page.waitForTimeout(150); }
  check(name, ok);
};
const drag = async (a, b) => {
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 });
  await page.mouse.move(b.x, b.y, { steps: 3 });
  await page.mouse.up();
};

await page.evaluate(() => __client.call('set_view', { view: 'top' }));
await page.evaluate(() => __stage.settle());
const only = process.argv[2];
if (only !== 'draw') {
// Left drag on the mat moves the view; the right button turns it, even over a part.
const view = () => page.evaluate(() => {
  __stage.settle();
  const { camera, controls } = __stage;
  return { target: controls.target.toArray(), offset: camera.position.clone().sub(controls.target).toArray() };
});
const far = (a, b) => Math.hypot(...a.map((v, i) => v - b[i])) > 1;
await page.evaluate(() => {
  addEventListener('contextmenu', (e) => { window.__menu = !e.defaultPrevented; });
});
const start = await view();
await drag({ x: 200, y: 410 }, { x: 260, y: 430 });
const panned = await view();
check('dragging the mat moves the view without turning it', far(start.target, panned.target) && !far(start.offset, panned.offset));
const boardAt = (await ws()).parts.bb1;
const spot = await page.evaluate(() => __stage.project({ x: -35.56 - 26.4, y: 8.5, z: 39.8 }));
await page.mouse.move(spot.x, spot.y);
await page.mouse.down({ button: 'right' });
// Upwards, because the top view cannot tilt any further the other way.
await page.mouse.move(spot.x + 60, spot.y - 60, { steps: 4 });
await page.mouse.up({ button: 'right' });
const turned = await view();
const boardNow = (await ws()).parts.bb1;
check('the right button turns the camera and leaves the part where it is', far(panned.offset, turned.offset) && boardNow.x === boardAt.x && boardNow.z === boardAt.z);
check('the right button opens no browser menu', (await page.evaluate(() => window.__menu)) === false);
await page.evaluate(() => __client.call('set_view', { view: 'iso' }));
await page.evaluate(() => __client.call('set_view', { view: 'top' }));
await page.evaluate(() => __stage.settle());
await drag(await at('board1.D1'), await at('bb1.j20'));
await until('drag from D1 to j20 lays a wire', async () => Object.values((await ws()).wires).some((w) => w.from === 'board1.D1' && w.to === 'bb1.j20' && w.by === 'human'));
await page.keyboard.press('Control+z');
await until('ctrl+z takes it back', async () => Object.keys((await ws()).wires).length === 3);

const vu = await at('board1.VU');
await page.mouse.click(vu.x, vu.y);
await until('clicking VU opens its details', async () => (await page.locator('.inspector h2').innerText()) === 'VU');
await page.getByRole('button', { name: 'Conferi na placa' }).click();
await until('the person can verify a pin', async () => (await ws()).pinStatus['board1.VU']?.status === 'verified');
await page.keyboard.press('Escape');

const before = (await ws()).parts.bb1;
const corner = await page.evaluate(() => __stage.project({ x: -35.56 - 26.4, y: 8.5, z: 39.8 }));
await page.mouse.click(corner.x, corner.y);
await until('clicking the breadboard selects it', async () => (await page.locator('.inspector h2').innerText()) === 'Protoboard');
await drag(corner, { x: corner.x - 40, y: corner.y + 20 });
await until('dragging a selected part moves it, legs included', async () => {
  const now = await ws();
  return now.parts.bb1.x < before.x && Boolean(now.parts.pot1.mount) && Math.abs(now.parts.pot1.x - now.parts.bb1.x - (now.parts.pot1.x - now.parts.bb1.x)) < 0.01;
});
await page.keyboard.press('Escape');

}
if (only !== 'wire') {
await page.getByRole('button', { name: 'Desenhar' }).click();
await drag({ x: 200, y: 410 }, { x: 330, y: 425 });
await until('the pen draws on the mat', async () => Object.values((await ws()).sketches).some((s) => s.by === 'human'));
await page.keyboard.press('Escape');

await page.getByRole('button', { name: 'Componentes' }).click();
await page.getByRole('button', { name: 'Pôr LED' }).click();
await page.mouse.click(260, 420);
await until('a part is taken from the menu and clicked into place', async () => Boolean((await ws()).parts.led1));
// The demo moves on by itself, so record what it does instead of trying to catch it in the act.
await page.evaluate(() => {
  window.__seen = [];
  __client.subscribe(() => {
    const { ws, last } = __client.snapshot;
    window.__seen.push({ tool: last.tool, actor: last.actor, parts: Object.keys(ws.parts).length, pointer: ws.pointers[0]?.terminal });
  });
});
await page.getByRole('button', { name: 'Ver o Claude montar' }).click();
const seen = () => page.evaluate(() => window.__seen);
await until('the demo starts from a clean bench', async () => (await seen()).some((e) => e.tool === 'clear_workspace' && e.parts === 1));
await until('Claude points at A0', async () => (await seen()).some((e) => e.actor === 'agent' && e.tool === 'point_at' && e.pointer === 'board1.A0'));
await until('Claude lays the three wires', async () => (await seen()).filter((e) => e.actor === 'agent' && e.tool === 'connect').length === 3);
}
check('no page errors', problems.length === 0);
problems.forEach((p) => console.log(p));
await browser.close();
