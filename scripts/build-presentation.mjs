import { access, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ROOT, "eoc-command-deck.html");
const ASSET_DIR = path.join(ROOT, "deploy", "assets", "live-examples");
const DEPLOY_DIR = path.join(ROOT, "deploy");

const EXPECTED_SLIDES = [
  "s01",
  "s02",
  "s03",
  "s04",
  "s05",
  "s06",
  "live-example-powerbi",
  "s07",
  "live-example-ai-monitoring",
  "s08",
  "live-example-weather-intelligence",
  "s09",
  "live-example-earthquake-intelligence",
  "s10",
  "s11",
  "live-example-operations-overview",
  "s12",
  "live-example-weather-forecasts",
  "s13",
  "live-example-governorate-contacts",
  "s14",
  "s15",
  "live-example-field-missions",
  "s16",
  "live-example-human-resources",
  "s17",
  "live-example-local-news",
  "live-example-global-disasters",
  "live-example-earthquake-center",
  "s18",
  "s19",
  "live-example-branches-inventory",
  "s20",
  "live-example-supervisors-handover",
  "live-example-wireless-handover",
  "s21",
  "live-example-system-audit",
  "s22",
  "live-example-mobile-interface",
  "s23",
  "s24",
  "s25",
  "s26",
  "s27"
];
const EXPECTED_IMAGES = [
  "01-powerbi-dashboard.png",
  "02-ai-monitoring.png",
  "03-daily-weather-intelligence.png",
  "04-earthquake-intelligence.png",
  "05-operations-overview.png",
  "06-weather-forecasts.png",
  "07-governorate-contacts.png",
  "08-field-missions.png",
  "09-human-resources.png",
  "10-local-news.png",
  "11-global-disasters.png",
  "12-earthquake-center.png",
  "13-branches-strategic-inventory.png",
  "14-supervisors-handover.png",
  "15-wireless-handover.png",
  "16-system-audit-log.png",
  "17-mobile-interface.png"
];

function fail(message) {
  throw new Error(`Presentation build failed: ${message}`);
}

function getSlideIds(html) {
  return [...html.matchAll(/<section\\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter((tag) => {
      const match = tag.match(/\\bclass=["']([^"']+)["']/i);
      return match && match[1].split(/\\s+/).includes("s");
    })
    .map((tag) => (tag.match(/\\bid=["']([^"']+)["']/i) ?? [])[1] ?? null);
}

function assertSlideOrder(html, label) {
  const actual = getSlideIds(html);
  if (actual.length !== EXPECTED_SLIDES.length) {
    fail(`${label}: expected ${EXPECTED_SLIDES.length} slides, found ${actual.length}`);
  }
  const mismatch = EXPECTED_SLIDES.findIndex((id, index) => actual[index] !== id);
  if (mismatch !== -1) {
    fail(`${label}: slide ${mismatch + 1} should be "${EXPECTED_SLIDES[mismatch]}", found "${actual[mismatch]}"`);
  }
}

async function assertAssetsExist() {
  for (const filename of EXPECTED_IMAGES) {
    const fullPath = path.join(ASSET_DIR, filename);
    try {
      await access(fullPath);
      const info = await stat(fullPath);
      if (!info.isFile() || info.size === 0) fail(`missing or empty screenshot: deploy/assets/live-examples/${filename}`);
    } catch (error) {
      if (error?.message?.startsWith("Presentation build failed:")) throw error;
      fail(`missing screenshot: deploy/assets/live-examples/${filename}`);
    }
  }
}

function getScreenshotReferences(html, prefix) {
  const tags = [...html.matchAll(/<img\\b[^>]*class=["'][^"']*\\blive-example-image\\b[^"']*["'][^>]*>/gi)]
    .map(([tag]) => tag);
  if (tags.length !== EXPECTED_IMAGES.length) {
    fail(`expected ${EXPECTED_IMAGES.length} screenshot elements, found ${tags.length}`);
  }

  return tags.map((tag, index) => {
    if (/(?:^|\\s)src\\s*=/i.test(tag)) {
      fail(`screenshot ${index + 1} still has an eager src attribute; use data-src`);
    }
    const match = tag.match(/\\bdata-src=["']([^"']+)["']/i);
    const expectedPath = `${prefix}/live-examples/${EXPECTED_IMAGES[index]}`;
    if (!match || match[1] !== expectedPath) {
      fail(`screenshot ${index + 1} should reference "${expectedPath}"`);
    }
    return match[1];
  });
}

async function main() {
  const sourceHtml = await readFile(SOURCE, "utf8");
  assertSlideOrder(sourceHtml, "source deck");
  getScreenshotReferences(sourceHtml, "deploy/assets");
  await assertAssetsExist();

  const deployedHtml = sourceHtml.replaceAll("deploy/assets/", "assets/");
  if (deployedHtml.includes("deploy/assets/")) fail("deployment output still contains a source-only asset path");
  assertSlideOrder(deployedHtml, "deployment deck");
  getScreenshotReferences(deployedHtml, "assets");

  await mkdir(DEPLOY_DIR, { recursive: true });
  await writeFile(path.join(DEPLOY_DIR, "index.html"), deployedHtml, "utf8");
  await writeFile(path.join(DEPLOY_DIR, "eoc-command-deck.html"), deployedHtml, "utf8");

  console.log(`Presentation build OK: ${EXPECTED_SLIDES.length} slides, ${EXPECTED_IMAGES.length} verified screenshots.`);
  console.log("Generated deploy/index.html and deploy/eoc-command-deck.html from eoc-command-deck.html.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
