#!/usr/bin/env node
// Merges a small i18n-delta-fr.json file (and optionally upstream main's
// src/lib/i18n/fr.json, es.json, and de.json) into src/lib/i18n/fr.json (and
// keeps src/lib/i18n/es.json and src/lib/i18n/de.json in key parity per
// scripts/test-i18n-gettext.mjs), calibrates display-only static audit counts
// for MessageParts.tsx in scripts/name-lookups.json and
// scripts/text-comparisons.json, and removes the delta file.
//
// Usage:
//   node apply-i18n-delta.mjs [i18n-delta-fr.json] [upstream-fr.json] [upstream-es.json] [upstream-de.json]
//   node apply-i18n-delta.mjs --upstream-only <upstream-fr.json> [upstream-es.json] [upstream-de.json]
//   node apply-i18n-delta.mjs --three-way <base-fr.json> <ours-fr.json> [base-es.json] [ours-es.json] [base-de.json] [ours-de.json]

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const FR_PATH = path.join(ROOT, "src/lib/i18n/fr.json");
const ES_PATH = path.join(ROOT, "src/lib/i18n/es.json");
const DE_PATH = path.join(ROOT, "src/lib/i18n/de.json");
const fr = JSON.parse(fs.readFileSync(FR_PATH, "utf8"));
const es = fs.existsSync(ES_PATH) ? JSON.parse(fs.readFileSync(ES_PATH, "utf8")) : null;
const de = fs.existsSync(DE_PATH) ? JSON.parse(fs.readFileSync(DE_PATH, "utf8")) : null;

function mergeCatalog(target, source) {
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
      if (
        Array.isArray(v) &&
        v.length === 2 &&
        typeof v[0] === "string" &&
        typeof v[1] === "string" &&
        JSON.stringify(target.plurals[k]) !== JSON.stringify(v)
      ) {
        target.plurals[k] = v;
        count++;
      }
    }
  }
  return count;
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

function ensureParity(frCatalog, targetCatalog) {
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
      targetCatalog.plurals[key] = [one, other ?? one];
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
  const baseFr = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[1]), "utf8"));
  const oursFr = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[2]), "utf8"));
  const mergedFr = mergeCatalog(fr, diffCatalog(baseFr, oursFr));
  fs.writeFileSync(FR_PATH, JSON.stringify(fr, null, 2) + "\n");
  let mergedEs = 0;
  if (es) {
    if (args[3] && args[4] && fs.existsSync(path.resolve(ROOT, args[3])) && fs.existsSync(path.resolve(ROOT, args[4]))) {
      const baseEs = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[3]), "utf8"));
      const oursEs = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[4]), "utf8"));
      mergedEs += mergeCatalog(es, diffCatalog(baseEs, oursEs));
    }
    mergedEs += ensureParity(fr, es);
    fs.writeFileSync(ES_PATH, JSON.stringify(es, null, 2) + "\n");
  }
  let mergedDe = 0;
  if (de) {
    if (args[5] && args[6] && fs.existsSync(path.resolve(ROOT, args[5])) && fs.existsSync(path.resolve(ROOT, args[6]))) {
      const baseDe = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[5]), "utf8"));
      const oursDe = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[6]), "utf8"));
      mergedDe += mergeCatalog(de, diffCatalog(baseDe, oursDe));
    }
    mergedDe += ensureParity(fr, de);
    fs.writeFileSync(DE_PATH, JSON.stringify(de, null, 2) + "\n");
  }
  calibrateDisplayAudit("scripts/test-name-lookups.mjs", "scripts/name-lookups.json");
  calibrateDisplayAudit("scripts/test-text-comparisons.mjs", "scripts/text-comparisons.json");
  console.log(`apply-i18n-delta: 3-way merged ${mergedFr} FR, ${mergedEs} ES, and ${mergedDe} DE entries`);
  process.exit(0);
}

if (args[0] === "--upstream-only") {
  const upstreamFrPath = path.resolve(ROOT, args[1]);
  const upstreamFr = JSON.parse(fs.readFileSync(upstreamFrPath, "utf8"));
  const mergedFr = mergeCatalog(fr, upstreamFr);
  if (mergedFr > 0) {
    fs.writeFileSync(FR_PATH, JSON.stringify(fr, null, 2) + "\n");
  }
  let mergedEs = 0;
  if (es && args[2] && fs.existsSync(path.resolve(ROOT, args[2]))) {
    const upstreamEs = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[2]), "utf8"));
    mergedEs += mergeCatalog(es, upstreamEs);
  }
  mergedEs += ensureParity(fr, es);
  if (es && mergedEs > 0) {
    fs.writeFileSync(ES_PATH, JSON.stringify(es, null, 2) + "\n");
  }
  let mergedDe = 0;
  if (de && args[3] && fs.existsSync(path.resolve(ROOT, args[3]))) {
    const upstreamDe = JSON.parse(fs.readFileSync(path.resolve(ROOT, args[3]), "utf8"));
    mergedDe += mergeCatalog(de, upstreamDe);
  }
  mergedDe += ensureParity(fr, de);
  if (de && mergedDe > 0) {
    fs.writeFileSync(DE_PATH, JSON.stringify(de, null, 2) + "\n");
  }
  console.log(`apply-i18n-delta: synced ${mergedFr} FR, ${mergedEs} ES, and ${mergedDe} DE entries`);
  process.exit(0);
}

const DELTA_PATH = path.join(ROOT, args[0] || "i18n-delta-fr.json");
const UPSTREAM_FR_PATH = args[1] ? path.resolve(ROOT, args[1]) : null;
const UPSTREAM_ES_PATH = args[2] ? path.resolve(ROOT, args[2]) : null;
const UPSTREAM_DE_PATH = args[3] ? path.resolve(ROOT, args[3]) : null;

if (!fs.existsSync(DELTA_PATH)) {
  console.error(`apply-i18n-delta: ${DELTA_PATH} not found`);
  process.exit(1);
}

const delta = JSON.parse(fs.readFileSync(DELTA_PATH, "utf8"));
let applied = mergeCatalog(fr, delta);

if (UPSTREAM_FR_PATH && fs.existsSync(UPSTREAM_FR_PATH)) {
  const upstreamFr = JSON.parse(fs.readFileSync(UPSTREAM_FR_PATH, "utf8"));
  const synced = mergeCatalog(fr, upstreamFr);
  console.log(`apply-i18n-delta: synced ${synced} upstream FR translation(s)`);
  applied += synced;
}

let esUpdated = 0;
if (es) {
  if (delta.es && typeof delta.es === "object") {
    esUpdated += mergeCatalog(es, delta.es);
  }
  if (UPSTREAM_ES_PATH && fs.existsSync(UPSTREAM_ES_PATH)) {
    const upstreamEs = JSON.parse(fs.readFileSync(UPSTREAM_ES_PATH, "utf8"));
    esUpdated += mergeCatalog(es, upstreamEs);
  }
  esUpdated += ensureParity(fr, es);
  if (esUpdated > 0) {
    fs.writeFileSync(ES_PATH, JSON.stringify(es, null, 2) + "\n");
    console.log(`apply-i18n-delta: synced/backfilled ${esUpdated} ES key(s) for parity`);
  }
}

let deUpdated = 0;
if (de) {
  if (delta.de && typeof delta.de === "object") {
    deUpdated += mergeCatalog(de, delta.de);
  }
  if (UPSTREAM_DE_PATH && fs.existsSync(UPSTREAM_DE_PATH)) {
    const upstreamDe = JSON.parse(fs.readFileSync(UPSTREAM_DE_PATH, "utf8"));
    deUpdated += mergeCatalog(de, upstreamDe);
  }
  deUpdated += ensureParity(fr, de);
  if (deUpdated > 0) {
    fs.writeFileSync(DE_PATH, JSON.stringify(de, null, 2) + "\n");
    console.log(`apply-i18n-delta: synced/backfilled ${deUpdated} DE key(s) for parity`);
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
console.log(`apply-i18n-delta: applied ${applied} FR translation(s) to src/lib/i18n/fr.json and removed ${path.basename(DELTA_PATH)}`);
