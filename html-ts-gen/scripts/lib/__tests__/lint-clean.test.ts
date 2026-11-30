/** #42: generated code passes strict lint (no unused params/helpers, no `any`). */
import { describe, it, expect } from "vitest";
import { generateInterface } from "../codegens.js";
import { makeInlineCodeBlock, makeInlinedToXmlShape } from "../to-xml-shape.js";
import type { NetexLibrary } from "../types.js";
import { loadNetexLibrary } from "./test-helpers.js";

const ref = (n: string) => ({ $ref: `#/definitions/${n}` });

const mock: NetexLibrary = {
  Leaf: {
    properties: { lang: { type: "string", xml: { attribute: true } }, Code: { type: "string" } },
    "x-netex-role": "structure",
  },
  Branch: { properties: { Inner: ref("Leaf") }, "x-netex-role": "structure" },
  oneLeaf_RelStructure: { properties: { Leaf: ref("Leaf") }, "x-netex-role": "collection" },
  WrappedBranch: { properties: { leaves: ref("oneLeaf_RelStructure") }, "x-netex-role": "structure" },
  Root: {
    properties: { id: { type: "string", xml: { attribute: true } }, Leaf: ref("Leaf"), Branch: ref("Branch") },
    "x-netex-role": "entity",
  },
  RootWrapped: { properties: { leaves: ref("oneLeaf_RelStructure") }, "x-netex-role": "entity" },
  RootDeepWrapped: { properties: { Deep: ref("WrappedBranch") }, "x-netex-role": "entity" },
  ExtensionsStructure: { type: "object", description: "Wraps an 'any' tag." },
  AnyList: { type: "array", items: {}, "x-netex-atom": "array" },
  Holder: {
    properties: { Extensions: ref("ExtensionsStructure"), Bag: { type: "array", items: {} }, List: ref("AnyList") },
    "x-netex-role": "entity",
  },
};

const fnParams = (code: string, fn: string): string =>
  code.match(new RegExp(`function ${fn}\\(([^)]*)\\)`))?.[1] ?? `<${fn} not found>`;

// ── (a) leaf children take no reshapeComplex ─────────────────────────────────

describe("reshapeComplex param on leaf children", () => {
  it("makeInlinedToXmlShape omits the callback param for a leaf", () => {
    const code = makeInlinedToXmlShape(mock, "Leaf", { callbackAsParam: true, callbackName: "reshapeComplex", typed: true, includeHelpers: false });
    expect(fnParams(code, "leafToXmlShape")).not.toContain("reshapeComplex");
  });

  it("makeInlinedToXmlShape keeps the callback param when an entry recurses", () => {
    const code = makeInlinedToXmlShape(mock, "Branch", { callbackAsParam: true, callbackName: "reshapeComplex", typed: true, includeHelpers: false });
    expect(fnParams(code, "branchToXmlShape")).toContain("reshapeComplex");
  });

  it("makeInlineCodeBlock: dispatch passes reshapeComplex only to recursing children", () => {
    const code = makeInlineCodeBlock(mock, "Root", { html: false, typed: true });
    expect(fnParams(code, "leafToXmlShape")).not.toContain("reshapeComplex");
    expect(code).toMatch(/case 'Leaf': return leafToXmlShape\(obj\);/);
    expect(fnParams(code, "branchToXmlShape")).toContain("reshapeComplex");
    expect(code).toMatch(/case 'Branch': return branchToXmlShape\(obj, reshapeComplex\);/);
  });
});

// ── (b) childWrapped helper only when used ───────────────────────────────────

describe("childWrapped helper emission", () => {
  const block = (name: string) =>
    makeInlineCodeBlock(mock, name, { html: false, typed: true, collapse: { collapseCollections: true } });

  it("omitted when no entry uses it", () => {
    expect(block("Root")).not.toContain("function childWrapped");
  });

  it("emitted when the root uses it", () => {
    const code = block("RootWrapped");
    expect(code).toContain("...childWrapped(");
    expect(code).toContain("function childWrapped");
  });

  it("emitted when only a transitive child uses it", () => {
    const code = block("RootDeepWrapped");
    expect(code).toContain("...childWrapped(");
    expect(code).toContain("function childWrapped");
  });
});

// ── (c) unknown instead of any ───────────────────────────────────────────────

describe("empty-object defs and unresolved array items type as unknown", () => {
  const text = generateInterface(mock, "Holder", { html: false }).text;

  it.each([
    ["Extensions", "unknown"],
    ["Bag", "unknown[]"],
    ["List", "unknown[]"],
  ])("%s?: %s", (p, t) => {
    expect(text).toContain(`  ${p}?: ${t};`);
  });

  it("real Vehicle: Extensions?: unknown", () => {
    expect(generateInterface(loadNetexLibrary(), "Vehicle", { html: false }).text).toContain("  Extensions?: unknown;");
  });
});
