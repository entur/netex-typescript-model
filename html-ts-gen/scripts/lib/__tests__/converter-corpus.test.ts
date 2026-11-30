/**
 * Corpus counts (#57): walk the XSD DOM of every file behind generated-src/base and compare
 * occurrence math against the converter output. Tags are matched by local name
 * (removeNSPrefix), because GML uses unprefixed XSD tags.
 */
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { XMLParser } from "fast-xml-parser";
import type { Def } from "../types.js";
import { loadNetexLibrary, ownSchemas, requireXsd, xsdRoot } from "./test-helpers.js";

const PARTICLES = new Set(["element", "sequence", "choice", "group", "all", "any"]);
const SAMPLE = 10;

interface N {
  tag: string;
  attrs: Record<string, string>;
  kids: N[];
}
/** Effective occurrence: absolute min (required), min once present (minItems), max (arrays). */
interface Occ {
  amin: number;
  pmin: number;
  max: number;
}
interface Particle extends Occ {
  name: string;
  repeated: boolean;
}

requireXsd();
const lib = loadNetexLibrary();
const root = dirname(xsdRoot);
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "", removeNSPrefix: true, preserveOrder: true });

const toN = (raw: Record<string, any>[]): N[] =>
  raw.flatMap((o) => {
    const tag = Object.keys(o).find((k) => k !== ":@");
    return !tag || tag === "#text" ? [] : [{ tag, attrs: o[":@"] ?? {}, kids: toN(o[tag]) }];
  });

const local = (q: string) => q.slice(q.indexOf(":") + 1);
const kid = (n: N, tag: string) => n.kids.find((k) => k.tag === tag);

const topOf = (f: string): N[] =>
  toN(parser.parse(readFileSync(join(root, f), "utf-8"))).find((n) => n.tag === "schema")?.kids ?? [];

// The converter loads every XSD, so base types can use groups from files that own no base def.
const allFiles = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".xsd")).sort();
const tops = new Map(allFiles.map((f) => [f, topOf(f)] as const));

// shortcut: first definition wins in sorted path order, not the converter's include order; matters only for duplicate group names.
const groups = [...tops.values()]
  .flatMap((top) => top.filter((n) => n.tag === "group" && n.attrs.name))
  .reduce((m, n) => (m.has(n.attrs.name) ? m : m.set(n.attrs.name, n)), new Map<string, N>());

const files = [...new Set(Object.values(lib).map((d) => d["x-netex-source"] as string).filter(Boolean))];
const schemas = files.map((f) => ({ file: f, top: tops.get(f) ?? topOf(f) }));

/** A named group's body; throws on an unknown ref so a missing group can't silently empty a walk. */
const groupBody = (ref: string): N[] => {
  const g = groups.get(local(ref));
  if (!g) throw new Error(`unknown group ref '${ref}'`);
  return g.kids;
};

/** Top-level complexTypes plus elements with an inline complexType, keyed to the def they produce. */
const types = schemas.flatMap((s) =>
  s.top.flatMap((n) => {
    const ct = n.tag === "complexType" ? n : n.tag === "element" ? kid(n, "complexType") : undefined;
    const name = n.attrs.name;
    return ct && name && lib[name]?.["x-netex-source"] === s.file ? [{ name, ct }] : [];
  }),
);

/** Particle container of a complexType; restriction bodies emit no properties, simpleContent has none. */
const content = (ct: N): N | undefined => {
  const cc = kid(ct, "complexContent");
  return cc ? kid(cc, "extension") : kid(ct, "simpleContent") ? undefined : ct;
};

const occurs = (n: N, ctx: Occ): Occ => {
  const min = Number(n.attrs.minOccurs ?? 1);
  const max = n.attrs.maxOccurs === "unbounded" ? Infinity : Number(n.attrs.maxOccurs ?? 1);
  return { amin: ctx.amin * min, pmin: ctx.pmin * Math.max(min, 1), max: ctx.max * max };
};

/** Element particles and qualifying choices below `n`, with occurrence products. */
function walk(n: N, ctx: Occ, rep: boolean): { parts: Particle[]; choices: number } {
  if (n.attrs.maxOccurs === "0" || n.tag === "any") return { parts: [], choices: 0 };
  const eff = occurs(n, ctx);
  if (n.tag === "element") return { parts: [{ name: local(n.attrs.name ?? n.attrs.ref), repeated: rep, ...eff }], choices: 0 };
  const repHere = rep || n.attrs.maxOccurs === "unbounded" || Number(n.attrs.maxOccurs ?? 1) > 1;
  const body = n.tag === "group" ? groupBody(n.attrs.ref ?? "") : n.kids;
  const alts = body.filter((k) => PARTICLES.has(k.tag));
  const multi = n.tag === "choice" && alts.length > 1;
  const altCtx: Occ = multi ? { amin: 0, pmin: 1, max: eff.max } : eff;
  const subs = alts.map((a) => walk(a, altCtx, repHere));
  const nonEmpty = subs.filter((s) => s.parts.length > 0).length;
  const own = multi && eff.max <= 1 && nonEmpty > 1 ? 1 : 0;
  return { parts: subs.flatMap((s) => s.parts), choices: own + subs.reduce((a, s) => a + s.choices, 0) };
}

const ownProps = (d: Def): Record<string, Def> =>
  Object.assign({}, ...ownSchemas(d).map((s) => s.properties ?? {}));

const ONE: Occ = { amin: 1, pmin: 1, max: 1 };
const rows = types.map(({ name, ct }) => {
  const walked = (content(ct)?.kids ?? []).filter((k) => PARTICLES.has(k.tag)).map((k) => walk(k, ONE, false));
  const parts = walked.flatMap((r) => r.parts);
  const choices = walked.reduce((a, r) => a + r.choices, 0);
  const counts = parts.reduce((m, p) => m.set(p.name, (m.get(p.name) ?? 0) + 1), new Map<string, number>());
  const props = ownProps(lib[name]);
  // A name repeated within one type merges into one property; its expected shape is ambiguous, so skip it.
  const unique = parts.filter((p) => counts.get(p.name) === 1 && props[p.name]);
  const groupCount = ownSchemas(lib[name]).reduce((a, s) => a + (s["x-netex-choice-groups"]?.length ?? 0), 0);
  return { name, unique: unique.map((p) => ({ ...p, prop: props[p.name] })), choices, groupCount };
});

const all = rows.flatMap((r) => r.unique.map((p) => ({ ...p, def: r.name })));
const show = (xs: string[]) => `${xs.length} mismatches, e.g.\n${xs.slice(0, SAMPLE).join("\n")}`;

describe("corpus counts (base XSD DOM vs generated-src/base)", () => {
  it("element particles under repeating containers → array props", () => {
    const rep = all.filter((p) => p.repeated);
    expect(rep.length).toBeGreaterThan(0);
    const bad = rep.filter((p) => p.prop.type !== "array").map((p) => `${p.def}.${p.name}`);
    expect(bad, show(bad)).toEqual([]);
  });

  it("bounded maxOccurs → maxItems, minOccurs > 1 → minItems", () => {
    const arr = all.filter((p) => p.max > 1);
    expect(arr.some((p) => Number.isFinite(p.max))).toBe(true);
    const bad = arr
      .filter(
        (p) =>
          p.prop.maxItems !== (Number.isFinite(p.max) ? p.max : undefined) ||
          p.prop.minItems !== (p.pmin > 1 ? p.pmin : undefined),
      )
      .map((p) => `${p.def}.${p.name} want ${p.pmin}..${p.max} got ${p.prop.minItems}..${p.prop.maxItems}`);
    expect(bad, show(bad)).toEqual([]);
  });

  it("multi-particle non-repeating choices → one x-netex-choice-groups entry each", () => {
    expect(rows.reduce((a, r) => a + r.choices, 0)).toBeGreaterThan(0);
    const bad = rows.filter((r) => r.choices !== r.groupCount).map((r) => `${r.name} want ${r.choices} got ${r.groupCount}`);
    expect(bad, show(bad)).toEqual([]);
  });
});
