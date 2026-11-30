import { describe, it, expect, beforeAll } from "vitest";
import { buildTypeOverrides } from "../collapse.js";
import { defRole } from "../classify.js";
import { fake, flattenFake, buildXml } from "../data-faker.js";
import { flattenAllOf, buildExclSet } from "../schema-nav.js";
import {
  loadNetexLibrary,
  requireXsd,
  warmupXmllint,
  CORE,
  expectXsdValid,
  evalMapping,
  COLLAPSE_BOTH,
} from "./test-helpers.js";

requireXsd();
const netexLibrary = loadNetexLibrary();

// Pay xmllint cold-start cost once instead of in the first real test.
beforeAll(() => warmupXmllint(), 60_000);

// gen-vehicletype.sh exclude list
const VT_EXPLICIT = new Set([
  "$changed", "$compatibleWithVersionFrameVersionRef", "$created",
  "$dataSourceRef", "$derivedFromObjectRef", "$derivedFromVersionRef",
  "$modification", "$nameOfClass", "$status",
  "alternativeTexts", "ValidBetween", "validityConditions",
  "Extensions", "capacities", "FuelType", "TypeOfFuel",
]);

// Shared VehicleType fixtures (fake is pure/deterministic)
const vtAllProps = flattenAllOf(netexLibrary, "VehicleType");
const vtMock = fake(netexLibrary, "VehicleType");
const vtExclSet = buildExclSet(vtAllProps, { explicit: VT_EXPLICIT });

const TEST_ENTITIES = CORE
  .filter((e) => !!netexLibrary[e.name])
  .map((e) => ({ ...e, role: defRole(netexLibrary[e.name]) }));

// ── Group A: schema-shape roundtrip via generated mapping code ───────────────

describe.each(TEST_ENTITIES)("$name generated roundtrip (schema shape)", (entity) => {
  it("mapping code produces XSD-valid XML", { timeout: 60_000 }, () => {
    const shapeFn = evalMapping(netexLibrary, entity.name);
    const mock = fake(netexLibrary, entity.name);
    const xmlShape = shapeFn(mock);
    expectXsdValid(entity, buildXml(entity.name, xmlShape));
  });
});

// ── Group A+: with exclusions (VehicleType) ──────────────────────────────────

describe("VehicleType generated roundtrip with exclusions", () => {
  const vtEntity = CORE.find((e) => e.name === "VehicleType")!;

  it("mapping code with exclusions produces XSD-valid XML", { timeout: 60_000 }, () => {
    const shapeFn = evalMapping(netexLibrary, "VehicleType", { excludeProps: vtExclSet });
    const flat = flattenFake(netexLibrary, "VehicleType", vtMock, {
      excludeProps: vtExclSet, props: vtAllProps,
    });
    const xmlShape = shapeFn(flat);
    expectXsdValid(vtEntity, buildXml("VehicleType", xmlShape));
  });
});

// ── Group B: flattenFake shape assertions ────────────────────────────────────

describe("flattenFake", () => {
  describe("exclusions (VehicleType + gen-vehicletype.sh list)", () => {
    const flat = flattenFake(netexLibrary, "VehicleType", vtMock, {
      excludeProps: vtExclSet, props: vtAllProps,
    });

    it("strips excluded base attrs", () => {
      for (const k of ["$changed", "$modification", "$status", "$nameOfClass"]) {
        expect(flat, `expected ${k} absent`).not.toHaveProperty(k);
      }
    });

    it("strips excluded element props", () => {
      for (const k of ["alternativeTexts", "ValidBetween", "Extensions", "capacities", "FuelType"]) {
        expect(flat, `expected ${k} absent`).not.toHaveProperty(k);
      }
    });

    it("preserves $id and $version", () => {
      expect(flat.$id).toBe(vtMock.$id);
      expect(flat.$version).toBe(vtMock.$version);
    });

    it("preserves non-excluded domain props", () => {
      expect(flat.Name).toEqual(vtMock.Name);
      if ("Length" in vtMock) expect(flat.Length).toBe(vtMock.Length);
    });
  });

  describe("collection unwrapping", () => {
    const flat = flattenFake(netexLibrary, "VehicleType", vtMock, { props: vtAllProps });

    it.each(["keyList", "privateCodes"])("unwraps %s wrapper to flat array", (prop) => {
      if (!vtMock[prop]) return;
      const orig = vtMock[prop];
      if (typeof orig === "object" && !Array.isArray(orig)) {
        expect(Array.isArray(flat[prop]), `${prop} should be flat array`).toBe(true);
      }
    });

    it("preserves non-collection props unchanged", () => {
      expect(flat.$id).toBe(vtMock.$id);
      expect(flat.BrandingRef).toEqual(vtMock.BrandingRef);
    });
  });
});

// ── Group C: interface-shape roundtrip via generated mapping code ─────────────

describe.each(TEST_ENTITIES)("$name generated roundtrip (interface shape)", (entity) => {
  it("flattenFake → mapping code → xmllint", { timeout: 60_000 }, () => {
    const shapeFn = evalMapping(netexLibrary, entity.name);
    const raw = fake(netexLibrary, entity.name);
    const flat = flattenFake(netexLibrary, entity.name, raw);
    const xmlShape = shapeFn(flat);
    expectXsdValid(entity, buildXml(entity.name, xmlShape));
  });
});

// ── Group D: collapsed roundtrip (schema shape) ────────────────────────────

describe.each(TEST_ENTITIES)("$name collapsed roundtrip (schema shape)", (entity) => {
  it("collapsed mapping code produces XSD-valid XML", { timeout: 60_000 }, () => {
    const shapeFn = evalMapping(netexLibrary, entity.name, { collapse: COLLAPSE_BOTH });
    const mock = fake(netexLibrary, entity.name);
    const flat = flattenFake(netexLibrary, entity.name, mock, { collapse: COLLAPSE_BOTH });
    const xmlShape = shapeFn(flat);
    expectXsdValid(entity, buildXml(entity.name, xmlShape));
  });
});

// ── Group E: collapsed interface-shape roundtrip ───────────────────────────

describe.each(TEST_ENTITIES)("$name collapsed roundtrip (interface shape)", (entity) => {
  it("flattenFake(collapse) → collapsed mapping → xmllint", { timeout: 60_000 }, () => {
    const shapeFn = evalMapping(netexLibrary, entity.name, { collapse: COLLAPSE_BOTH });
    const raw = fake(netexLibrary, entity.name);
    const flat = flattenFake(netexLibrary, entity.name, raw, { collapse: COLLAPSE_BOTH });
    const xmlShape = shapeFn(flat);
    expectXsdValid(entity, buildXml(entity.name, xmlShape));
  });
});

// ── Collapsed-collection roundtrip: fill multi, 2 items per collection (#53) ──

// collapseCollections alone only overrides collection-role props
const collapsedCollections = (name: string): string[] =>
  [...buildTypeOverrides(netexLibrary, name, { collapseCollections: true }).keys()];

describe.each(TEST_ENTITIES)("$name collapsed-collection roundtrip (fill multi, 2 items per collection)", (entity) => {
  it("flattenFake and the collapsed mapping keep 2 items per collection; XSD-valid", { timeout: 60_000 }, () => {
    const shapeFn = evalMapping(netexLibrary, entity.name, { collapse: COLLAPSE_BOTH });
    const raw = fake(netexLibrary, entity.name, { fill: "multi" });
    const flat = flattenFake(netexLibrary, entity.name, raw, { collapse: COLLAPSE_BOTH });
    const xmlShape = shapeFn(flat);
    for (const k of collapsedCollections(entity.name)) {
      expect(flat[k], `${entity.name}.${k}`).toHaveLength(2);
      // the mapping must not drop items: one repeated child element, 2 occurrences
      const children = Object.values((xmlShape[k] ?? {}) as object).filter(Array.isArray);
      expect(children.map((c) => c.length), `${entity.name}.${k} in mapped XML shape`).toEqual([2]);
    }
    expectXsdValid(entity, buildXml(entity.name, xmlShape));
  });
});
