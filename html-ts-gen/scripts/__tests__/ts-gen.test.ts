/** #53 L2: ts-gen CLI output — collapsed arrays, --strict-required (#18), strict-lint clean (#42). */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const PKG_DIR = resolve(import.meta.dirname, "../..");
const TARGETS = ["Vehicle", "VehicleType", "DeckPlan"];
const COLLAPSE = ["--collapse-refs", "--collapse-collections"];
const STRICT_LINT = [
  "--noEmit", "--strict", "--noUnusedLocals", "--noUnusedParameters", "--skipLibCheck", "--target", "ES2022",
];
const TSC = join(PKG_DIR, "node_modules/.bin/tsc");
const TIMEOUT = 300_000;

interface Run { dir: string; ok: boolean; out: string }

/**
 * Run a command and capture its result.
 * @param {string} cmd Executable.
 * @param {string[]} args Arguments.
 * @param {string} [cwd] Working directory (default: html-ts-gen).
 * @returns {{ ok: boolean; out: string }} Exit success and combined output.
 */
function sh(cmd: string, args: string[], cwd = PKG_DIR): { ok: boolean; out: string } {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf-8" });
  return { ok: r.status === 0, out: `${r.stdout}${r.stderr}` };
}

/**
 * Run ts-gen for TARGETS into a fresh temp dir (ts-gen itself type-checks each file with `--strict`).
 * @param {string[]} flags Extra ts-gen flags.
 * @returns {Run} Output dir, exit success and output.
 */
function tsGen(flags: string[]): Run {
  const dir = mkdtempSync(join(tmpdir(), "ts-gen-"));
  return { dir, ...sh("npx", ["tsx", "scripts/ts-gen.ts", "--dest-dir", dir, ...flags, ...TARGETS]) };
}

/** Source with comments and string literals blanked, so `any` matches only in type positions. */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/.*$/gm, "")
    .replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, '""');

/** Body of `export interface <name> { ... }`, or "" if absent. */
const interfaceBody = (src: string, name: string): string =>
  src.match(new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`))?.[1] ?? "";

const runs: Run[] = [];
afterAll(() => runs.forEach((r) => rmSync(r.dir, { recursive: true, force: true })));

describe.each([
  { variant: "plain", flags: [] as string[] },
  { variant: "collapsed", flags: COLLAPSE },
])("ts-gen $variant", ({ variant, flags }) => {
  let run: Run;
  let lint = { ok: false, out: "" };
  const files = TARGETS.flatMap((t) => [`${t}.ts`, `${t}-mapping.ts`]);

  beforeAll(() => {
    run = tsGen(flags);
    runs.push(run);
    // tsc binary by path: `npx tsc` from the temp dir would not resolve the local typescript
    lint = run.ok ? sh(TSC, [...STRICT_LINT, ...readdirSync(run.dir)], run.dir) : { ok: false, out: run.out };
  }, TIMEOUT);

  it("generates and type-checks", () => {
    expect(run.ok, run.out).toBe(true);
  });

  it("strict-lint tsc passes", () => {
    expect(lint.ok, lint.out).toBe(true);
  });

  it.each(files)("%s compiles with --noUnusedLocals --noUnusedParameters", (f) => {
    expect(lint.out.split("\n").filter((l) => l.startsWith(`${f}(`))).toEqual([]);
  });

  it.each(TARGETS)("%s.ts has no `any` type", (t) => {
    const hits = codeOnly(readFileSync(join(run.dir, `${t}.ts`), "utf-8"))
      .split("\n")
      .filter((l) => /(?<![\w$])any(?![\w$])/.test(l));
    expect(hits).toEqual([]);
  });

  it.runIf(variant === "collapsed")("Deck.deckSpaces is an array", () => {
    const deck = interfaceBody(readFileSync(join(run.dir, "DeckPlan.ts"), "utf-8"), "Deck");
    expect(deck).toMatch(/^\s*deckSpaces\?: \S+\[\];$/m);
  });
});

describe("ts-gen --strict-required", () => {
  let run: Run;
  const read = (f: string) => readFileSync(join(run.dir, f), "utf-8");

  beforeAll(() => {
    run = tsGen(["--strict-required"]);
    runs.push(run);
  }, TIMEOUT);

  it("generates and type-checks", () => {
    expect(run.ok, run.out).toBe(true);
  });

  it.each(TARGETS)("%s root interface has required `$id: string;`", (t) => {
    expect(interfaceBody(read(`${t}.ts`), t)).toMatch(/^\s*\$id: string;$/m);
  });

  it("applies to dependency interfaces (VersionOfObjectRefStructure.$ref)", () => {
    expect(interfaceBody(read("DeckPlan.ts"), "VersionOfObjectRefStructure")).toMatch(/^\s*\$ref: string;$/m);
  });
});
