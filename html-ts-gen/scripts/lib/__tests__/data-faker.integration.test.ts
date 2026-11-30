import { describe, it, expect } from "vitest";
import { fake, serialize } from "../data-faker.js";
import { collapseColl, collapseCollAsRef } from "../collapse.js";
import { collectRequired, flattenAllOf } from "../schema-nav.js";
import { loadNetexLibrary, CORE } from "./test-helpers.js";

const lib = loadNetexLibrary();
const vtMock = fake(lib, "VehicleType");

describe("fake — VehicleType (real schema)", () => {

  it("has $id containing VehicleType", () => {
    expect(vtMock.$id).toContain("VehicleType");
  });

  it("has $version set to '1'", () => {
    expect(vtMock.$version).toBe("1");
  });

  it("has TransportMode as a valid enum value", () => {
    expect(typeof vtMock.TransportMode).toBe("string");
    expect((vtMock.TransportMode as string).length).toBeGreaterThan(0);
  });

  it("has LowFloor as a boolean", () => {
    expect(typeof vtMock.LowFloor).toBe("boolean");
  });

  it("has BrandingRef as ref-pattern object", () => {

    const ref = vtMock.BrandingRef as Record<string, unknown>;
    expect(ref).toBeDefined();
    expect(typeof ref.value).toBe("string");
    expect(typeof ref.$ref).toBe("string");
  });

  it("has PropulsionTypes as array with enum value", () => {

    const pt = vtMock.PropulsionTypes;
    expect(Array.isArray(pt)).toBe(true);
    expect((pt as unknown[]).length).toBeGreaterThan(0);
    expect(typeof (pt as unknown[])[0]).toBe("string");
  });

  it("has $nameOfClass matching the entity name (XML attribute)", () => {

    expect(vtMock.$nameOfClass).toBe("VehicleType");
  });

  it("includes properties from all 5 inherited origins", () => {


    // EntityStructure
    expect(vtMock.$id).toBeDefined();
    expect(vtMock.$nameOfClass).toBeDefined();

    // EntityInVersionStructure
    expect(vtMock.$version).toBeDefined();
    expect(vtMock.$created).toBeDefined();
    expect(vtMock.$changed).toBeDefined();
    expect(vtMock.$modification).toBeDefined();

    // DataManagedObjectStructure
    expect(vtMock.BrandingRef).toBeDefined();

    // TransportType_VersionStructure
    expect(vtMock.TransportMode).toBeDefined();
    expect(vtMock.PrivateCode).toBeDefined();
    expect(vtMock.Name).toBeDefined();
    expect(Array.isArray(vtMock.Name)).toBe(true);

    // VehicleType_VersionStructure
    expect(vtMock.LowFloor).toBeDefined();
    expect(vtMock.Length).toBeDefined();
    expect(vtMock.PropulsionTypes).toBeDefined();
    expect(vtMock.FuelTypes).toBeDefined();
  });

  it("fills Name as TextType[] array with value and $lang (shallow-complex via mixed-unwrap)", () => {

    expect(Array.isArray(vtMock.Name)).toBe(true);
    const item = (vtMock.Name as Record<string, unknown>[])[0];
    expect(item).toBeDefined();
    expect("value" in item).toBe(true);
    expect("$lang" in item).toBe(true);
  });

  it("fills Description as TextType[] (same shallow-complex path as Name)", () => {

    expect(Array.isArray(vtMock.Description)).toBe(true);
  });

  it("fills keyList as wrapper with KeyValue child array", () => {

    const wrapper = vtMock.keyList as Record<string, unknown>;
    expect(wrapper).toBeDefined();
    expect(typeof wrapper).toBe("object");
    expect(Array.isArray(wrapper.KeyValue)).toBe(true);
    const item = (wrapper.KeyValue as Record<string, unknown>[])[0];
    expect(item).toBeDefined();
    expect("Key" in item).toBe(true);
    expect("Value" in item).toBe(true);
  });

  it("fills privateCodes as wrapper with PrivateCode child array", () => {

    const wrapper = vtMock.privateCodes as Record<string, unknown>;
    expect(wrapper).toBeDefined();
    expect(typeof wrapper).toBe("object");
    expect(Array.isArray(wrapper.PrivateCode)).toBe(true);
    const item = (wrapper.PrivateCode as Record<string, unknown>[])[0];
    expect(item).toBeDefined();
    expect("value" in item).toBe(true);
  });

  it("fills plain string properties with \"string\" default", () => {

    const pc = vtMock.PrivateCode as Record<string, unknown>;
    expect(pc.value).toBe("string");
  });

  it("fills $created as date-time string (inherited from EntityInVersionStructure)", () => {

    expect(vtMock.$created).toBe("2025-01-01T00:00:00");
  });

  it("fills $modification as first enum value (inherited from EntityInVersionStructure)", () => {

    expect(typeof vtMock.$modification).toBe("string");
    expect((vtMock.$modification as string).length).toBeGreaterThan(0);
  });

  it("fills Length as a number (inherited from VehicleType_VersionStructure)", () => {

    expect(typeof vtMock.Length).toBe("number");
  });
});

describe("serialize — VehicleType (real schema)", () => {
  it("produces XML starting with <VehicleType", () => {

    const xml = serialize(lib, "VehicleType", vtMock);
    expect(xml).toContain("<VehicleType");
  });

  it("contains id= attribute", () => {

    const xml = serialize(lib, "VehicleType", vtMock);
    expect(xml).toContain('id=');
  });

  it("contains version= attribute", () => {

    const xml = serialize(lib, "VehicleType", vtMock);
    expect(xml).toContain('version=');
  });
});

// ── #53: collections, entity items, enum-list attributes (real schema) ───────

/** Canonical names (`$id`, `Text`) of a definition's required props. */
const requiredProps = (name: string): string[] => {
  const req = collectRequired(lib, name);
  return flattenAllOf(lib, name).filter((p) => req.has(p.prop[0])).map((p) => p.prop[1]);
};

/**
 * Every collapsible collection prop and the child `fake()` must fill in it: the Ref child first, else the
 * single entity/structure child (`item`). Same props and pick as `buildTypeOverrides({ collapseCollections })`.
 */
const collectionPicks = (name: string): { k: string; child: string; item?: string }[] =>
  flattenAllOf(lib, name).flatMap(({ prop: [, k], schema }) => {
    const r = collapseCollAsRef(lib, k, schema);
    if (r) return [{ k, child: r.refChildKey }];
    const c = collapseColl(lib, k, schema);
    return c ? [{ k, child: c.childKey, item: c.target }] : [];
  });

describe.each(CORE)("fake fills $name _RelStructure collections", ({ name }) => {
  const picks = collectionPicks(name);

  it.each([
    [undefined, 1],
    ["multi", 2],
  ] as const)("fill %s: each collapsible collection holds only its collapse-picked child, %i item(s)", (fill, n) => {
    const raw = fake(lib, name, { fill });
    for (const { k, child } of picks) {
      const wrapper = (raw[k] ?? {}) as Record<string, unknown>;
      expect(Object.keys(wrapper).filter((c) => !c.startsWith("$")), `${name}.${k} children`).toEqual([child]);
      expect(wrapper[child], `${name}.${k}.${child}`).toHaveLength(n);
    }
  });

  it("fill multi: entity/structure items (alternativeTexts, …) carry the item type's required props", () => {
    const raw = fake(lib, name, { fill: "multi" });
    const itemColls = picks.filter((p) => p.item);
    expect(itemColls.map((p) => p.k)).toContain("alternativeTexts");
    for (const { k, child, item } of itemColls) {
      const items = ((raw[k] ?? {}) as Record<string, Record<string, unknown>[]>)[child];
      expect(items, `${name}.${k}.${child}`).toHaveLength(2);
      for (const r of requiredProps(item!)) {
        for (const x of items) expect(Object.keys(x),`${name}.${k}.${child} item (${item})`).toContain(r);
      }
    }
  });
});

describe("fake enum-list attribute — InfoLink (real schema)", () => {
  it("$typeOfInfoLink is an array of TypeOfInfoLinkEnumeration tokens, not 'string'", () => {
    const v = fake(lib, "InfoLink").$typeOfInfoLink;
    expect(Array.isArray(v), `got ${JSON.stringify(v)}`).toBe(true);
    expect(lib.TypeOfInfoLinkEnumeration.enum).toContain((v as unknown[])[0]);
  });
});
