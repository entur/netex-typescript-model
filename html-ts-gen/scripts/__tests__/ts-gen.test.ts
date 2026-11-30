/** #53 L2: ts-gen CLI output — collapsed arrays, --strict-required (#18), strict-lint clean (#42). */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ts from "typescript";

const PKG_DIR = resolve(import.meta.dirname, "../..");
const BIN = join(PKG_DIR, "node_modules/.bin");
const TARGETS = ["Vehicle", "VehicleType", "DeckPlan"];
const COLLAPSE = ["--collapse-refs", "--collapse-collections"];
const STRICT_LINT = [
  "--noEmit", "--strict", "--noUnusedLocals", "--noUnusedParameters", "--skipLibCheck", "--target", "ES2022",
];
const TIMEOUT = 300_000, MAX_BUFFER = 64 * 1024 * 1024;

type Sh = { ok: boolean; out: string };
type Run = Sh & { dir: string; lint: Sh };

/**
 * Run a command without blocking, so independent runs overlap.
 * @param {string} cmd Executable path.
 * @param {string[]} args Arguments.
 * @param {string} cwd Working directory.
 * @returns {Promise<Sh>} Exit success and combined output.
 */
const sh = (cmd: string, args: string[], cwd: string): Promise<Sh> =>
  new Promise((res) =>
    execFile(cmd, args, { cwd, maxBuffer: MAX_BUFFER }, (err, stdout, stderr) => res({ ok: !err, out: `${stdout}${stderr}` })),
  );

/**
 * Run ts-gen for TARGETS into a fresh temp dir (ts-gen type-checks each file with `--strict`),
 * then tsc the output with the strict-lint flags.
 * @param {string[]} flags Extra ts-gen flags.
 * @returns {Promise<Run>} Output dir, ts-gen result and strict-lint result.
 */
async function tsGen(flags: string[]): Promise<Run> {
  const dir = mkdtempSync(join(tmpdir(), "ts-gen-"));
  const gen = await sh(join(BIN, "tsx"), ["scripts/ts-gen.ts", "--dest-dir", dir, ...flags, ...TARGETS], PKG_DIR);
  const lint = gen.ok ? await sh(join(BIN, "tsc"), [...STRICT_LINT, ...readdirSync(dir)], dir) : gen;
  return { dir, ...gen, lint };
}

/** Line numbers of `any` keywords (type positions only; comments and strings never match). */
const anyLines = (path: string): number[] => {
  const src = ts.createSourceFile(path, readFileSync(path, "utf-8"), ts.ScriptTarget.ES2022, true);
  const hits: number[] = [];
  const visit = (n: ts.Node): void => {
    if (n.kind === ts.SyntaxKind.AnyKeyword) hits.push(src.getLineAndCharacterOfPosition(n.getStart()).line + 1);
    n.forEachChild(visit);
  };
  visit(src);
  return hits;
};

/** Body of `export interface <name> { ... }`, or "" if absent. */
const interfaceBody = (src: string, name: string): string =>
  src.match(new RegExp(`export interface ${name} \\{\\n([\\s\\S]*?)\\n\\}`))?.[1] ?? "";

// Started at collection so the three ts-gen runs overlap
const pending = { plain: tsGen([]), collapsed: tsGen(COLLAPSE), strict: tsGen(["--strict-required"]) };
afterAll(async () => {
  for (const r of await Promise.all(Object.values(pending))) rmSync(r.dir, { recursive: true, force: true });
});

describe.each([{ variant: "plain" as const }, { variant: "collapsed" as const }])("ts-gen $variant", ({ variant }) => {
  let run: Run;
  const files = TARGETS.flatMap((t) => [`${t}.ts`, `${t}-mapping.ts`]);

  beforeAll(async () => {
    run = await pending[variant];
  }, TIMEOUT);

  it("generates and type-checks", () => {
    expect(run.ok, run.out).toBe(true);
  });

  it("strict-lint tsc passes", () => {
    expect(run.lint.ok, run.lint.out).toBe(true);
  });

  it.each(files)("%s compiles with --noUnusedLocals --noUnusedParameters", (f) => {
    expect(run.lint.out.split("\n").filter((l) => l.startsWith(`${f}(`))).toEqual([]);
  });

  it.each(TARGETS)("%s.ts has no `any` type", (t) => {
    expect(anyLines(join(run.dir, `${t}.ts`))).toEqual([]);
  });

  it.runIf(variant === "collapsed")("Deck.deckSpaces is an array", () => {
    const deck = interfaceBody(readFileSync(join(run.dir, "DeckPlan.ts"), "utf-8"), "Deck");
    expect(deck).toMatch(/^\s*deckSpaces\?: \S+\[\];$/m);
  });
});

describe("ts-gen --strict-required", () => {
  let run: Run;
  const read = (f: string) => readFileSync(join(run.dir, f), "utf-8");

  beforeAll(async () => {
    run = await pending.strict;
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
