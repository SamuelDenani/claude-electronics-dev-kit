// End to end with the real server: a browser on one side, an MCP client on the other, one bench between them.
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { chromium } from 'playwright';

const port = 4810;
const base = `http://127.0.0.1:${port}`;
const out = process.argv[2];
const env = { ...process.env, ELECTRONICS_KIT_PORT: String(port), ELECTRONICS_KIT_OPEN: '0', ELECTRONICS_KIT_DATA_DIR: mkdtempSync(join(tmpdir(), 'kit-')) };
const boot = async () => {
  const child = spawn(process.execPath, ['--import', 'tsx', 'src/server/index.ts'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve) => child.stdout.on('data', (d) => String(d).includes('Saved in') && resolve()));
  return child;
};
const check = (name, ok) => { console.log(ok ? 'ok  ' : 'FAIL', name); if (!ok) process.exitCode = 1; };
let server = await boot();
const connect = async () => {
  const client = new Client({ name: 'live-check', version: '0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(`${base}/mcp`)));
  return client;
};
let mcp = await connect();
const use = async (name, args = {}) => mcp.callTool({ name, arguments: args });

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--no-sandbox'],
});
const page = await browser.newPage({ viewport: { width: 1200, height: 720 }, reducedMotion: 'reduce' });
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
await page.goto(`${base}/?test`);
await page.waitForFunction(() => window.__stage?.ws, null, { timeout: 40000 });
check('the page says the server is up', (await page.locator('.brand p').innerText()) === 'Servidor ligado');

await use('point_at', { targets: [{ terminal: 'board1.D4', message: 'LED da placa' }] });
await page.locator('.callout', { hasText: 'LED da placa' }).waitFor({ state: 'attached', timeout: 10000 });
check('a pin pointed at through MCP shows up in the browser', true);

const id = await page.evaluate(() => __client.call('add_part', { kind: 'resistor' }).then((r) => r.data.id));
const seen = JSON.parse((await use('get_workspace')).content[0].text);
check('a part added in the browser shows up through MCP', seen.parts.some((p) => p.id === id));

const shot = (await use('capture_view')).content[0];
const png = Buffer.from(shot.data ?? '', 'base64');
check(`capture_view returns a real picture (${png.length} bytes)`, shot.type === 'image' && png.length > 100000 && png.subarray(1, 4).toString() === 'PNG');
if (out) writeFileSync(out, png);

await new Promise((r) => setTimeout(r, 300));
await mcp.close();
server.kill();
await page.locator('.brand p', { hasText: 'Reconectando' }).waitFor({ timeout: 10000 });
server = await boot();
await page.locator('.brand p', { hasText: 'Servidor ligado' }).waitFor({ timeout: 15000 });
mcp = await connect();
const after = JSON.parse((await use('get_workspace')).content[0].text);
check('the bench survives a restart and the page reconnects by itself', after.parts.some((p) => p.id === id));
check('no page errors', problems.length === 0);
problems.forEach((p) => console.log(p));
await mcp.close();
await browser.close();
server.kill();
