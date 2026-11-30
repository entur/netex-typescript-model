import { existsSync, writeFileSync, mkdtempSync, rmSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { execSync, execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { expect } from "vitest";
import type { Def, NetexLibrary } from "../types.js";
import { flattenAllOf } from "../schema-nav.js";
import type { CollapseOpts } from "../collapse.js";
import { makeInlineCodeBlock } from "../to-xml-shape.js";
import { lcFirst } from "../util.js";

export { loadNetexLibrary } from "../loader.js";

const JS_FLAGS = ["--experimental-options", "--js.ecmascript-version=2022", "--engine.WarnInterpreterOnly=false"];
const CONVERTER_MAX_BUFFER = 64 * 1024 * 1024;
/** xmllint message for an element instance of an abstract substitution head (#53). */
const ABSTRACT_ELEMENT = "The element declaration is abstract";

/**
 * Own-or-inherited property schema by raw (XSD) name.
 * @param {NetexLibrary} lib JSON Schema definitions.
 * @param {string} def Definition name.
 * @param {string} name Raw property name (e.g. `id`, not `$id`).
 * @returns {Def | undefined} The property schema, if any.
 */
export const prop = (lib: NetexLibrary, def: string, name: string): Def | undefined =>
  flattenAllOf(lib, def).find((p) => p.prop[0] === name)?.schema;

/**
 * A `$ref` schema to a definition, for mock libraries.
 * @param {string} name Definition name.
 * @returns {Def} `{ $ref: "#/definitions/<name>" }`.
 */
export const ref = (name: string): Def => ({ $ref: `#/definitions/${name}` });

/**
 * The def plus its allOf entries: every schema object that can hold own `properties`/`x-netex-*` stamps.
 * @param {Def} def A definition.
 * @returns {Def[]} `[def, ...def.allOf]`.
 */
export const ownSchemas = (def: Def): Def[] => [def, ...(def.allOf ?? [])];

// ── Generated mapping ────────────────────────────────────────────────────────

export const COLLAPSE_BOTH: CollapseOpts = { collapseRefs: true, collapseCollections: true };

/**
 * Eval the generated mapping code (untyped JS) for a definition and return its root `xxxToXmlShape`.
 * @param {NetexLibrary} lib JSON Schema definitions.
 * @param {string} name Definition name.
 * @param {{ excludeProps?: Set<string>; collapse?: CollapseOpts }} [opts] Passed to `makeInlineCodeBlock`.
 * @returns {(obj: Record<string, unknown>) => Record<string, unknown>} The mapping function.
 */
export function evalMapping(
  lib: NetexLibrary,
  name: string,
  opts?: { excludeProps?: Set<string>; collapse?: CollapseOpts },
): (obj: Record<string, unknown>) => Record<string, unknown> {
  const code = makeInlineCodeBlock(lib, name, { ...opts, html: false, typed: false, props: flattenAllOf(lib, name) });
  return new Function(code.replace(/^export /m, "") + `\nreturn ${lcFirst(name)}ToXmlShape;`)();
}

// ── Converter (json-schema/xsd-to-jsonschema.js) ────────────────────────────

export const jsonSchemaDir = resolve(import.meta.dirname, "../../../../json-schema");
export const fixturesDir = join(jsonSchemaDir, "test-fixtures");
export const assemblyConfig = resolve(jsonSchemaDir, "../assembly-config.json");
const classpathFile = join(jsonSchemaDir, "target/classpath.txt");

/**
 * Why the converter cannot run here, or null when it can.
 * @returns {string | null} Skip reason (missing classpath or java), null if runnable.
 */
export function converterMissing(): string | null {
  if (!existsSync(classpathFile))
    return `${classpathFile} not found. Run "cd json-schema && mvn generate-resources" first.`;
  try {
    execFileSync("java", ["-version"], { stdio: "ignore" });
    return null;
  } catch {
    return "java not found on PATH.";
  }
}

/**
 * Run the GraalJS converter on an XSD dir (root file `NeTEx_publication.xsd`) into a temp dir.
 * @param {string} xsdDir Directory holding `NeTEx_publication.xsd`.
 * @param {string[]} args Extra script args: `[configPath] [--sub-graph X] [--collapse]`.
 * @returns {Def} The parsed output schema (`definitions` plus top-level `x-netex-*`).
 */
export function runConverter(xsdDir: string, args: string[] = []): Def & { definitions: NetexLibrary } {
  const out = mkdtempSync(join(tmpdir(), "netex-conv-"));
  try {
    execFileSync(
      "java",
      [
        `-Dscript.args=${[xsdDir, out, ...args].join(" ")}`,
        "-cp",
        readFileSync(classpathFile, "utf-8").trim(),
        "com.oracle.truffle.js.shell.JSLauncher",
        ...JS_FLAGS,
        "xsd-to-jsonschema.js",
      ],
      { cwd: jsonSchemaDir, stdio: ["ignore", "pipe", "pipe"], maxBuffer: CONVERTER_MAX_BUFFER },
    );
    const file = readdirSync(out).find((n) => n.endsWith(".schema.json"));
    if (!file) throw new Error(`converter wrote no *.schema.json for ${xsdDir}`);
    return JSON.parse(readFileSync(join(out, file), "utf-8"));
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
}

// ── XSD path ─────────────────────────────────────────────────────────────────

export const xsdRoot = resolve(import.meta.dirname, "../../../../xsd/2.0/NeTEx_publication.xsd");

export function requireXsd(): void {
  if (!existsSync(xsdRoot)) {
    throw new Error(`XSD not found at ${xsdRoot}.\nRun "make xsd/2.0/NeTEx_publication.xsd" first.`);
  }
}

// ── Entity definitions ───────────────────────────────────────────────────────

export interface TestEntity {
  name: string;
  wrapper: string;
  frame: string;
  frameId: string;
}

export const CORE: TestEntity[] = [
  { name: "VehicleType", wrapper: "vehicleTypes", frame: "ResourceFrame", frameId: "RF:1" },
  { name: "Vehicle", wrapper: "vehicles", frame: "ResourceFrame", frameId: "RF:1" },
  { name: "Contact", wrapper: "contacts", frame: "ResourceFrame", frameId: "RF:1" },
  { name: "DeckPlan", wrapper: "deckPlans", frame: "ResourceFrame", frameId: "RF:1" },
  { name: "ResponsibilitySet", wrapper: "responsibilitySets", frame: "ResourceFrame", frameId: "RF:1" },
  { name: "GroupOfOperators", wrapper: "groupsOfOperators", frame: "ResourceFrame", frameId: "RF:1" },
];

export const EXTENSIVE: TestEntity[] = [
  ...CORE,
  // Authority/Operator fail: TimeZoneOffset needs number, CountryRef needs 2-char ISO, element ordering
  // DayType fails: DayLength needs xs:duration format
  // DayTypeAssignment fails: order needs positiveInteger, nameOfRefClass wrong enum
  { name: "OperatingPeriod", wrapper: "operatingPeriods", frame: "ServiceCalendarFrame", frameId: "SCF:1" },
];

// ── PublicationDelivery wrapper ──────────────────────────────────────────────

function wrapInPublicationDelivery(entity: TestEntity, entityXml: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<PublicationDelivery xmlns="http://www.netex.org.uk/netex"',
    '    xmlns:gml="http://www.opengis.net/gml/3.2"',
    '    xmlns:siri="http://www.siri.org.uk/siri"',
    '    version="1.0">',
    "  <PublicationTimestamp>2025-01-01T00:00:00</PublicationTimestamp>",
    "  <ParticipantRef>ENT</ParticipantRef>",
    "  <dataObjects>",
    `    <${entity.frame} id="${entity.frameId}" version="1">`,
    `      <${entity.wrapper}>`,
    entityXml,
    `      </${entity.wrapper}>`,
    `    </${entity.frame}>`,
    "  </dataObjects>",
    "</PublicationDelivery>",
  ].join("\n");
}

// ── xmllint helper ───────────────────────────────────────────────────────────

function validateWithXmllint(xml: string): { valid: boolean; stderr: string } {
  const tmpDir = mkdtempSync(join(tmpdir(), "netex-xsd-"));
  const tmpFile = join(tmpDir, "test.xml");
  try {
    writeFileSync(tmpFile, xml, "utf-8");
    execSync(`xmllint --schema "${xsdRoot}" --noout "${tmpFile}"`, {
      encoding: "utf-8",
      stdio: ["pipe", "pipe", "pipe"],
    });
    return { valid: true, stderr: "" };
  } catch (err: unknown) {
    const e = err as { stderr?: string };
    return { valid: false, stderr: e.stderr ?? String(err) };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Pre-warm xmllint by validating a trivial document against the NeTEx XSD.
 *
 * Loading the schema is the dominant cost (~20s); the first real test pays
 * this on top of its own xmllint call and can hit per-test timeouts. Running
 * once in `beforeAll` shifts the cost out of the timed test budget.
 */
export function warmupXmllint(): void {
  validateWithXmllint(
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<PublicationDelivery xmlns="http://www.netex.org.uk/netex" version="1.0">',
      "  <PublicationTimestamp>2025-01-01T00:00:00</PublicationTimestamp>",
      "  <ParticipantRef>ENT</ParticipantRef>",
      "</PublicationDelivery>",
    ].join("\n"),
  );
}

/**
 * Filter xmllint stderr to non-keyref errors.
 *
 * Keyref errors are test-isolation artifacts — referenced entities
 * aren't in the single-entity test document.
 */
function nonKeyrefErrors(stderr: string): string[] {
  return stderr
    .split("\n")
    .filter((l) => l.includes("Schemas validity error"))
    .filter((l) => !l.includes("key-sequence"));
}

/**
 * Assert an entity's XML, wrapped in a PublicationDelivery, is XSD-valid apart from keyref errors.
 * Abstract substitution heads (#53) get their own assertion so they fail by name. A failure with no
 * schema-validity line (e.g. a parse error) fails too, instead of passing as "no errors".
 * @param {TestEntity} entity The entity and its frame placement.
 * @param {string} entityXml The entity element's XML.
 */
export function expectXsdValid(entity: TestEntity, entityXml: string): void {
  const { valid, stderr } = validateWithXmllint(wrapInPublicationDelivery(entity, entityXml));
  if (valid) return;
  expect(stderr, `xmllint failed for ${entity.name} with unexpected output`).toContain("Schemas validity error");
  const errors = nonKeyrefErrors(stderr);
  expect(errors.filter((l) => l.includes(ABSTRACT_ELEMENT)), `${entity.name}: abstract element heads emitted`).toEqual([]);
  expect(errors, `xmllint errors for ${entity.name}:\n${errors.join("\n")}`).toEqual([]);
}
