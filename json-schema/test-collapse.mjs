#!/usr/bin/env node
/**
 * Verification script for the collapseTransparent pass.
 *
 * Usage:
 *   node test-collapse.mjs <schema.json> [<before-schema.json>]
 *
 * Checks:
 *   1. Def count reduction (when before-schema provided)
 *   2. x-netex-reduced annotations — lists collapsed defs and what they absorbed
 *   3. No broken $refs — every $ref target exists in definitions
 *   4. No orphaned targets — no removed target is still referenced
 *   5. x-netex-collapsed count matches actual collapses
 */
import { readFileSync } from "node:fs";
import { basename } from "node:path";

const DEF_PREFIX = "#/definitions/";

/** Walk an object tree and collect all `#/definitions/` $ref targets into `refs`. */
const collectRefs = (obj, refs = new Set()) => {
  if (Array.isArray(obj)) obj.forEach((item) => collectRefs(item, refs));
  else if (obj && typeof obj === "object")
    Object.entries(obj).forEach(([key, val]) =>
      key === "$ref" && typeof val === "string" && val.startsWith(DEF_PREFIX)
        ? refs.add(val.slice(DEF_PREFIX.length))
        : collectRefs(val, refs),
    );
  return refs;
};

const loadJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const sorted = (iter) => [...iter].sort();

const [afterPath, beforePath] = process.argv.slice(2);
if (!afterPath) {
  console.log("Usage: node test-collapse.mjs <schema.json> [<before-schema.json>]");
  process.exit(1);
}

const after = loadJson(afterPath);
const afterDefs = after.definitions ?? {};
const afterNames = new Set(Object.keys(afterDefs));
const before = beforePath ? loadJson(beforePath) : null;
const errors = [];

console.log(`=== Collapse verification: ${basename(afterPath)} ===\n`);

// 1. Def count reduction
if (before) {
  const beforeCount = Object.keys(before.definitions ?? {}).length;
  const removed = beforeCount - afterNames.size;
  console.log(`1. Def count: ${beforeCount} -> ${afterNames.size} (${removed} removed)`);
  if (removed < 0) errors.push(`Def count increased by ${-removed}`);
} else {
  console.log(`1. Def count: ${afterNames.size} (no before-schema for comparison)`);
}

// 2. x-netex-reduced annotations
const reduced = Object.entries(afterDefs)
  .filter(([, def]) => def && typeof def === "object" && "x-netex-reduced" in def)
  .map(([name, def]) => [name, def["x-netex-reduced"]])
  .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
console.log(`\n2. Collapsed defs (${reduced.length}):`);
reduced.forEach(([name, targets]) => console.log(`   ${name} <- ${targets.join(", ")}`));

// 3. No broken $refs
const allRefs = collectRefs(Object.values(afterDefs));
const broken = sorted([...allRefs].filter((r) => !afterNames.has(r)));
console.log(`\n3. Broken $refs: ${broken.length}`);
broken.forEach((r) => {
  console.log(`   BROKEN: ${r}`);
  errors.push(`Broken $ref: ${r}`);
});

// 4. No orphaned targets (removed but still referenced)
if (before) {
  const orphaned = sorted(
    Object.keys(before.definitions ?? {}).filter((n) => !afterNames.has(n) && allRefs.has(n)),
  );
  console.log(`\n4. Orphaned targets: ${orphaned.length}`);
  orphaned.forEach((n) => {
    console.log(`   ORPHANED: ${n}`);
    errors.push(`Orphaned target: ${n}`);
  });
} else {
  console.log("\n4. Orphaned targets: (skipped, no before-schema)");
}

// 5. x-netex-collapsed count
const annotated = after["x-netex-collapsed"] ?? 0;
console.log(`\n5. x-netex-collapsed: ${annotated} (actual: ${reduced.length})`);
if (annotated !== reduced.length)
  errors.push(`x-netex-collapsed mismatch: annotation=${annotated}, actual=${reduced.length}`);

console.log(`\n${"=".repeat(50)}`);
if (errors.length) {
  console.log(`FAIL: ${errors.length} error(s)`);
  errors.forEach((e) => console.log(`  - ${e}`));
  process.exit(1);
}
console.log("PASS: all checks passed");
