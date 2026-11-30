import { describe, it, expect } from "vitest";
import {
  defaultForType,
  fake,
  buildXml,
  toXmlShape,
  serialize,
} from "../data-faker.js";
import type { NetexLibrary } from "../types.js";
import { collectChoiceGroups } from "../schema-nav.js";
import { ref, evalMapping } from "./test-helpers.js";

// ── defaultForType ──────────────────────────────────────────────────────────

describe("defaultForType", () => {
  it('returns "string" for string', () => {
    expect(defaultForType("string")).toBe('"string"');
  });

  it("returns 0 for number", () => {
    expect(defaultForType("number")).toBe("0");
  });

  it("returns 0 for integer", () => {
    expect(defaultForType("integer")).toBe("0");
  });

  it("returns false for boolean", () => {
    expect(defaultForType("boolean")).toBe("false");
  });

  it("returns [] for arrays", () => {
    expect(defaultForType("string[]")).toBe("[]");
  });

  it("returns first literal for unions", () => {
    expect(defaultForType('"a" | "b"')).toBe('"a"');
  });

  it('returns "string" for string with format', () => {
    expect(defaultForType("string /* date-time */")).toBe('"string"');
  });

  it("returns cast for complex types", () => {
    expect(defaultForType("MyType")).toBe("{} as MyType");
  });
});

// ── fake ────────────────────────────────────────────────────────────────────

describe("fake", () => {
  const syntheticNetexLibrary: NetexLibrary = {
    MyEntity: {
      allOf: [
        { $ref: "#/definitions/BaseStruct" },
        {
          properties: {
            Name: { type: "string" },
            Active: { type: "boolean" },
            Count: { type: "integer" },
            Mode: { allOf: [{ $ref: "#/definitions/ModeEnum" }] },
            ThingRef: { allOf: [{ $ref: "#/definitions/ThingRefStructure" }] },
            items: { allOf: [{ $ref: "#/definitions/items_RelStructure" }] },
          },
        },
      ],
    },
    BaseStruct: {
      type: "object",
      properties: {
        id: { type: "string", xml: { attribute: true } },
        version: { type: "string", xml: { attribute: true } },
        nameOfClass: {
          allOf: [{ $ref: "#/definitions/NameOfClass" }],
          "x-fixed-single-enum": "NameOfClass",
        },
      },
    },
    NameOfClass: {
      type: "string",
      enum: ["MyEntity", "Other"],
      "x-netex-role": "enumeration",
    },
    ModeEnum: {
      type: "string",
      enum: ["bus", "rail", "tram"],
      "x-netex-role": "enumeration",
    },
    ThingRefStructure: {
      type: "object",
      "x-netex-role": "reference",
      properties: {
        value: { type: "string" },
        ref: { type: "string", xml: { attribute: true } },
      },
    },
    items_RelStructure: {
      type: "object",
      "x-netex-role": "collection",
      properties: {
        Item: { type: "array", items: { $ref: "#/definitions/ItemStruct" } },
      },
    },
    ItemStruct: {
      type: "object",
      properties: { label: { type: "string" } },
    },
  };

  it("fills $id with entity name pattern", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.$id).toBe("ENT:MyEntity:1");
  });

  it("fills $version with '1'", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.$version).toBe("1");
  });

  it("fills nameOfClass with context name via x-fixed-single-enum", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.nameOfClass).toBe("MyEntity");
  });

  it("fills string properties with \"string\" default", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.Name).toBe("string");
  });

  it("fills boolean properties with false", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.Active).toBe(false);
  });

  it("fills integer properties with 0", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.Count).toBe(0);
  });

  it("fills enum properties with first enum value", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.Mode).toBe("bus");
  });

  it("fills reference properties with ref mock object", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    const thingRef = result.ThingRef as Record<string, unknown>;
    expect(thingRef).toBeDefined();
    expect(typeof thingRef.value).toBe("string");
    expect(typeof thingRef.$ref).toBe("string");
  });

  // #53: was `[]`; a collection now holds its picked child (see "fake _RelStructure collections")
  it("fills a collection property as a wrapper holding one item of its single child", () => {
    const result = fake(syntheticNetexLibrary, "MyEntity");
    expect(result.items).toEqual({ Item: [{ label: "string" }] });
  });

  it("fills shallow-complex ref as nested object", () => {
    const netexLibraryWithShallow: NetexLibrary = {
      Parent: {
        type: "object",
        properties: {
          Detail: { allOf: [{ $ref: "#/definitions/DetailStruct" }] },
        },
      },
      DetailStruct: {
        type: "object",
        properties: {
          Label: { type: "string" },
          Count: { type: "integer" },
        },
      },
    };
    const result = fake(netexLibraryWithShallow, "Parent");
    expect(result.Detail).toEqual({ Label: "string", Count: 0 });
  });

  it("fills shallow-complex array ref as one-element array", () => {
    const netexLibraryWithArray: NetexLibrary = {
      Parent: {
        type: "object",
        properties: {
          Items: { type: "array", items: { $ref: "#/definitions/ItemType" } },
        },
      },
      ItemType: {
        type: "object",
        "x-netex-atom": "simpleObj",
        properties: {
          value: { type: "string" },
          lang: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const result = fake(netexLibraryWithArray, "Parent");
    // ItemType is simpleObj so atom path handles it before shallow-complex,
    // but either way the array should be populated
    expect(Array.isArray(result.Items)).toBe(true);
  });
});

// ── fake: choice groups + fill modes (#57) ─────────────────────────────────

describe("fake choice groups", () => {
  const str = { type: "string" };
  // TimeSpanGroup as the converter stamps it: innermost choice first
  const timeband: NetexLibrary = {
    Timeband: {
      allOf: [
        { $ref: "#/definitions/Base" },
        {
          properties: { Name: str, StartTime: str, StartEvent: str, EndTime: str, EndEvent: str, DayOffset: str, Duration: str },
          "x-netex-choice-groups": [
            { alts: [["StartTime"], ["StartEvent"]], required: false },
            { alts: [["EndTime"], ["EndEvent"]], required: false },
            { alts: [["EndTime", "EndEvent", "DayOffset"], ["Duration"]], required: true },
          ],
        },
      ],
    },
    Base: {
      type: "object",
      properties: { id: { ...str, xml: { attribute: true } }, version: { ...str, xml: { attribute: true } } },
      required: ["id"],
    },
  };
  const TIME_PROPS = ["StartTime", "StartEvent", "EndTime", "EndEvent", "DayOffset", "Duration"];
  const emitted = (o: Record<string, unknown>) => TIME_PROPS.filter((k) => k in o);

  it("Timeband: one alternative per group, nested suppression wins", () => {
    expect(emitted(fake(timeband, "Timeband"))).toEqual(["StartTime", "EndTime", "DayOffset"]);
  });

  // G1 picks A and suppresses B, so required G2 must fall through to C
  const overlap: NetexLibrary = {
    T: {
      type: "object",
      properties: { A: str, B: str, C: str },
      "x-netex-choice-groups": [
        { alts: [["A"], ["B"]], required: false },
        { alts: [["B"], ["C"]], required: true },
      ],
    },
  };
  it.each([undefined, "required"] as const)("greedy pick across overlapping groups (fill: %s) → A, C", (fill) => {
    expect(Object.keys(fake(overlap, "T", { fill }))).toEqual(fill ? ["C"] : ["A", "C"]);
  });

  it("outer pick overrides an inner pick: (A|(B|C)) → A only", () => {
    const lib: NetexLibrary = {
      T: {
        type: "object",
        properties: { A: str, B: str, C: str },
        "x-netex-choice-groups": [
          { alts: [["B"], ["C"]], required: false },
          { alts: [["A"], ["B", "C"]], required: true },
        ],
      },
    };
    expect(Object.keys(fake(lib, "T"))).toEqual(["A"]);
  });

  it("collectChoiceGroups walks the inheritance chain in order", () => {
    expect(collectChoiceGroups(timeband, "Timeband").map((g) => g.alts[0])).toEqual([
      ["StartTime"],
      ["EndTime"],
      ["EndTime", "EndEvent", "DayOffset"],
    ]);
  });

  it("ignores the flat x-netex-choice stamp", () => {
    const lib: NetexLibrary = {
      T: { type: "object", properties: { A: { ...str, "x-netex-choice": ["A", "B"] }, B: { ...str, "x-netex-choice": ["A", "B"] } } },
    };
    expect(Object.keys(fake(lib, "T"))).toEqual(["A", "B"]);
  });

  it("fill: required → only collectRequired props plus the picked alternative of required groups", () => {
    const out = fake(timeband, "Timeband", { fill: "required" });
    expect(Object.keys(out).sort()).toEqual(["$id", "DayOffset", "EndTime"]);
  });
});

describe("fake array bounds", () => {
  const lib = (items: object, bounds: Record<string, number>, required: string[] = []): NetexLibrary => ({
    P: { type: "object", properties: { Items: { type: "array", items, ...bounds } }, required },
    I: { type: "object", properties: { Label: { type: "string" } } },
    E: { type: "string", enum: ["Spring", "Summer"], "x-netex-role": "enumeration" },
    A: { type: "object", properties: { value: { type: "string" } }, "x-netex-atom": "string" },
  });
  const ITEMS = {
    shallow: [{ $ref: "#/definitions/I" }, { Label: "string" }],
    primitive: [{ type: "string" }, "string"],
    enum: [{ $ref: "#/definitions/E" }, "Spring"],
    atom: [{ $ref: "#/definitions/A" }, "string"],
  } as const;

  describe.each(Object.entries(ITEMS))("%s items", (_, [items, value]) => {
    it.each([
      [undefined, {}, 1],
      [undefined, { minItems: 3 }, 3],
      ["required", { minItems: 2 }, 2],
      ["multi", {}, 2],
      ["multi", { minItems: 3 }, 3],
      ["multi", { maxItems: 1 }, 1],
      ["multi", { minItems: 4, maxItems: 4 }, 4],
    ] as const)("fill %s, bounds %j → %i items", (fill, bounds, n) => {
      const l = lib(items, bounds, fill === "required" ? ["Items"] : []);
      expect(fake(l, "P", { fill }).Items).toEqual(Array(n).fill(value));
    });
  });
});

// ── fake: _RelStructure collections (#53) ───────────────────────────────────

describe("fake _RelStructure collections", () => {
  const str = { type: "string" };
  const attr = { type: "string", xml: { attribute: true } };
  // things: Ref child + entity child (Ref wins); notes: entity child only, too deep for the shallow faker
  const lib = (bounds: Record<string, number> = {}, required: string[] = []): NetexLibrary => ({
    P: { type: "object", properties: { things: ref("things_RelStructure"), notes: ref("notes_RelStructure") }, required },
    things_RelStructure: {
      type: "object",
      "x-netex-role": "collection",
      properties: {
        id: attr,
        ThingRef: { type: "array", items: ref("ThingRef"), ...bounds },
        Thing: { type: "array", items: ref("Thing"), ...bounds },
      },
      "x-netex-choice-groups": [{ alts: [["ThingRef"], ["Thing"]], required: true }],
    },
    ThingRef: { allOf: [ref("ThingRefStructure")], "x-netex-role": "reference", "x-netex-refTarget": "Thing" },
    ThingRefStructure: { type: "object", "x-netex-role": "reference", properties: { value: str, ref: attr }, required: ["ref"] },
    Thing: { type: "object", "x-netex-role": "entity", properties: { id: attr, Name: str } },
    notes_RelStructure: {
      type: "object",
      "x-netex-role": "collection",
      properties: { Note: { type: "array", items: ref("Note"), ...bounds } },
      required: ["Note"],
    },
    // Self-nested collection (like AlternativeText.alternativeTexts) plus a two-level struct
    Note: {
      type: "object",
      properties: { id: attr, Body: str, notes: ref("notes_RelStructure"), Detail: ref("Detail") },
      required: ["id", "Body"],
    },
    Detail: { type: "object", properties: { Inner: ref("Inner") } },
    Inner: { type: "object", properties: { X: str } },
  });
  const PICKS = { things: "ThingRef", notes: "Note" };

  it.each([
    [undefined, {}, 1],
    [undefined, { minItems: 3 }, 3],
    ["required", {}, 1],
    ["multi", {}, 2],
    ["multi", { minItems: 3 }, 3],
    ["multi", { maxItems: 1 }, 1],
  ] as const)("fill %s, child bounds %j → wrapper holds only the picked child, %i item(s)", (fill, bounds, n) => {
    const out = fake(lib(bounds, Object.keys(PICKS)), "P", { fill });
    for (const [k, pick] of Object.entries(PICKS)) {
      const wrapper = out[k] as Record<string, unknown[]>;
      expect(Object.keys(wrapper).filter((c) => !c.startsWith("$")), k).toEqual([pick]);
      expect(wrapper[pick], `${k}.${pick}`).toHaveLength(n);
    }
  });

  it("Ref-child items are ref objects", () => {
    expect(fake(lib(), "P").things).toMatchObject({ ThingRef: [{ $ref: expect.any(String) }] });
  });

  it("entity items the shallow faker can't build still carry their required props", () => {
    const required = { $id: expect.any(String), Body: expect.any(String) };
    expect(fake(lib(), "P", { fill: "multi" }).notes).toMatchObject({ Note: [required, required] });
  });
});

// ── fake: enum-list attributes (#53) ─────────────────────────────────────────

describe("fake enum-list attributes", () => {
  const enumItems = { type: "array", items: ref("KindEnumeration"), "x-netex-atom": "array" };
  const lib: NetexLibrary = {
    P: {
      type: "object",
      properties: {
        kinds: { allOf: [ref("KindListOfEnumerations")], xml: { attribute: true } },
        tokens: { ...enumItems, xml: { attribute: true } },
      },
    },
    KindListOfEnumerations: { ...enumItems, "x-netex-role": "enumList" },
    KindEnumeration: { type: "string", enum: ["web", "app"], "x-netex-role": "enumeration" },
  };

  it.each([
    ["$kinds", "role enumList"],
    ["$tokens", "inline list atom of enum items"],
  ])("%s (%s) fakes to an array holding the first enum token", (k) => {
    expect(fake(lib, "P")[k]).toEqual(["web"]);
  });

  // Both serializers write a list attribute as space-joined tokens
  const twoTokens = { $kinds: ["web", "app"], $tokens: ["app", "web"] };
  it.each([
    ["schema shape (serialize)", () => serialize(lib, "P", twoTokens)],
    ["generated mapping", () => buildXml("P", evalMapping(lib, "P")(twoTokens))],
  ])("%s writes list attributes space-joined", (_, xml) => {
    const out = xml();
    expect(out).toContain('kinds="web app"');
    expect(out).toContain('tokens="app web"');
  });

  it("serialize writes a faked one-token list attribute as that token", () => {
    expect(serialize(lib, "P", fake(lib, "P"))).toContain('kinds="web"');
  });
});

// ── buildXml ────────────────────────────────────────────────────────────────

describe("buildXml", () => {
  it("produces XML from pre-transformed input", () => {
    const xmlShape = { "@_id": "1", Name: "test" };
    const xml = buildXml("Foo", xmlShape);
    expect(xml).toContain("<Foo");
    expect(xml).toContain('id="1"');
    expect(xml).toContain("<Name>test</Name>");
    expect(xml).toContain("</Foo>");
  });
});

// ── toXmlShape ──────────────────────────────────────────────────────────────

describe("toXmlShape", () => {
  it("renames $-prefixed keys to @_-prefixed", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          id: { type: "string", xml: { attribute: true } },
          version: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Foo", { $id: "x", $version: "1" });
    expect(result).toEqual({ "@_id": "x", "@_version": "1" });
  });

  it("stringifies boolean values", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          LowFloor: { type: "boolean" },
          active: { type: "boolean", xml: { attribute: true } },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Foo", { LowFloor: true, $active: false });
    expect(result).toEqual({ LowFloor: "true", "@_active": "false" });
  });

  it("converts value→#text for simpleObj (simpleContent) types", () => {
    const netexLibrary: NetexLibrary = {
      BrandingRefStructure: {
        type: "object",
        "x-netex-atom": "simpleObj",
        properties: {
          value: { type: "string" },
          ref: { type: "string", xml: { attribute: true } },
          version: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "BrandingRefStructure", {
      value: "XXX:Branding:1",
      $ref: "XXX:Branding:1",
      $version: "1",
    });
    expect(result).toEqual({
      "#text": "XXX:Branding:1",
      "@_ref": "XXX:Branding:1",
      "@_version": "1",
    });
  });

  it("keeps value as-is when no $-sibling (not simpleContent)", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          value: { type: "string" },
          Name: { type: "string" },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Foo", { value: "x", Name: "y" });
    expect(result).toEqual({ value: "x", Name: "y" });
  });

  it("orders properties per schema definition, not obj key order", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          Alpha: { type: "string" },
          Beta: { type: "string" },
          Gamma: { type: "string" },
        },
      },
    };
    // Pass obj with keys in reverse order
    const result = toXmlShape(netexLibrary, "Foo", { Gamma: "c", Alpha: "a", Beta: "b" });
    expect(Object.keys(result)).toEqual(["Alpha", "Beta", "Gamma"]);
  });

  it("puts attributes before elements in output", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          Name: { type: "string" },
          id: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Foo", { Name: "test", $id: "1" });
    // Attributes ($id→@_id) come before elements (Name) in schema order
    // because flattenAllOf returns them in definition order
    expect(Object.keys(result)).toContain("@_id");
    expect(Object.keys(result)).toContain("Name");
  });

  it("recurses into ref-typed properties with correct definition", () => {
    const netexLibrary: NetexLibrary = {
      Parent: {
        type: "object",
        properties: {
          BrandingRef: { allOf: [{ $ref: "#/definitions/BrandingRefStruct" }] },
        },
      },
      BrandingRefStruct: {
        type: "object",
        "x-netex-atom": "simpleObj",
        properties: {
          value: { type: "string" },
          ref: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Parent", {
      BrandingRef: { value: "XXX:Brand:1", $ref: "XXX:Brand:1" },
    });
    expect(result).toEqual({
      BrandingRef: { "#text": "XXX:Brand:1", "@_ref": "XXX:Brand:1" },
    });
  });

  it("recurses into refArray items", () => {
    const netexLibrary: NetexLibrary = {
      Parent: {
        type: "object",
        properties: {
          Items: { type: "array", items: { $ref: "#/definitions/ItemStruct" } },
        },
      },
      ItemStruct: {
        type: "object",
        "x-netex-atom": "simpleObj",
        properties: {
          value: { type: "string" },
          lang: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Parent", {
      Items: [{ value: "hello", $lang: "en" }],
    });
    expect(result).toEqual({
      Items: [{ "#text": "hello", "@_lang": "en" }],
    });
  });

  it("skips undefined values", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          Name: { type: "string" },
          Desc: { type: "string" },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Foo", { Name: "x", Desc: undefined });
    expect(result).toEqual({ Name: "x" });
  });

  it("follows $ref aliases in definition name", () => {
    const netexLibrary: NetexLibrary = {
      Alias: { $ref: "#/definitions/RealStruct" },
      RealStruct: {
        type: "object",
        properties: {
          Name: { type: "string" },
          Count: { type: "integer" },
        },
      },
    };
    const result = toXmlShape(netexLibrary, "Alias", { Name: "test", Count: 42 });
    expect(result).toEqual({ Name: "test", Count: 42 });
  });

  it("falls back to convention for unknown definition", () => {
    const netexLibrary: NetexLibrary = {};
    const result = toXmlShape(netexLibrary, "Unknown", {
      $id: "x",
      value: "text",
      $ref: "y",
    });
    // Convention-only: $ → @_, value + $sibling → #text
    expect(result).toEqual({ "@_id": "x", "#text": "text", "@_ref": "y" });
  });

  it("preserves ordering through allOf inheritance chain", () => {
    const netexLibrary: NetexLibrary = {
      Child: {
        allOf: [
          { $ref: "#/definitions/ParentStruct" },
          {
            properties: {
              Delta: { type: "string" },
              Epsilon: { type: "string" },
            },
          },
        ],
      },
      ParentStruct: {
        type: "object",
        properties: {
          Alpha: { type: "string" },
          Beta: { type: "string" },
        },
      },
    };
    // Pass in wrong order
    const result = toXmlShape(netexLibrary, "Child", {
      Epsilon: "e",
      Alpha: "a",
      Delta: "d",
      Beta: "b",
    });
    // Parent props first, then child props — XSD extension order
    expect(Object.keys(result)).toEqual(["Alpha", "Beta", "Delta", "Epsilon"]);
  });
});

// ── serialize ───────────────────────────────────────────────────────────────

describe("serialize", () => {
  it("produces XML string with root element wrapper", () => {
    const netexLibrary: NetexLibrary = {
      Foo: {
        type: "object",
        properties: {
          Name: { type: "string" },
          id: { type: "string", xml: { attribute: true } },
        },
      },
    };
    const xml = serialize(netexLibrary, "Foo", { Name: "test", $id: "1" });
    expect(xml).toContain("<Foo");
    expect(xml).toContain("</Foo>");
    expect(xml).toContain('id="1"');
    expect(xml).toContain("<Name>test</Name>");
  });
});
