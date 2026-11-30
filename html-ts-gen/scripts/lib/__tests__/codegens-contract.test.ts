/** #53 L2: `strictRequired` (#18) and `@minItems`/`@maxItems` JSDoc (#55) in `generateInterface`. */
import { describe, it, expect } from "vitest";
import { generateInterface } from "../codegens.js";
import type { NetexLibrary } from "../types.js";
import { loadNetexLibrary } from "./test-helpers.js";

const ref = (n: string) => ({ $ref: `#/definitions/${n}` });
const plain = (lib: NetexLibrary, name: string, extra?: object) =>
  generateInterface(lib, name, { html: false, ...extra }).text;
const escRe = (s: string) => s.replace(/[$.*+?()[\]{}|^\\]/g, "\\$&");

/**
 * The JSDoc block directly above a property line (empty when there is none).
 * @param {string} text Generated interface text.
 * @param {string} prop Canonical property name.
 * @returns {string} The comment lines above `prop`, joined.
 */
function docAbove(text: string, prop: string): string {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => new RegExp(`^\\s*${escRe(prop)}\\??: `).test(l));
  expect(i, `property ${prop} not found`).toBeGreaterThan(-1);
  const isDoc = (l: string) => /^\s*(\/\*\*|\*)/.test(l);
  const start = lines.slice(0, i).findLastIndex((l) => !isDoc(l)) + 1;
  return lines.slice(start, i).join("\n");
}

const mock: NetexLibrary = {
  BaseStructure: {
    properties: {
      id: { type: "string", xml: { attribute: true } },
      version: { type: "string", xml: { attribute: true } },
      Name: { type: "string" },
    },
    required: ["id"],
    "x-netex-role": "structure",
  },
  Thing_VersionStructure: {
    allOf: [
      ref("BaseStructure"),
      {
        properties: {
          Code: { type: "string" },
          Note: { type: "string" },
          Tags: { type: "array", items: { type: "string" }, minItems: 2, maxItems: 4 },
          Seasons: { type: "array", items: { type: "string" }, maxItems: 5, description: "Seasons." },
          Plain: { type: "array", items: { type: "string" } },
        },
        required: ["Code"],
      },
    ],
    "x-netex-role": "structure",
  },
  // complexContent restriction shape: required on a bare allOf entry
  Thing: { allOf: [ref("Thing_VersionStructure"), { required: ["Name"] }], "x-netex-role": "entity" },
};

// ── #18 strictRequired ───────────────────────────────────────────────────────

describe("generateInterface strictRequired (mock)", () => {
  const strict = plain(mock, "Thing", { strictRequired: true });

  it.each([["$id"], ["Code"], ["Name"]])("required %s has no ?", (p) => {
    expect(strict).toMatch(new RegExp(`^\\s*${escRe(p)}: `, "m"));
  });

  it.each([["$version"], ["Note"], ["Tags"]])("optional %s keeps ?", (p) => {
    expect(strict).toMatch(new RegExp(`^\\s*${escRe(p)}\\?: `, "m"));
  });

  it("default stays all-optional", () => {
    expect(plain(mock, "Thing")).not.toMatch(/^\s*[$\w]+: /m);
  });
});

describe("generateInterface strictRequired (real schema)", () => {
  const lib = loadNetexLibrary();

  it.each([
    ["DeckPlan", "$id: string;"],
    ["VehicleType", "$id: string;"],
    ["VersionOfObjectRefStructure", "$ref: string;"],
  ])("%s has `%s`", (name, line) => {
    expect(plain(lib, name, { strictRequired: true })).toMatch(new RegExp(`^\\s*${escRe(line)}$`, "m"));
  });

  it("default DeckPlan keeps `$id?: string;`", () => {
    expect(plain(lib, "DeckPlan")).toMatch(/^\s*\$id\?: string;$/m);
  });
});

// ── #55 bounds as JSDoc ──────────────────────────────────────────────────────

describe("generateInterface @minItems/@maxItems (mock)", () => {
  const text = plain(mock, "Thing");

  it("emits both bounds", () => {
    const doc = docAbove(text, "Tags");
    expect(doc).toContain("@minItems 2");
    expect(doc).toContain("@maxItems 4");
  });

  it("emits only the bound present", () => {
    const doc = docAbove(text, "Seasons");
    expect(doc).toContain("@maxItems 5");
    expect(doc).not.toContain("@minItems");
  });

  it("emits nothing for an unbounded array", () => {
    expect(docAbove(text, "Plain")).not.toMatch(/@(min|max)Items/);
  });
});

describe("generateInterface @minItems/@maxItems (real schema)", () => {
  const lib = loadNetexLibrary();

  it("OperatingPeriod_VersionStructure.Season: @maxItems 5 only", () => {
    const doc = docAbove(plain(lib, "OperatingPeriod_VersionStructure"), "Season");
    expect(doc).toContain("@maxItems 5");
    expect(doc).not.toContain("@minItems");
  });

  it("EnvelopeType.pos: @minItems 2 and @maxItems 2", () => {
    const doc = docAbove(plain(lib, "EnvelopeType"), "pos");
    expect(doc).toContain("@minItems 2");
    expect(doc).toContain("@maxItems 2");
  });

  it("DayTypeAssignment_VersionStructure.TimebandRef: @maxItems 5", () => {
    expect(docAbove(plain(lib, "DayTypeAssignment_VersionStructure"), "TimebandRef")).toContain("@maxItems 5");
  });

  it("HTML output carries the bound too", () => {
    expect(generateInterface(lib, "OperatingPeriod_VersionStructure").text).toContain("@maxItems 5");
  });
});
