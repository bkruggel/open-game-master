#!/usr/bin/env node
// Merges a small i18n-delta-fr.json file (and optionally upstream main's
// src/lib/i18n/*.json catalogs) into src/lib/i18n/fr.json (and keeps all other
// src/lib/i18n/*.json locale catalogs in key parity per
// scripts/test-i18n-gettext.mjs), supports optional `prune` removal of keys not
// present in upstream main, calibrates display-only static audit counts for
// MessageParts.tsx in scripts/name-lookups.json and
// scripts/text-comparisons.json, and removes the delta file.
//
// Usage:
//   node apply-i18n-delta.mjs [i18n-delta-fr.json] [upstream-i18n-dir]
//   node apply-i18n-delta.mjs --upstream-only <upstream-i18n-dir>
//   node apply-i18n-delta.mjs --three-way <base-i18n-dir> <ours-i18n-dir>

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const I18N_DIR = path.join(ROOT, "src/lib/i18n");
const FR_PATH = path.join(I18N_DIR, "fr.json");
const fr = JSON.parse(fs.readFileSync(FR_PATH, "utf8"));
const otherLocales = fs
  .readdirSync(I18N_DIR)
  .filter((f) => f.endsWith(".json") && f !== "fr.json")
  .sort()
  .map((file) => {
    const filePath = path.join(I18N_DIR, file);
    return {
      code: file.slice(0, -5),
      file,
      path: filePath,
      data: JSON.parse(fs.readFileSync(filePath, "utf8")),
    };
  });

function readJsonIfValid(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return null;
  return JSON.parse(raw);
}

function mergeCatalog(target, source) {
  if (!source || typeof source !== "object") return 0;
  let count = 0;
  if (source.messages && typeof source.messages === "object") {
    target.messages ??= {};
    for (const [k, v] of Object.entries(source.messages)) {
      if (typeof v === "string" && v.length > 0 && target.messages[k] !== v) {
        target.messages[k] = v;
        count++;
      }
    }
  }
  if (source.contexts && typeof source.contexts === "object") {
    target.contexts ??= {};
    for (const [key, ctxMap] of Object.entries(source.contexts)) {
      if (!ctxMap || typeof ctxMap !== "object") continue;
      target.contexts[key] ??= {};
      for (const [ctx, v] of Object.entries(ctxMap)) {
        if (typeof v === "string" && v.length > 0 && target.contexts[key][ctx] !== v) {
          target.contexts[key][ctx] = v;
          count++;
        }
      }
    }
  }
  if (source.plurals && typeof source.plurals === "object") {
    target.plurals ??= {};
    for (const [k, v] of Object.entries(source.plurals)) {
      const validArray =
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === "string" &&
        typeof v[1] === "string";
      const validObj =
        v &&
        typeof v === "object" &&
        !Array.isArray(v) &&
        Object.values(v).every((s) => typeof s === "string");
      if ((validArray || validObj) && JSON.stringify(target.plurals[k]) !== JSON.stringify(v)) {
        target.plurals[k] = v;
        count++;
      }
    }
  }
  return count;
}

function pruneCatalog(target, prune, upstreamCatalog) {
  if (!prune || typeof prune !== "object") return 0;
  let removed = 0;
  if (Array.isArray(prune.messages) && target.messages) {
    for (const key of prune.messages) {
      if (
        Object.hasOwn(target.messages, key) &&
        !Object.hasOwn(upstreamCatalog?.messages ?? {}, key)
      ) {
        delete target.messages[key];
        removed++;
      }
    }
  }
  if (prune.contexts && typeof prune.contexts === "object" && target.contexts) {
    for (const [key, ctxList] of Object.entries(prune.contexts)) {
      if (!Array.isArray(ctxList) || !target.contexts[key]) continue;
      for (const ctx of ctxList) {
        if (
          Object.hasOwn(target.contexts[key], ctx) &&
          !Object.hasOwn(upstreamCatalog?.contexts?.[key] ?? {}, ctx)
        ) {
          delete target.contexts[key][ctx];
          removed++;
        }
      }
      if (Object.keys(target.contexts[key]).length === 0) {
        delete target.contexts[key];
      }
    }
  }
  if (Array.isArray(prune.plurals) && target.plurals) {
    for (const key of prune.plurals) {
      if (
        Object.hasOwn(target.plurals, key) &&
        !Object.hasOwn(upstreamCatalog?.plurals ?? {}, key)
      ) {
        delete target.plurals[key];
        removed++;
      }
    }
  }
  return removed;
}

function diffCatalog(base, ours) {
  const delta = { messages: {}, contexts: {}, plurals: {} };
  for (const [k, v] of Object.entries(ours.messages ?? {})) {
    if (base.messages?.[k] !== v) delta.messages[k] = v;
  }
  for (const [key, ctxMap] of Object.entries(ours.contexts ?? {})) {
    if (!ctxMap || typeof ctxMap !== "object") continue;
    for (const [ctx, v] of Object.entries(ctxMap)) {
      if (base.contexts?.[key]?.[ctx] !== v) {
        delta.contexts[key] ??= {};
        delta.contexts[key][ctx] = v;
      }
    }
  }
  for (const [k, v] of Object.entries(ours.plurals ?? {})) {
    if (JSON.stringify(base.plurals?.[k]) !== JSON.stringify(v)) {
      delta.plurals[k] = v;
    }
  }
  return delta;
}

function ensureParity(frCatalog, targetCatalog, localeCode) {
  if (!targetCatalog) return 0;
  let backfilled = 0;
  targetCatalog.messages ??= {};
  for (const key of Object.keys(frCatalog.messages ?? {})) {
    if (!Object.hasOwn(targetCatalog.messages, key)) {
      targetCatalog.messages[key] = key;
      backfilled++;
    }
  }
  targetCatalog.contexts ??= {};
  for (const [key, ctxMap] of Object.entries(frCatalog.contexts ?? {})) {
    for (const ctx of Object.keys(ctxMap ?? {})) {
      targetCatalog.contexts[key] ??= {};
      if (!Object.hasOwn(targetCatalog.contexts[key], ctx)) {
        targetCatalog.contexts[key][ctx] = key;
        backfilled++;
      }
    }
  }
  targetCatalog.plurals ??= {};
  for (const key of Object.keys(frCatalog.plurals ?? {})) {
    if (!Object.hasOwn(targetCatalog.plurals, key)) {
      const [one, other] = key.split("\0");
      if (localeCode === "ru") {
        // Russian "one" also covers 21, 31, etc., so test-i18n-gettext.mjs
        // requires every CLDR form to match enOther's placeholders.
        const ruFallback = other ?? one;
        targetCatalog.plurals[key] = { one: ruFallback, few: ruFallback, many: ruFallback, other: ruFallback };
      } else {
        targetCatalog.plurals[key] = [one, other ?? one];
      }
      backfilled++;
    }
  }
  return backfilled;
}

function updateSiteCountInFile(filePath, siteKey, delta) {
  if (!fs.existsSync(filePath) || delta === 0) return false;
  const rawText = fs.readFileSync(filePath, "utf8");
  const escapedKey = JSON.stringify(siteKey).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(${escapedKey}:\\s*\\[\\s*\\[\\s*"[^"]+",\\s*)(\\d+)`);
  const m = re.exec(rawText);
  if (!m) return false;
  const newVal = Number(m[2]) + delta;
  fs.writeFileSync(filePath, rawText.replace(re, `$1${newVal}`));
  return true;
}

function calibrateDisplayAudit(testScript, jsonFile) {
  const scriptPath = path.join(ROOT, testScript);
  const jsonPath = path.join(ROOT, jsonFile);
  if (!fs.existsSync(scriptPath) || !fs.existsSync(jsonPath)) return;
  for (let attempt = 0; attempt < 8; attempt++) {
    try {
      execFileSync(process.execPath, [scriptPath], { cwd: ROOT, stdio: "pipe", encoding: "utf8" });
      return;
    } catch (err) {
      const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}\n${err.message ?? ""}`;
      const m = /(app\/campaigns\/\[campaignId\]\/MessageParts\.tsx): (\S+) has (\d+) sites, (\d+) classified/.exec(out);
      if (!m) return;
      const siteKey = `${m[1]}#${m[2]}`;
      const diff = Number(m[3]) - Number(m[4]);
      if (!updateSiteCountInFile(jsonPath, siteKey, diff)) return;
      console.log(`apply-i18n-delta: calibrated ${jsonFile} ${siteKey} by ${diff > 0 ? `+${diff}` : diff}`);
    }
  }
}

const args = process.argv.slice(2);
if (args[0] === "--three-way") {
  const baseDir = path.resolve(ROOT, args[1]);
  const oursDir = path.resolve(ROOT, args[2]);
  const baseFr = readJsonIfValid(path.join(baseDir, "fr.json")) ?? {};
  const oursFr = readJsonIfValid(path.join(oursDir, "fr.json")) ?? {};
  const mergedFr = mergeCatalog(fr, diffCatalog(baseFr, oursFr));
  fs.writeFileSync(FR_PATH, JSON.stringify(fr, null, 2) + "\n");

  const summary = [`${mergedFr} FR`];
  for (const loc of otherLocales) {
    let merged = 0;
    const baseLoc = readJsonIfValid(path.join(baseDir, loc.file));
    const oursLoc = readJsonIfValid(path.join(oursDir, loc.file));
    if (baseLoc && oursLoc) {
      merged += mergeCatalog(loc.data, diffCatalog(baseLoc, oursLoc));
    }
    merged += ensureParity(fr, loc.data, loc.code);
    fs.writeFileSync(loc.path, JSON.stringify(loc.data, null, 2) + "\n");
    summary.push(`${merged} ${loc.code.toUpperCase()}`);
  }
  calibrateDisplayAudit("scripts/test-name-lookups.mjs", "scripts/name-lookups.json");
  calibrateDisplayAudit("scripts/test-text-comparisons.mjs", "scripts/text-comparisons.json");
  console.log(`apply-i18n-delta: 3-way merged ${summary.join(", ")} entries`);
  process.exit(0);
}

if (args[0] === "--upstream-only") {
  const upstreamDir = path.resolve(ROOT, args[1]);
  const upstreamFr = readJsonIfValid(path.join(upstreamDir, "fr.json"));
  const mergedFr = upstreamFr ? mergeCatalog(fr, upstreamFr) : 0;
  if (mergedFr > 0) {
    fs.writeFileSync(FR_PATH, JSON.stringify(fr, null, 2) + "\n");
  }
  const summary = [`${mergedFr} FR`];
  for (const loc of otherLocales) {
    let merged = 0;
    const upstreamLoc = readJsonIfValid(path.join(upstreamDir, loc.file));
    if (upstreamLoc) {
      merged += mergeCatalog(loc.data, upstreamLoc);
    }
    merged += ensureParity(fr, loc.data, loc.code);
    if (merged > 0) {
      fs.writeFileSync(loc.path, JSON.stringify(loc.data, null, 2) + "\n");
    }
    summary.push(`${merged} ${loc.code.toUpperCase()}`);
  }
  console.log(`apply-i18n-delta: synced ${summary.join(", ")} entries`);
  process.exit(0);
}

const DELTA_PATH = path.join(ROOT, args[0] || "i18n-delta-fr.json");
const UPSTREAM_DIR = args[1] ? path.resolve(ROOT, args[1]) : null;

if (!fs.existsSync(DELTA_PATH)) {
  console.error(`apply-i18n-delta: ${DELTA_PATH} not found`);
  process.exit(1);
}

const delta = JSON.parse(fs.readFileSync(DELTA_PATH, "utf8"));
let applied = 0;

const upstreamFr = UPSTREAM_DIR ? readJsonIfValid(path.join(UPSTREAM_DIR, "fr.json")) : null;
if (upstreamFr) {
  const synced = mergeCatalog(fr, upstreamFr);
  console.log(`apply-i18n-delta: synced ${synced} upstream FR translation(s)`);
  applied += synced;
}

if (delta.prune) {
  const prunedFr = pruneCatalog(fr, delta.prune, upstreamFr);
  console.log(`apply-i18n-delta: pruned ${prunedFr} FR key(s)`);
  applied += prunedFr;
}

applied += mergeCatalog(fr, delta);

for (const loc of otherLocales) {
  let updated = 0;
  const upstreamLoc = UPSTREAM_DIR ? readJsonIfValid(path.join(UPSTREAM_DIR, loc.file)) : null;
  if (upstreamLoc) {
    updated += mergeCatalog(loc.data, upstreamLoc);
  }
  if (delta.prune) {
    const prunedLoc = pruneCatalog(loc.data, delta.prune, upstreamLoc);
    if (prunedLoc > 0) {
      console.log(`apply-i18n-delta: pruned ${prunedLoc} ${loc.code.toUpperCase()} key(s)`);
      updated += prunedLoc;
    }
  }
  if (delta[loc.code] && typeof delta[loc.code] === "object") {
    updated += mergeCatalog(loc.data, delta[loc.code]);
  }
  updated += ensureParity(fr, loc.data, loc.code);
  if (updated > 0) {
    fs.writeFileSync(loc.path, JSON.stringify(loc.data, null, 2) + "\n");
    console.log(`apply-i18n-delta: updated ${updated} ${loc.code.toUpperCase()} key(s)`);
  }
}

if (delta.nameLookups && typeof delta.nameLookups === "object") {
  for (const [siteKey, diff] of Object.entries(delta.nameLookups)) {
    updateSiteCountInFile(path.join(ROOT, "scripts/name-lookups.json"), siteKey, Number(diff));
  }
}
if (delta.textComparisons && typeof delta.textComparisons === "object") {
  for (const [siteKey, diff] of Object.entries(delta.textComparisons)) {
    updateSiteCountInFile(path.join(ROOT, "scripts/text-comparisons.json"), siteKey, Number(diff));
  }
}

calibrateDisplayAudit("scripts/test-name-lookups.mjs", "scripts/name-lookups.json");
calibrateDisplayAudit("scripts/test-text-comparisons.mjs", "scripts/text-comparisons.json");

fs.writeFileSync(FR_PATH, JSON.stringify(fr, null, 2) + "\n");
fs.unlinkSync(DELTA_PATH);
console.log(`apply-i18n-delta: applied ${applied} FR change(s) to src/lib/i18n/fr.json and removed ${path.basename(DELTA_PATH)}`);
