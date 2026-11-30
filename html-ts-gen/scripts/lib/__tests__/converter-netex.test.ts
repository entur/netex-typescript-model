/** L1 converter fidelity on real NeTEx output (generated-src/base), #57. */
import { describe, it, expect } from "vitest";
import type { Def } from "../types.js";
import { collectRequired, flattenAllOf } from "../schema-nav.js";
import { loadNetexLibrary } from "./test-helpers.js";

const lib = loadNetexLibrary();

const prop = (def: string, name: string): Def | undefined =>
  flattenAllOf(lib, def).find((p) => p.prop[0] === name)?.schema;

const bounds = (def: string, name: string) => {
  const p = prop(def, name);
  return { array: p?.type === "array", minItems: p?.minItems, maxItems: p?.maxItems };
};

describe("#52 repeating choice", () => {
  it("deckSpaces_RelStructure members are arrays", () => {
    expect(prop("deckSpaces_RelStructure", "DeckSpaceRef")?.type).toBe("array");
    expect(prop("deckSpaces_RelStructure", "DeckSpace_Dummy")?.type).toBe("array");
  });
});

describe("#55 bounds", () => {
  // minOccurs=2 sits on a choice of pos|pointProperty: each alternative's min restarts at 1
  it("LineStringType.pos is an unbounded array without minItems", () => {
    expect(bounds("LineStringType", "pos")).toEqual({ array: true, minItems: undefined, maxItems: undefined });
  });

  it("EnvelopeType.pos (element 2..2 in a choice) → minItems 2, maxItems 2", () => {
    expect(bounds("EnvelopeType", "pos")).toEqual({ array: true, minItems: 2, maxItems: 2 });
  });

  it("OperatingPeriod_VersionStructure.Season → maxItems 5", () => {
    expect(bounds("OperatingPeriod_VersionStructure", "Season")).toEqual({
      array: true,
      minItems: undefined,
      maxItems: 5,
    });
  });

  it("DayTypeAssignment_VersionStructure.TimebandRef → maxItems 5", () => {
    expect(bounds("DayTypeAssignment_VersionStructure", "TimebandRef").maxItems).toBe(5);
  });
});

describe("#18 / #54 required", () => {
  it("VersionOfObjectRefStructure requires ref", () => {
    expect(collectRequired(lib, "VersionOfObjectRefStructure").has("ref")).toBe(true);
  });

  it.each(["DeckPlan", "Vehicle", "VehicleType"])("%s requires id and stays an entity", (name) => {
    expect(collectRequired(lib, name).has("id")).toBe(true);
    expect(lib[name]["x-netex-role"]).toBe("entity");
  });
});

describe("#56 choice groups", () => {
  it("Timeband_VersionedChildStructure (TimeSpanGroup), innermost first", () => {
    expect(lib.Timeband_VersionedChildStructure.allOf?.[1]?.["x-netex-choice-groups"]).toEqual([
      { alts: [["StartTime"], ["StartEvent"]], required: false },
      { alts: [["EndTime"], ["EndEvent"]], required: false },
      { alts: [["EndTime", "EndEvent", "DayOffset"], ["Duration"]], required: true },
    ]);
  });
});
