import { describe, it, expect } from "vitest";
import { makeInlinedToXmlShape, makeInlineCodeBlock, emitHelpers } from "../to-xml-shape.js";
import { fake, flattenFake, buildXml, serialize, toXmlShape as dataFakerToXmlShape } from "../data-faker.js";
import type { CollapseOpts } from "../collapse.js";
import type { NetexLibrary } from "../types.js";
import { lcFirst } from "../util.js";
import { loadNetexLibrary, ref } from "./test-helpers.js";

const netexLibrary = loadNetexLibrary();

// ── Entity list (ResourceFrame entities from valid-roundtrip.test.ts) ────────

const ENTITIES = [
  "Contact",
  "DataSource",
  "VehicleType",
  "Vehicle",
  "DeckPlan",
  "Blacklist",
  "ControlCentre",
  "VehicleModel",
  "SchematicMap",
  "ResponsibilitySet",
  "ResponsibilityRole",
  "GroupOfOperators",
  "Whitelist",
  "ServiceFacilitySet",
  "SiteFacilitySet",
  "VehicleEquipmentProfile",
  "RollingStockInventory",
  "CarModelProfile",
];

// ── Tests ────────────────────────────────────────────────────────────────────

describe("makeInlinedToXmlShape", () => {
  it("Contact: returns valid JavaScript", () => {
    const code = makeInlinedToXmlShape(netexLibrary, "Contact");
    expect(typeof code).toBe("string");
    expect(() => new Function("obj", "toXmlShape", code)).not.toThrow();
  });

  it("Contact: generated function matches toXmlShape", () => {
    const code = makeInlinedToXmlShape(netexLibrary, "Contact");
    const raw = fake(netexLibrary, "Contact");
    const flat = flattenFake(netexLibrary, "Contact", raw);
    const fnName = lcFirst("Contact") + "ToXmlShape";
    const fn = new Function(code + `\nreturn ${fnName};`)();
    const cb = (name: string, obj: Record<string, unknown>) =>
      dataFakerToXmlShape(netexLibrary, name, obj);
    // Generated code gets interface shape; internal toXmlShape gets schema shape
    expect(fn(flat, cb)).toEqual(dataFakerToXmlShape(netexLibrary, "Contact", raw));
  });

  describe.each(ENTITIES)("%s", (name) => {
    it("generated (interface shape) matches toXmlShape (schema shape)", () => {
      const code = makeInlinedToXmlShape(netexLibrary, name);
      const fnName = lcFirst(name) + "ToXmlShape";
      const fn = new Function(code + `\nreturn ${fnName};`)();
      const raw = fake(netexLibrary, name);
      const flat = flattenFake(netexLibrary, name, raw);
      const cb = (n: string, obj: Record<string, unknown>) =>
        dataFakerToXmlShape(netexLibrary, n, obj);
      expect(fn(flat, cb)).toEqual(dataFakerToXmlShape(netexLibrary, name, raw));
    });
  });
});

// ── Abstract substitution heads inside a collection (#53) ───────────────────

describe("abstract ref head inside a collection is emitted under its concrete member", () => {
  const attr = { type: "string", xml: { attribute: true } };
  const refStruct = { allOf: [ref("OrgRefStructure")] };
  const lib: NetexLibrary = {
    Org: { type: "object", properties: { id: attr, members: ref("orgRefs_RelStructure") } },
    orgRefs_RelStructure: {
      type: "object",
      "x-netex-role": "collection",
      properties: { OrgRef: { type: "array", items: ref("OrgRef") } },
      required: ["OrgRef"],
    },
    OrgRef: { ...refStruct, "x-netex-role": "abstract", "x-netex-sg-members": ["AuthorityRef", "OperatorRef"] },
    AuthorityRef: { ...refStruct, "x-netex-role": "reference", "x-netex-substitutionGroup": "OrgRef" },
    OperatorRef: { ...refStruct, "x-netex-role": "reference", "x-netex-substitutionGroup": "OrgRef" },
    OrgRefStructure: {
      type: "object",
      "x-netex-role": "reference",
      properties: { value: { type: "string" }, ref: attr },
      required: ["ref"],
    },
  };
  const mapping = (collapse?: CollapseOpts) =>
    new Function(
      makeInlineCodeBlock(lib, "Org", { html: false, typed: false, collapse }).replace(/^export /m, "") +
        "\nreturn orgToXmlShape;",
    )() as (o: Record<string, unknown>) => Record<string, unknown>;
  const COLLAPSE_BOTH: CollapseOpts = { collapseRefs: true, collapseCollections: true };

  it.each([
    ["schema shape (fake → serialize)", () => serialize(lib, "Org", fake(lib, "Org"))],
    ["generated mapping, interface shape", () => buildXml("Org", mapping()(flattenFake(lib, "Org", fake(lib, "Org"))))],
    [
      "generated mapping, collapsed",
      () => buildXml("Org", mapping(COLLAPSE_BOTH)(flattenFake(lib, "Org", fake(lib, "Org"), { collapse: COLLAPSE_BOTH }))),
    ],
  ])("%s", (_, xml) => {
    const out = xml();
    expect(out).toContain("<AuthorityRef");
    expect(out).not.toContain("<OrgRef");
  });
});

// ── HTML syntax-highlighting tests ──────────────────────────────────────────

describe("makeInlinedToXmlShape html mode", () => {
  it("Contact: plain mode has no span tags", () => {
    const plain = makeInlinedToXmlShape(netexLibrary, "Contact");
    expect(plain).not.toContain("<span");
    expect(plain).not.toContain("</span>");
  });

  it("Contact: html mode contains span tags with if-* classes", () => {
    const html = makeInlinedToXmlShape(netexLibrary, "Contact", { html: true });
    expect(html).toContain('<span class="if-kw">');
    expect(html).toContain('<span class="if-lit">');
    // Contact uses no helper with a quoted output key, so check prop highlighting on the full helper set
    expect(emitHelpers({ html: true })).toContain('<span class="if-prop">');
  });

  it("Contact: html mode highlights function and return keywords", () => {
    const html = makeInlinedToXmlShape(netexLibrary, "Contact", { html: true });
    expect(html).toContain('<span class="if-kw">function</span>');
    expect(html).toContain('<span class="if-kw">return</span>');
    expect(html).toContain('<span class="if-kw">const</span>');
  });
});

describe("makeInlineCodeBlock html mode", () => {
  it("Contact: plain mode has no span tags", () => {
    const plain = makeInlineCodeBlock(netexLibrary, "Contact");
    expect(plain).not.toContain("<span");
  });

  it("Contact: html mode contains highlighted comment", () => {
    const html = makeInlineCodeBlock(netexLibrary, "Contact", { html: true });
    expect(html).toContain('<span class="if-cmt">');
    expect(html).toContain("Project Contact");
  });

  it("Contact: html mode includes highlighted keywords", () => {
    const html = makeInlineCodeBlock(netexLibrary, "Contact", { html: true });
    expect(html).toContain('<span class="if-kw">function</span>');
  });

  it("Vehicle: html mode highlights dispatch function keywords", () => {
    const html = makeInlineCodeBlock(netexLibrary, "Vehicle", { html: true });
    expect(html).toContain('<span class="if-kw">switch</span>');
    expect(html).toContain('<span class="if-kw">case</span>');
    expect(html).toContain('<span class="if-kw">default</span>');
  });

  it("plain mode includes comment header", () => {
    const plain = makeInlineCodeBlock(netexLibrary, "Contact");
    expect(plain).toContain("/*");
    expect(plain).toContain("Project Contact");
  });

  it("Vehicle: dedups identical child functions into const alias", () => {
    const code = makeInlineCodeBlock(netexLibrary, "Vehicle");
    // brandingRef is the first ref-structure emitted; all identical ones alias to it
    expect(code).toContain("function brandingRefToXmlShape(");
    expect(code).toContain("const authorityRefToXmlShape = brandingRefToXmlShape;");
    expect(code).toContain("const carModelProfileRefToXmlShape = brandingRefToXmlShape;");
    expect(code).not.toContain("function authorityRefToXmlShape(");
    expect(code).not.toContain("function carModelProfileRefToXmlShape(");
  });
});
