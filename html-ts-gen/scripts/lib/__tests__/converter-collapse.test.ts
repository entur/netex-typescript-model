/** --collapse pass on the Vehicle sub-graph (port of the old json-schema/test-collapse.py), #57. */
import { describe, it, expect, beforeAll } from "vitest";
import { dirname } from "node:path";
import type { NetexLibrary } from "../types.js";
import { deref } from "../util.js";
import { collectRequired } from "../schema-nav.js";
import { collectChoiceGroups } from "../data-faker.js";
import { assemblyConfig, converterMissing, requireXsd, runConverter, xsdRoot } from "./test-helpers.js";

const ROOT = "Vehicle";
const REF_PREFIX = "#/definitions/";

const skip = converterMissing();
if (skip) console.warn(`converter-collapse: skipped, ${skip}`);

/** Every `#/definitions/X` target reachable inside a value. */
const refs = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.flatMap(refs)
    : v && typeof v === "object"
      ? Object.entries(v).flatMap(([k, x]) =>
          k === "$ref" && typeof x === "string" && x.startsWith(REF_PREFIX) ? [deref(x)] : refs(x),
        )
      : [];

describe.skipIf(!!skip)(`--collapse on --sub-graph ${ROOT}`, () => {
  let before: NetexLibrary, after: NetexLibrary, collapsedCount: unknown;

  beforeAll(() => {
    requireXsd();
    const base = [assemblyConfig, "--sub-graph", ROOT];
    before = runConverter(dirname(xsdRoot), base).definitions;
    const out = runConverter(dirname(xsdRoot), [...base, "--collapse"]);
    after = out.definitions;
    collapsedCount = out["x-netex-collapsed"];
  }, 300_000);

  const reduced = () => Object.keys(after).filter((n) => after[n]["x-netex-reduced"]);
  const allRefs = () => new Set(Object.values(after).flatMap(refs));

  it("def count does not increase", () => {
    expect(Object.keys(after).length).toBeLessThanOrEqual(Object.keys(before).length);
  });

  it("no broken $ref", () => {
    expect([...allRefs()].filter((r) => !after[r])).toEqual([]);
  });

  it("no removed def is still referenced", () => {
    const live = allRefs();
    expect(Object.keys(before).filter((n) => !after[n] && live.has(n))).toEqual([]);
  });

  it("x-netex-collapsed equals the number of collapsed defs", () => {
    expect(reduced().length).toBeGreaterThan(0);
    expect(collapsedCount).toBe(reduced().length);
  });

  it("collapsed defs keep their pre-collapse required set", () => {
    const lost = reduced().flatMap((n) => {
      const got = collectRequired(after, n);
      return [...collectRequired(before, n)].filter((r) => !got.has(r)).map((r) => `${n}.${r}`);
    });
    expect(lost).toEqual([]);
  });

  it("collapsed defs keep their pre-collapse choice groups", () => {
    const lost = reduced().filter(
      (n) => collectChoiceGroups(after, n).length < collectChoiceGroups(before, n).length,
    );
    expect(lost).toEqual([]);
  });
});

