// Renders projAI's icons from apps/web/public/icon.svg (concept 8 "Blue A"): the PNGs the browser tab, phone
// home screen, notifications, Linux app menu and the Electron window use. Needs Playwright with Chromium
// (`npx playwright install chromium` once). Run: node scripts/icons.mjs
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let chromium;
try {
  ({ chromium } = require("playwright"));
} catch {
  console.error("Playwright isn't installed: npm i -g playwright && npx playwright install chromium");
  process.exit(1);
}
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "apps", "web", "public");
const svg = fs.readFileSync(path.join(pub, "icon.svg"), "utf8");
// Full-bleed square (no rounded corners): for platforms that cut their own shape.
const square = svg.replace(/rx="22"/, 'rx="0"');
// Maskable: full-bleed, the letters shrunk into the 80% safe circle.
const maskable = square.replace("scale(1.1)", "scale(0.88)");

const outputs = [
  { file: "icon-192.png", size: 192, svg },
  { file: "icon-512.png", size: 512, svg },
  { file: "icon-maskable-512.png", size: 512, svg: maskable },
  { file: "apple-touch-icon.png", size: 180, svg: square },
];

const browser = await chromium.launch();
const page = await browser.newPage();
for (const o of outputs) {
  await page.setViewportSize({ width: o.size, height: o.size });
  await page.setContent(`<html><body style="margin:0;background:transparent">${o.svg.replace("<svg ", `<svg width="${o.size}" height="${o.size}" `)}</body></html>`);
  await page.screenshot({ path: path.join(pub, o.file), omitBackground: true, clip: { x: 0, y: 0, width: o.size, height: o.size } });
  console.log(`${o.file} ${o.size}x${o.size}`);
}
await browser.close();
