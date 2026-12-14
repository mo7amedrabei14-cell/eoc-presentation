import { access, mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { Script } from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = path.join(ROOT, "eoc-command-deck.html");
const ASSET_DIR = path.join(ROOT, "deploy", "assets", "live-examples");
const ASSETS_ROOT = path.join(ROOT, "deploy", "assets");
const DEPLOY_DIR = path.join(ROOT, "deploy");
const SERVICE_WORKER_SOURCE = path.join(ROOT, "sw.js");
const OFFLINE_ASSET_EXTENSIONS = new Set([
  // Images and graphics
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif", ".ico",
  // Video and streaming segments
  ".mp4", ".webm", ".mov", ".m4v", ".ogv", ".m3u8", ".mpd", ".ts", ".m4s",
  // Audio and captions
  ".mp3", ".wav", ".ogg", ".m4a", ".aac", ".vtt", ".srt",
  // Local page resources and documents
  ".css", ".js", ".mjs", ".json", ".html", ".htm", ".pdf", ".txt", ".csv", ".xml", ".wasm", ".webmanifest",
  // Fonts
  ".woff", ".woff2", ".ttf", ".otf", ".eot"
]);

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
  "live-example-earthquake-center",
  "s17-local-news",
  "live-example-local-news",
  "s17-global-disasters",
  "live-example-global-disasters",
  "s18",
  "s19",
  "live-example-branches-inventory",
  "s20",
  "live-example-supervisors-handover",
  "s20-wireless-handover",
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
  "10-earthquake-center.png",
  "11-local-news.png",
  "12-global-disasters.png",
  "13-branches-strategic-inventory.png",
  "14-supervisors-handover.png",
  "15-wireless-handover.png",
  "16-system-audit-log.png",
  "17-mobile-interface.png"
];

async function collectOfflineAssets(directory = ASSETS_ROOT, parent = "") {
  const entries = await readdir(directory, { withFileTypes: true });
  const assets = [];

  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    const relativePath = parent ? path.posix.join(parent, entry.name) : entry.name;

    if (entry.isDirectory()) {
      assets.push(...await collectOfflineAssets(fullPath, relativePath));
      continue;
    }

    if (!entry.isFile() || !OFFLINE_ASSET_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      continue;
    }

    const info = await stat(fullPath);
    if (info.size === 0) fail(`empty offline asset: assets/${relativePath}`);
    assets.push(path.posix.join("assets", relativePath));
  }

  return assets.sort((a, b) => a.localeCompare(b));
}

async function generateOfflinePackage(sourceHtml) {
  const assets = await collectOfflineAssets();
  if (!assets.length) fail("no local offline assets were found under deploy/assets");

  const workerTemplate = await readFile(SERVICE_WORKER_SOURCE, "utf8");
  validateJavaScriptSyntax(workerTemplate, "sw.js");
  if (!workerTemplate.includes("__EOC_CACHE_VERSION__")) {
    fail("service worker cache-version placeholder is missing");
  }

  // The version must cover every executable part of the offline package.
  // Otherwise a browser can keep an older worker while the HTML expects a
  // newer cache protocol but both still advertise the same cache version.
  const hash = createHash("sha256").update(sourceHtml).update(workerTemplate);
  for (const asset of assets) {
    hash.update(asset);
    hash.update(await readFile(path.join(DEPLOY_DIR, asset)));
  }
  const version = hash.digest("hex").slice(0, 16);

  const manifest = { version, assets };
  await writeFile(
    path.join(DEPLOY_DIR, "offline-assets.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8"
  );

  const worker = workerTemplate.replaceAll("__EOC_CACHE_VERSION__", version);
  await writeFile(path.join(DEPLOY_DIR, "sw.js"), worker, "utf8");

  return { version, assets };
}

function fail(message) {
  throw new Error(`Presentation build failed: ${message}`);
}

function validateJavaScriptSyntax(source, label) {
  try {
    new Script(source, { filename: label });
  } catch (error) {
    fail(`${label} contains a JavaScript syntax error: ${error.message}`);
  }
}

function validateInlineScripts(html) {
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)]
    .filter(([, attributes]) => !/\bsrc\s*=/i.test(attributes));

  if (!scripts.length) fail("no inline presentation script was found");
  for (let index = 0; index < scripts.length; index += 1) {
    validateJavaScriptSyntax(scripts[index][2], `eoc-command-deck inline script #${index + 1}`);
  }
}

function validateExampleTypography(html) {
  const required = [
    "#deck .live-example-slide .live-example-heading > h2{",
    "#deck .live-example-slide .live-example-heading > p{",
    "font-family:var(--sans)!important;",
    "font-size:clamp(30px,4.2vw,52px)!important;",
    "font-size:clamp(15px,1.5vw,17.5px)!important;"
  ];
  for (const token of required) {
    if (!html.includes(token)) fail(`example typography rule is missing: ${token}`);
  }
}

function getSlideIds(html) {
  return [...html.matchAll(/<section\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter((tag) => {
      const match = tag.match(/\bclass=["']([^"']+)["']/i);
      return match && match[1].split(/\s+/).includes("s");
    })
    .map((tag) => (tag.match(/\bid=["']([^"']+)["']/i) ?? [])[1] ?? null);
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

async function validateLocalMediaReferences(html) {
  const references = [];
  const tags = [...html.matchAll(/<(img|video|source|audio|iframe|script|link|track)\b[^>]*>/gi)].map(([tag]) => tag);

  for (const tag of tags) {
    const element = (tag.match(/^<([a-z]+)/i) ?? [])[1]?.toLowerCase();
    const attributes = element === "link" ? ["href"] : element === "track" ? ["src"] : ["src", "data-src", "poster"];
    const candidates = attributes
      .map((attribute) => tag.match(new RegExp("\\b" + attribute + "=[\"']([^\"']+)[\"']", "i"))?.[1])
      .filter(Boolean);

    for (const source of candidates) {
      if (/^(?:data:|blob:|#)/i.test(source)) continue;
      if (/^(?:https?:)?\/\//i.test(source)) {
        fail(`external ${element} resource cannot be guaranteed offline: ${source}`);
      }

      const normalized = source.replace(/^\.\//, "").replace(/^deploy\//, "");
      if (!normalized.startsWith("assets/")) {
        fail(`local ${element} resource must be stored under deploy/assets/: ${source}`);
      }

      const fullPath = path.join(DEPLOY_DIR, normalized);
      try {
        const info = await stat(fullPath);
        if (!info.isFile() || info.size === 0) fail(`missing or empty local resource referenced by the deck: ${source}`);
      } catch (error) {
        if (error?.message?.startsWith("Presentation build failed:")) throw error;
        fail(`missing local resource referenced by the deck: ${source}`);
      }
      references.push(normalized);
    }
  }

  // Video platforms and remote embeds are not downloadable as a dependable offline file.

  return references;
}

function getScreenshotReferences(html, prefix) {
  const tags = [...html.matchAll(/<img\b[^>]*class=["'][^"']*\blive-example-image\b[^"']*["'][^>]*>/gi)]
    .map(([tag]) => tag);
  if (tags.length !== EXPECTED_IMAGES.length) {
    fail(`expected ${EXPECTED_IMAGES.length} screenshot elements, found ${tags.length}`);
  }

  return tags.map((tag, index) => {
    if (/(?:^|\s)src\s*=/i.test(tag)) {
      fail(`screenshot ${index + 1} still has an eager src attribute; use data-src`);
    }
    const match = tag.match(/\bdata-src=["']([^"']+)["']/i);
    const expectedPath = `${prefix}/live-examples/${EXPECTED_IMAGES[index]}`;
    if (!match || match[1] !== expectedPath) {
      fail(`screenshot ${index + 1} should reference "${expectedPath}"`);
    }
    return match[1];
  });
}

async function main() {
  const sourceHtml = await readFile(SOURCE, "utf8");
  validateInlineScripts(sourceHtml);
  validateExampleTypography(sourceHtml);
  await validateLocalMediaReferences(sourceHtml);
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

  const offline = await generateOfflinePackage(sourceHtml);
  const versionMeta = '<meta name="eoc-offline-version" content="' + offline.version + '">';
  const placeholderMeta = '<meta name="eoc-offline-version" content="__EOC_OFFLINE_VERSION__">';
  if (!deployedHtml.includes(placeholderMeta)) fail("offline version placeholder was not found in the source deck");
  const versionedHtml = deployedHtml.replace(placeholderMeta, versionMeta);
  await writeFile(path.join(DEPLOY_DIR, "index.html"), versionedHtml, "utf8");
  await writeFile(path.join(DEPLOY_DIR, "eoc-command-deck.html"), versionedHtml, "utf8");

  console.log(`Presentation build OK: ${EXPECTED_SLIDES.length} slides, ${EXPECTED_IMAGES.length} verified screenshots.`);
  console.log(`Offline package OK: ${offline.assets.length} local assets, cache version ${offline.version}.`);
  console.log("Generated deploy/index.html, deploy/eoc-command-deck.html, offline-assets.json and sw.js.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
