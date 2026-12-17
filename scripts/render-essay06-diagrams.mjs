#!/usr/bin/node
// render-essay06-diagrams.mjs — extract the enfilade, tumbler, and
// content-list SVGs from the lineage docs (udanax-to-xudanu.html,
// document-space.html) and render them to PNGs for essay 06's art,
// preserving the site's dark diagram-container styling so the essay
// figures match what readers see on the live pages.
import { chromium } from "../web/app/node_modules/playwright/index.mjs";
import fs from "node:fs";

const OUT = "docs/essay-art";
fs.mkdirSync(OUT, { recursive: true });

// Find every <svg>…</svg> block plus the text that follows it (the
// caption sits right after each block, so it identifies the figure).
function svgBlocks(html) {
  const out = [];
  const re = /<svg[\s\S]*?<\/svg>/g;
  let m;
  while ((m = re.exec(html))) {
    out.push({
      svg: m[0],
      after: html.slice(m.index + m[0].length, m.index + m[0].length + 300),
    });
  }
  return out;
}

const pick = (blocks, needle) => {
  const hit = blocks.find((b) => b.after.includes(needle));
  if (!hit) throw new Error(`no SVG followed by caption containing "${needle}"`);
  return hit.svg;
};

// Give viewBox-only SVGs explicit pixel dimensions so they size
// deterministically for the element screenshot.
function sizeSvg(svg) {
  const vb = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  if (!vb) throw new Error("svg without a 0 0 viewBox");
  return svg.replace("<svg ", `<svg width="${vb[1]}" height="${vb[2]}" `);
}

const lineage = fs.readFileSync("docs/udanax-to-xudanu.html", "utf8");
const docspace = fs.readFileSync("docs/document-space.html", "utf8");

const art = [
  {
    svg: pick(svgBlocks(lineage), "Figure 1: The enfilade"),
    out: `${OUT}/essay06-enfilade.png`,
  },
  {
    svg: pick(svgBlocks(docspace), "Tumbler addressing"),
    out: `${OUT}/essay06-tumbler.png`,
  },
  {
    svg: pick(svgBlocks(lineage), "Figure 3: A document is a list"),
    out: `${OUT}/essay06-content-list.png`,
  },
];

const wrap = (svg) => `<!doctype html><html><head><style>
  body { margin: 0; background: #ffffff; }
  .diagram-container { margin: 0; padding: 24px; background: #0d1117;
    border: 1px solid #21262d; border-radius: 12px; display: inline-block; }
  .diagram-container svg { display: block; }
</style></head><body><div class="diagram-container">${svg}</div></body></html>`;

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({
    viewport: { width: 1000, height: 700 },
    deviceScaleFactor: 2,
  });
  for (const a of art) {
    await page.setContent(wrap(sizeSvg(a.svg)), { waitUntil: "load" });
    await page.waitForTimeout(300);
    await page.locator(".diagram-container").screenshot({ path: a.out });
    console.log("saved", a.out);
  }
  await browser.close();
}
main().catch((e) => { console.error(e); process.exit(1); });
