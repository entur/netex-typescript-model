/**
 * L1 converter fidelity on small fixture XSDs (json-schema/test-fixtures/<case>/), #57.
 * Asserts only the #57 output-contract keys, never whole-definition equality.
 */
import { describe, it, expect, beforeAll } from "vitest";
import { join } from "node:path";
import type { Def, NetexLibrary } from "../types.js";
import { collectRequired, flattenAllOf } from "../schema-nav.js";
import { converterMissing, runConverter, fixturesDir } from "./test-helpers.js";

const CASES = ["repeat", "required", "restriction", "bounds", "choice"] as const;
const GROUPS = "x-netex-choice-groups";

const skip = converterMissing();
if (skip) console.warn(`converter-fixtures: skipped, ${skip}`);

const libs = {} as Record<(typeof CASES)[number], NetexLibrary>;

/** Own-or-inherited property schema by raw (XSD) name. */
const prop = (lib: NetexLibrary, def: string, name: string): Def | undefined =>
  flattenAllOf(lib, def).find((p) => p.prop[0] === name)?.schema;

/** Choice groups on the def itself and its allOf entries (not inherited). */
const ownGroups = (def: Def): unknown[] => [def, ...(def.allOf ?? [])].flatMap((s: Def) => s[GROUPS] ?? []);

const isArr = (lib: NetexLibrary, def: string, name: string) => prop(lib, def, name)?.type === "array";

describe.skipIf(!!skip)("converter fixtures", () => {
  beforeAll(() => {
    for (const c of CASES) libs[c] = runConverter(join(fixturesDir, c)).definitions;
  }, 120_000);

  describe("#52 repeated containers → arrays", () => {
    it.each([
      ["ElemMax", ["A"]],
      ["ChoiceUnb", ["Ref", "B"]],
      ["ChoiceTop", ["C1", "C2"]],
      ["ChoiceBounded", ["D1", "D2"]],
      ["ChoiceNested", ["E1", "E2", "E3"]],
      ["SeqMax", ["F1", "F2"]],
      ["GroupMax", ["G1", "G2"]],
      ["GroupInChoice", ["H", "G1", "G2"]],
    ])("%s: %j are arrays", (def, names) => {
      const lib = libs.repeat;
      expect(names.filter((n) => !isArr(lib, def, n))).toEqual([]);
    });

    it("array items keep the element type", () => {
      expect(prop(libs.repeat, "ChoiceUnb", "Ref")?.items).toEqual({ $ref: "#/definitions/Ref" });
      expect(prop(libs.repeat, "GroupMax", "G1")?.items).toMatchObject({ type: "string" });
    });

    it("controls stay single: unrelated sibling, single choice, child of a repeated element", () => {
      const lib = libs.repeat;
      expect(isArr(lib, "ChoiceUnb", "Sib")).toBe(false);
      expect(isArr(lib, "Controls", "S1")).toBe(false);
      expect(isArr(lib, "Controls", "S2")).toBe(false);
      const rep = prop(lib, "Controls", "Rep");
      expect(rep?.type).toBe("array");
      expect(rep?.items?.properties?.Inner?.type).toBe("string");
    });

    it("sibling of a repeating choice stays required", () => {
      expect(collectRequired(libs.repeat, "ChoiceUnb").has("Sib")).toBe(true);
    });

    it("sequence minOccurs=0 and group ref minOccurs=0 do not leak required", () => {
      expect([...collectRequired(libs.repeat, "OptContainers")]).toEqual(["Must"]);
    });

    it("repeating choices get no x-netex-choice", () => {
      expect(prop(libs.repeat, "ChoiceUnb", "B")?.["x-netex-choice"]).toBeUndefined();
      expect(ownGroups(libs.repeat.ChoiceUnb)).toEqual([]);
    });
  });

  describe("#18 attribute use=required", () => {
    it.each([
      ["Direct", ["id"], ["opt", "dflt", "Name"]],
      ["ViaGroup", ["gid"], ["gopt"]],
      ["Simple", ["ref"], ["lang"]],
      ["Extended", ["id", "extId"], ["opt", "dflt"]],
    ])("%s requires %j, not %j", (def, req, opt) => {
      const got = collectRequired(libs.required, def);
      expect(req.filter((n) => !got.has(n)), "missing required").toEqual([]);
      expect(opt.filter((n) => got.has(n)), "wrongly required").toEqual([]);
    });

    it("every required name is a property key", () => {
      const lib = libs.required;
      const dangling = Object.keys(lib).flatMap((def) => {
        const keys = new Set(flattenAllOf(lib, def).map((p) => p.prop[0]));
        return [...collectRequired(lib, def)].filter((r) => !keys.has(r)).map((r) => `${def}.${r}`);
      });
      expect(dangling).toEqual([]);
    });
  });

  describe("#54 complexContent restriction", () => {
    it("Tight → allOf [baseRef, { required }]", () => {
      const def = libs.restriction.Tight;
      expect(def.allOf?.[0]).toEqual({ $ref: "#/definitions/Base" });
      const req = collectRequired(libs.restriction, "Tight");
      expect([...req].sort()).toEqual(expect.arrayContaining(["Name", "id"]));
      expect(req.has("Note") || req.has("version")).toBe(false);
    });

    it("restriction particles are not re-emitted as properties", () => {
      const props = (libs.restriction.Tight.allOf ?? []).filter((e: Def) => e.properties);
      expect(props).toEqual([]);
    });

    it("inline element restriction (DeckPlan shape) requires id only", () => {
      const def = libs.restriction.TightEl;
      expect(def.allOf?.[0]).toEqual({ $ref: "#/definitions/Base" });
      const req = collectRequired(libs.restriction, "TightEl");
      expect(req.has("id")).toBe(true);
      expect(req.has("Name")).toBe(false);
    });

    it("base keeps its own required; nothing-tightened restriction stays a bare $ref", () => {
      expect(collectRequired(libs.restriction, "Base").has("id")).toBe(false);
      expect(libs.restriction.Loose.$ref).toBe("#/definitions/Base");
      expect(libs.restriction.Loose.allOf).toBeUndefined();
    });
  });

  describe("#55 minItems / maxItems", () => {
    const bounds = (name: string, lib = libs.bounds, def = "Bounds") => {
      const p = prop(lib, def, name);
      return { array: p?.type === "array", minItems: p?.minItems, maxItems: p?.maxItems };
    };

    it.each([
      ["Max2", undefined, 2],
      ["Max5", undefined, 5],
      ["Min2", 2, undefined],
      ["Unb", undefined, undefined],
      ["Mul", undefined, 6],
      ["UnbOuter", undefined, undefined],
      ["UnbInner", undefined, undefined],
      ["MinMul", 4, 4],
      ["OptMin", 2, undefined],
      ["Alt1", undefined, 4],
      ["Alt2", undefined, 4],
      ["Pair", 2, 2],
    ])("%s → minItems %s, maxItems %s", (name, minItems, maxItems) => {
      expect(bounds(name)).toEqual({ array: true, minItems, maxItems });
    });

    it("bounded repeating choice → maxItems", () => {
      expect(bounds("D1", libs.repeat, "ChoiceBounded")).toEqual({ array: true, minItems: undefined, maxItems: 3 });
    });

    it("required follows the absolute min (optional container, choice alternatives → 0)", () => {
      const req = collectRequired(libs.bounds, "Bounds");
      expect(["Max2", "Min2", "Unb", "MinMul"].filter((n) => !req.has(n)), "missing").toEqual([]);
      expect(["Max5", "OptMin", "Alt1", "Alt2", "Lone", "Pair"].filter((n) => req.has(n)), "leaked").toEqual([]);
      expect(isArr(libs.bounds, "Bounds", "Lone")).toBe(false);
    });
  });

  describe("#56 x-netex-choice-groups", () => {
    const g = (def: string) => ownGroups(libs.choice[def]);

    it.each([
      ["TopChoice", [{ alts: [["A"], ["B"]], required: true }]],
      ["OptChoice", [{ alts: [["A"], ["B"]], required: false }]],
      ["SeqAlt", [{ alts: [["A"], ["B", "C"]], required: true }]],
      // innermost first; the inner choice is an alternative, so its absolute min is 0
      ["Nested", [{ alts: [["B"], ["C"]], required: false }, { alts: [["A"], ["B", "C"]], required: true }]],
      ["GroupAlt", [{ alts: [["A"], ["G1", "G2"]], required: true }]],
      ["InRepeating", []],
    ])("%s", (def, expected) => {
      expect(g(def)).toEqual(expected);
    });

    it("groups sit on the schema object holding properties (extension allOf entry)", () => {
      const entry = libs.choice.Extended.allOf?.find((e: Def) => e.properties);
      expect(entry?.[GROUPS]).toEqual([{ alts: [["P"], ["Q"]], required: true }]);
    });

    it("x-netex-choice keeps its flat shape and goes on exactly the grouped choices", () => {
      const xc = (def: string, n: string) => prop(libs.choice, def, n)?.["x-netex-choice"];
      expect(xc("TopChoice", "A")).toEqual(["A", "B"]);
      expect(xc("SeqAlt", "C")).toEqual(["A", "B", "C"]);
      expect(xc("Extended", "P")).toEqual(["P", "Q"]);
      expect(xc("InRepeating", "B")).toBeUndefined();
    });

    it("members of a choice inside a repeating choice are arrays", () => {
      expect(["A", "B", "C"].filter((n) => !isArr(libs.choice, "InRepeating", n))).toEqual([]);
    });
  });
});
