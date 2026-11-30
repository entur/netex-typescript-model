/** #53 L2 step 1: `--collapse-collections` keeps occurrence-array children as arrays. */
import { describe, it, expect } from "vitest";
import { buildTypeOverrides, collapseColl, collapseCollAsRef } from "../collapse.js";
import { defRole, refTarget } from "../classify.js";
import { flattenAllOf } from "../schema-nav.js";
import type { NetexLibrary } from "../types.js";
import { loadNetexLibrary } from "./test-helpers.js";

const ref = (n: string) => ({ $ref: `#/definitions/${n}` });
const arr = (n: string) => ({ type: "array", items: ref(n) });

const mock: NetexLibrary = {
  Thing: { properties: { Name: { type: "string" } }, "x-netex-role": "entity" },
  Other: { properties: { Name: { type: "string" } }, "x-netex-role": "entity" },
  Thing_: { "x-netex-role": "abstract", "x-netex-sg-members": ["Thing", "Other"] },
  ThingRef: {
    properties: { ref: { type: "string", xml: { attribute: true } } },
    "x-netex-role": "reference",
    "x-netex-refTarget": "Thing",
  },
  AnyThingRef: {
    properties: { ref: { type: "string", xml: { attribute: true } } },
    "x-netex-role": "reference",
    "x-netex-refTarget": "Thing_",
  },
  things_RelStructure: { properties: { Thing: arr("Thing") }, "x-netex-role": "collection" },
  thingRefs_RelStructure: { properties: { ThingRef: arr("ThingRef") }, "x-netex-role": "collection" },
  anyThingRefs_RelStructure: { properties: { AnyThingRef: arr("AnyThingRef") }, "x-netex-role": "collection" },
  mixed_RelStructure: {
    // items wrapped in allOf, as the converter emits for documented elements
    properties: { ThingRef: arr("ThingRef"), Thing: { type: "array", items: { allOf: [ref("Thing")] } } },
    "x-netex-role": "collection",
  },
  oneThing_RelStructure: { properties: { Thing: ref("Thing") }, "x-netex-role": "collection" },
  oneThingRef_RelStructure: { properties: { ThingRef: ref("ThingRef") }, "x-netex-role": "collection" },
  Holder: {
    properties: {
      things: ref("things_RelStructure"),
      thingRefs: ref("thingRefs_RelStructure"),
      anyThingRefs: ref("anyThingRefs_RelStructure"),
      mixed: ref("mixed_RelStructure"),
      oneThing: ref("oneThing_RelStructure"),
      oneThingRef: ref("oneThingRef_RelStructure"),
    },
    "x-netex-role": "entity",
  },
};

describe("collapse-collections with array children (mock)", () => {
  const overrides = buildTypeOverrides(mock, "Holder", { collapseCollections: true });

  it.each([
    ["things", "Thing[]"],
    ["thingRefs", "Ref<'Thing'>[]"],
    ["anyThingRefs", "SimpleRef[]"],
    ["mixed", "Ref<'Thing'>[]"],
  ])("%s → %s", (prop, expected) => {
    expect(overrides.get(prop)).toBe(expected);
  });

  it.each([
    ["oneThing", "Thing"],
    ["oneThingRef", "Ref<'Thing'>"],
  ])("scalar child keeps scalar override: %s → %s", (prop, expected) => {
    expect(overrides.get(prop)).toBe(expected);
  });

  it("collapseColl resolves an entity-array child", () => {
    expect(collapseColl(mock, "things", ref("things_RelStructure"))).toMatchObject({ target: "Thing", childKey: "Thing" });
  });

  it("collapseCollAsRef resolves a Ref-array child", () => {
    expect(collapseCollAsRef(mock, "thingRefs", ref("thingRefs_RelStructure")))
      .toMatchObject({ entityName: "Thing", refChildKey: "ThingRef" });
  });
});

describe("collapse-collections with array children (real schema)", () => {
  const lib = loadNetexLibrary();

  /** Overrides on collection-role props only. */
  const collOverrides = (name: string): Map<string, string> => {
    const all = buildTypeOverrides(lib, name, { collapseRefs: true, collapseCollections: true });
    return new Map(
      flattenAllOf(lib, name)
        .filter((p) => defRole(lib[refTarget(p.schema) ?? ""]) === "collection" && all.has(p.prop[1]))
        .map((p) => [p.prop[1], all.get(p.prop[1])!]),
    );
  };

  it.each(["DeckPlan", "Vehicle", "VehicleType", "Deck"])("%s: every collapsed collection is an array", (name) => {
    const ov = collOverrides(name);
    expect(ov.size).toBeGreaterThan(0);
    for (const [k, v] of ov) expect(v, k).toMatch(/\[\]$/);
  });

  it.each([
    ["DeckPlan", "decks", "Deck[]"],
    ["DeckPlan", "deckLevels", "DeckLevel[]"],
    ["Deck", "deckSpaces", "SimpleRef[]"],
    ["Vehicle", "equipmentProfiles", "Ref<'VehicleEquipmentProfile'>[]"],
    ["VehicleType", "canCarry", "Ref<'PassengerCarryingRequirement'>[]"],
  ])("%s.%s → %s", (name, prop, expected) => {
    expect(collOverrides(name).get(prop)).toBe(expected);
  });
});
