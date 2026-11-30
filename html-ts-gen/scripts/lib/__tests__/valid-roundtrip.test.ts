import { describe, it, expect, beforeAll } from "vitest";
import { defRole } from "../classify.js";
import { fake, serialize } from "../data-faker.js";
import {
  loadNetexLibrary,
  requireXsd,
  warmupXmllint,
  CORE,
  EXTENSIVE,
  expectXsdValid,
} from "./test-helpers.js";

requireXsd();

const netexLibrary = loadNetexLibrary();

const extensive = process.env.ROUNDTRIP_EXTENSIVE === "1";
const TEST_ENTITIES = (extensive ? EXTENSIVE : CORE)
  .filter((e) => !!netexLibrary[e.name])
  .map((e) => ({ ...e, role: defRole(netexLibrary[e.name]) }));

// Pay xmllint cold-start cost once instead of in the first real test.
beforeAll(() => warmupXmllint(), 60_000);

// ── Tests ────────────────────────────────────────────────────────────────────

// undefined = default fill; "required"/"multi" (#57) catch missing `required` and lost repetition.
const FILLS = [undefined, "required", "multi"] as const;

describe.each(TEST_ENTITIES)("$name (role: $role)", (entity) => {
  it.each(FILLS)("validates against NeTEx XSD (ignoring keyref, no abstract heads), fill: %s", { timeout: 60_000 }, (fill) => {
    // PublicationDelivery's *_AnyVersionedKey xsd:keys need @version, which the entity type leaves optional
    const mock = { ...fake(netexLibrary, entity.name, { fill }), $version: "1" };
    expectXsdValid(entity, serialize(netexLibrary, entity.name, mock));
  });
});
