/**
 * Data generation functions extracted from fns.ts.
 *
 * Builds fully populated fake objects from JSON Schema definitions and
 * serializes them to XML via fast-xml-parser. The primary export is `fake`.
 *
 * Depends on schema introspection functions from fns.ts for type resolution,
 * inheritance walking, and role classification.
 */

import { XMLBuilder } from "fast-xml-parser";
import type { NetexLibrary, Def, FlatProperty } from "./types.js";
import type { CollapseOpts } from "./collapse.js";
import { collapseRef, collapseColl, collapseCollAsRef } from "./collapse.js";
import { classifySchema, defRole, isDynNocRef, isRefType } from "./classify.js";
import { flattenAllOf, collectRequired } from "./schema-nav.js";
import { resolvePropertyType, resolveAtom } from "./type-res.js";
import { resolveConcreteElement } from "./dep-graph.js";
import { deref } from "./util.js";

/** Items per array in `fill: "multi"` mode, before minItems/maxItems clamping. */
const MULTI_ITEMS = 2;
/** Kept by `fill: "required"` though optional: PublicationDelivery's `*_AnyVersionedKey` xsd:keys need `@id` + `@version`.
 *  `@id` is left to `required` (use="required" on entities), so required fill still catches its loss (#18/#54). */
const IDENTITY_ATTRS = new Set(["$version"]);

/** One non-repeating `xsd:choice`, as stamped by the converter in `x-netex-choice-groups`. */
export interface ChoiceGroup {
  /** Property names per alternative, in XSD order (nested choices contribute their names too). */
  alts: string[][];
  /** True when the choice must occur (effective minOccurs >= 1, no empty alternative). */
  required: boolean;
}

/** Opt-in fill modes for `fake`. Omitted: every prop, one item per array. */
export interface FakeOpts {
  /** `required`: only `collectRequired` props plus the first alternative of each required choice group.
   *  `multi`: `max(minItems, 2)` items per filled array, capped at `maxItems`. */
  fill?: "required" | "multi";
}

/**
 * Collect `x-netex-choice-groups` along the `$ref`/`allOf` inheritance chain, base first.
 * @param {NetexLibrary} netexLibrary JSON Schema definitions.
 * @param {string} name Definition name.
 * @returns {ChoiceGroup[]} Groups in stamped order (innermost choice first within one schema object).
 */
export function collectChoiceGroups(netexLibrary: NetexLibrary, name: string): ChoiceGroup[] {
  const visited = new Set<string>();
  const own = (s: Def): ChoiceGroup[] => s["x-netex-choice-groups"] ?? [];
  const walk = (n: string): ChoiceGroup[] => {
    if (visited.has(n)) return [];
    visited.add(n);
    const def = netexLibrary[n];
    if (!def) return [];
    if (def.$ref) return walk(deref(def.$ref));
    const inherited = (def.allOf ?? []).flatMap((e: Def) => (e.$ref ? walk(deref(e.$ref)) : own(e)));
    return [...inherited, ...own(def)];
  };
  return walk(name);
}

/**
 * Names `fake` must never emit: each group keeps its first alternative and suppresses names that
 * appear only in its other alternatives; a suppressed name stays out even if a later group's first
 * alternative lists it (e.g. Timeband → StartTime, EndTime, DayOffset).
 */
function suppressedByChoice(groups: ChoiceGroup[]): Set<string> {
  return new Set(groups.flatMap((g) => g.alts.slice(1).flat().filter((n) => !g.alts[0].includes(n))));
}

// ── Code generation helpers ──────────────────────────────────────────────────

/** Return a sensible default value literal for a resolved TypeScript type string. */
export function defaultForType(ts: string): string {
  if ((ts.startsWith('"') || ts.startsWith("'")) && ts.indexOf("|") === -1) return ts;
  if (ts === "string") return '"string"';
  if (ts === "number" || ts === "integer") return "0";
  if (ts === "boolean") return "false";
  if (ts.endsWith("[]")) return "[]";
  if (ts.indexOf("|") !== -1) {
    const first = ts.split("|")[0].trim();
    if (first.startsWith('"')) return first;
    return '"string"';
  }
  if (ts.indexOf("/*") !== -1) {
    const base = ts.slice(0, ts.indexOf(" /*")).trim();
    if (base === "string") return '"string"';
    if (base === "number" || base === "integer") return "0";
    return '"string"';
  }
  return "{} as " + ts;
}

// ── Sample data generation ──────────────────────────────────────────────────

/** Build a fake ref object: `{ value: "XXX:Name:1", $ref: "XXX:Name:1" }`. */
function fakeRef(netexLibrary: NetexLibrary, targetName: string): Record<string, unknown> {
  // Strip trailing "Ref", "RefStructure", "_RefStructure" to get a readable entity name
  const clean = targetName
    .replace(/_?RefStructure$/, "")
    .replace(/Ref$/, "");
  const id = `XXX:${clean || targetName}:1`;
  // Walk the ref target's props to include any attributes
  const def = netexLibrary[targetName];
  if (def) {
    const props = flattenAllOf(netexLibrary, targetName);
    const result: Record<string, unknown> = {};
    for (const p of props) {
      const propName = p.prop[1];
      if (propName === "value") {
        result.value = id;
      } else if (propName === "$ref") {
        result.$ref = id;
      } else if (propName === "$version") {
        result.$version = "1";
      } else if (propName.startsWith("$")) {
        // Other XML attributes — use sensible defaults
        const shape = classifySchema(p.schema);
        if (shape.kind === "enum") {
          // For nameOfRefClass, derive from the ref target name
          if (propName === "$nameOfRefClass") {
            result[propName] = clean || shape.values[0] || "string";
          } else {
            result[propName] = shape.values[0] ?? "string";
          }
        } else if (shape.kind === "primitive") {
          if (shape.format === "date-time") result[propName] = "2025-01-01T00:00:00";
          else if (shape.format === "date") result[propName] = "2025-01-01";
          else if (shape.format === "time") result[propName] = "00:00:00";
          else if (shape.type === "boolean") result[propName] = false;
          else result[propName] = "string";
        }
      }
    }
    if (!("value" in result)) result.value = id;
    if (!("$ref" in result)) result.$ref = id;
    return result;
  }
  return { value: id, $ref: id };
}

/**
 * Try to build a fake for a shallow-complex type (all props are non-complex).
 * Calls `flattenAllOf` once — returns null if any property is complex or there are no props.
 * Used both for the simpleObj atom path and for shallow-complex array/ref handling.
 */
function tryFakeShallow(netexLibrary: NetexLibrary, typeName: string): Record<string, unknown> | null {
  const props = flattenAllOf(netexLibrary, typeName);
  if (props.length === 0) return null;
  const result: Record<string, unknown> = {};
  for (const p of props) {
    const r = resolvePropertyType(netexLibrary, p.schema);
    if (r.complex) return null;
    const propName = p.prop[1];
    const shape = classifySchema(p.schema);
    if (shape.kind === "primitive") {
      if (shape.type === "boolean") result[propName] = false;
      else if (shape.type === "number" || shape.type === "integer") result[propName] = 0;
      else if (shape.format === "date-time") result[propName] = "2025-01-01T00:00:00";
      else if (shape.format === "date") result[propName] = "2025-01-01";
      else if (shape.format === "time") result[propName] = "00:00:00";
      else if (shape.format === "duration") result[propName] = "PT1H";
      else result[propName] = "string";
    } else if (shape.kind === "enum") {
      result[propName] = shape.values[0] ?? "string";
    } else if (shape.kind === "ref") {
      const innerDef = netexLibrary[shape.target];
      if (innerDef?.enum) {
        result[propName] = innerDef.enum[0] ?? "string";
      } else {
        result[propName] = "string";
      }
    }
  }
  return result;
}

/** Follow $ref / allOf-single-ref chains to find the terminal definition name. */
function resolveRefTarget(netexLibrary: NetexLibrary, name: string): string {
  const visited = new Set<string>();
  let current = name;
  while (!visited.has(current)) {
    visited.add(current);
    const d = netexLibrary[current];
    if (!d) break;
    if (d.$ref) {
      current = d.$ref.replace("#/definitions/", "");
      continue;
    }
    if (d.allOf) {
      const refs = d.allOf.filter((e: Def) => e.$ref);
      const hasOwnProps = d.allOf.some((e: Def) => e.properties);
      if (refs.length === 1 && !hasOwnProps && !d.properties) {
        current = refs[0].$ref.replace("#/definitions/", "");
        continue;
      }
    }
    break;
  }
  return current;
}

/**
 * Build a fake for an unannotated collection wrapper (e.g. KeyListStructure).
 *
 * These wrappers have a single array property whose items are ref-typed.
 * Returns an object with one key (the child element name) mapped to a
 * one-element array containing a fake child, or null if the pattern doesn't match.
 */
function fakeCollectionWrapper(
  netexLibrary: NetexLibrary,
  structName: string,
  reps: (arraySchema: Def) => number,
): Record<string, unknown> | null {
  const def = netexLibrary[structName];
  if (!def?.properties) return null;
  const keys = Object.keys(def.properties);
  if (keys.length !== 1) return null;
  const childSchema = def.properties[keys[0]];
  if (childSchema.type !== "array" || !childSchema.items) return null;
  // Resolve the item type
  const itemShape = classifySchema(childSchema.items);
  if (itemShape.kind !== "ref" && itemShape.kind !== "refArray") return null;
  const itemTarget = itemShape.kind === "ref" ? itemShape.target : itemShape.target;
  const shallow = tryFakeShallow(netexLibrary, itemTarget);
  if (shallow) return { [keys[0]]: repeat(shallow, reps(childSchema)) };
  return null;
}

/** `n` shallow copies of `item`. */
function repeat(item: Record<string, unknown>, n: number): Record<string, unknown>[] {
  return Array.from({ length: n }, () => ({ ...item }));
}

/**
 * Generate a fully populated fake object from JSON Schema definitions.
 *
 * Uses `flattenAllOf` (pre-inline) to collect all properties, then fills
 * each with a sensible default value based on its resolved type.
 *
 * Choices: reads `x-netex-choice-groups` along the inheritance chain when present
 * (first alternative of each group), else falls back to the flat `x-netex-choice` stamp.
 *
 * @param {NetexLibrary} netexLibrary JSON Schema definitions.
 * @param {string} name Definition name.
 * @param {FakeOpts} [opts] Opt-in fill mode; default fills every prop with one item per array.
 * @returns {Record<string, unknown>} Stem object, input for `serialize`.
 */
export function fake(netexLibrary: NetexLibrary, name: string, opts?: FakeOpts): Record<string, unknown> {
  const props = flattenAllOf(netexLibrary, name);
  const result: Record<string, unknown> = {};
  const usedChoiceGroups = new Set<string>();
  const groups = collectChoiceGroups(netexLibrary, name);
  const suppressed = suppressedByChoice(groups);
  const keep =
    opts?.fill === "required"
      ? new Set([...collectRequired(netexLibrary, name), ...groups.filter((g) => g.required).flatMap((g) => g.alts[0])])
      : null;
  const skip = ([raw, canon]: [string, string]): boolean =>
    suppressed.has(raw) || (keep !== null && !keep.has(raw) && !IDENTITY_ATTRS.has(canon));
  // Only a real occurrence array repeats; a wrapper that merely resolves to T[] stays single.
  const reps = (s: Def): number =>
    opts?.fill === "multi" && s.type === "array" ? Math.min(Math.max(s.minItems ?? 0, MULTI_ITEMS), s.maxItems ?? Infinity) : 1;

  for (const p of props) {
    const propName = p.prop[1];
    const schema = p.schema;

    if (skip(p.prop)) continue;

    // Legacy flat stamp: only emit the first alternative from each choice group
    const choiceGroup = groups.length ? undefined : (schema["x-netex-choice"] as string[] | undefined);
    if (choiceGroup) {
      const groupKey = choiceGroup.join(",");
      if (usedChoiceGroups.has(groupKey)) continue;
      usedChoiceGroups.add(groupKey);
    }

    // x-fixed-single-enum: use the context-resolved value
    if (typeof schema["x-fixed-single-enum"] === "string") {
      result[propName] = name;
      continue;
    }

    // Dynamic NameOfClass ref — use the parent type name as a sensible default
    if (isDynNocRef(schema)) {
      result[propName] = name;
      continue;
    }

    // $id attribute
    if (propName === "$id") {
      result[propName] = `ENT:${name}:1`;
      continue;
    }
    // $version attribute
    if (propName === "$version") {
      result[propName] = "1";
      continue;
    }

    const resolved = resolvePropertyType(netexLibrary, schema, name);

    // Enum name (stamped enumeration)
    if (resolved.via && resolved.via.length > 0) {
      const lastHop = resolved.via[resolved.via.length - 1];
      if (lastHop.rule === "enum") {
        const enumDef = netexLibrary[lastHop.name];
        if (enumDef?.enum) {
          // Enum list (x-netex-atom:array)
          if (resolved.ts.endsWith("[]")) {
            result[propName] = [enumDef.enum[0]];
          } else {
            result[propName] = enumDef.enum[0];
          }
          continue;
        }
      }
    }

    // Reference type
    const shape = classifySchema(schema);
    if (shape.kind === "ref") {
      const targetDef = netexLibrary[shape.target];
      const role = defRole(targetDef);
      if (role === "reference") {
        result[propName] = fakeRef(netexLibrary, shape.target);
        continue;
      }
      if (role === "abstract" && targetDef?.["x-netex-sg-members"]) {
        const concrete = resolveConcreteElement(netexLibrary, shape.target);
        result[propName] = fakeRef(netexLibrary, concrete);
        continue;
      }
      if (role === "collection") {
        result[propName] = [];
        continue;
      }

      // Empty-object types (e.g. Extensions — xsd:any wrapper, no properties)
      const resolvedTarget = resolveRefTarget(netexLibrary, shape.target);
      const resolvedDef = netexLibrary[resolvedTarget];
      if (resolvedDef && resolvedDef.type === "object" && !resolvedDef.properties && !resolvedDef.allOf) {
        // Skip — emitting content for an element-only empty type causes validation errors
        continue;
      }

      // Unannotated collection wrapper (e.g. keyList → KeyListStructure, privateCodes → PrivateCodesStructure)
      // Single array property, no role/atom — emit one child element
      if (resolvedDef && !resolvedDef["x-netex-role"] && !resolvedDef["x-netex-atom"]) {
        const child = fakeCollectionWrapper(netexLibrary, resolvedTarget, reps);
        if (child) {
          result[propName] = child;
          continue;
        }
      }

      // Atom types (simpleObj)
      const atom = resolveAtom(netexLibrary, shape.target);
      if (atom === "simpleObj") {
        result[propName] = tryFakeShallow(netexLibrary, shape.target) ?? {};
        continue;
      }
      // Single-prop atom collapses to primitive — check format on terminal def
      if (atom && atom !== "array") {
        const terminalName = resolveRefTarget(netexLibrary, shape.target);
        const fmt = netexLibrary[terminalName]?.format;
        if (fmt === "duration") result[propName] = "PT1H";
        else if (fmt === "date-time") result[propName] = "2025-01-01T00:00:00";
        else if (fmt === "date") result[propName] = "2025-01-01";
        else if (fmt === "time") result[propName] = "00:00:00";
        else if (atom === "string") result[propName] = "string";
        else if (atom === "number" || atom === "integer") result[propName] = 0;
        else if (atom === "boolean") result[propName] = false;
        else result[propName] = "string";
        continue;
      }
    }

    // Primitives
    if (!resolved.complex) {
      const ts = resolved.ts;
      if (ts === "boolean") {
        result[propName] = false;
        continue;
      }
      if (ts === "number" || ts === "integer") {
        result[propName] = 0;
        continue;
      }
      if (ts.includes("/* date-time */")) {
        result[propName] = "2025-01-01T00:00:00";
        continue;
      }
      if (ts.includes("/* date */")) {
        result[propName] = "2025-01-01";
        continue;
      }
      if (ts.includes("/* time */")) {
        result[propName] = "00:00:00";
        continue;
      }
      if (ts.includes("/* duration */")) {
        result[propName] = "PT1H";
        continue;
      }
      // Fixed literal (single quoted value, no union)
      if (ts.startsWith('"') && !ts.includes("|")) {
        result[propName] = JSON.parse(ts);
        continue;
      }
      if (ts === "string" || ts.startsWith('"')) {
        result[propName] = "string";
        continue;
      }
      if (ts.endsWith("[]")) {
        result[propName] = [];
        continue;
      }
      result[propName] = "string";
      continue;
    }

    // Shallow-complex: all inner props are non-complex — fill with tryGenShallowMock
    if (resolved.complex) {
      if (resolved.ts.endsWith("[]")) {
        // Array type (e.g. TextType[], KeyValueStructure[]) — one-element sample (multi: bounds-clamped)
        const itemType = resolved.ts.slice(0, -2);
        const shallow = netexLibrary[itemType] ? tryFakeShallow(netexLibrary, itemType) : null;
        if (shallow) {
          result[propName] = repeat(shallow, reps(schema));
          continue;
        }
      } else if (shape.kind === "ref") {
        // Single ref (e.g. PassengerCapacity → PassengerCapacityStructure)
        const shallow = netexLibrary[shape.target] ? tryFakeShallow(netexLibrary, shape.target) : null;
        if (shallow) {
          result[propName] = shallow;
          continue;
        }
      }
    }

    // Non-shallow refArray — empty array fallback
    if (shape.kind === "refArray") {
      result[propName] = [];
      continue;
    }

    // Complex types with nested complexity — omit to keep fake shallow
  }

  return result;
}

// ── Interface-shape transform ────────────────────────────────────────────────

/**
 * Transform a `fake()` output to match the shape declared by `generateInterface()`.
 *
 * `fake()` produces schema-faithful objects (wrapper structures, full ref
 * objects). `generateInterface()` declares a flattened shape after type
 * resolution rules have been applied. This function bridges the gap:
 *
 * 1. **Collection unwrap** — where `resolvePropertyType` applied "array-unwrap"
 *    (e.g. `keyList: { KeyValue: [...] }` → `keyList: [...]`)
 * 2. **Excluded props** — strips properties from the output (see `buildExclSet`)
 *
 * Collapse hooks (#30):
 * - `collapse.collapseRefs`: ref object → `$ref` string
 * - `collapse.collapseCollections`: RelStructure → unwrapped child object
 */
export function flattenFake(
  netexLibrary: NetexLibrary,
  name: string,
  mock: Record<string, unknown>,
  opts?: { excludeProps?: Set<string>; props?: FlatProperty[]; collapse?: CollapseOpts },
): Record<string, unknown> {
  const props = opts?.props ?? flattenAllOf(netexLibrary, name);
  const collapse = opts?.collapse;
  const result = { ...mock };

  for (const p of props) {
    const canon = p.prop[1];

    // Fast-path: skip introspection for excluded props
    if (opts?.excludeProps?.has(canon)) {
      delete result[canon];
      continue;
    }

    if (!(canon in result) || result[canon] === undefined) continue;

    // Collapse refs: { value, $ref, ... } → "$ref" string
    if (collapse?.collapseRefs && isRefType(p.schema)) {
      const cr = collapseRef(netexLibrary, canon, p.schema);
      if (cr) {
        const val = result[canon];
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const obj = val as Record<string, unknown>;
          const ref = obj.$ref ?? obj.value;
          if (ref !== undefined) result[canon] = ref;
          else delete result[canon];
        }
        continue;
      }
    }

    // Collapse collections: prefer ref-path (Ref child), fall back to entity-path
    if (collapse?.collapseCollections && isRefType(p.schema)) {
      const ccRef = collapseCollAsRef(netexLibrary, canon, p.schema);
      if (ccRef) {
        const val = result[canon];
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const refChild = (val as Record<string, unknown>)[ccRef.refChildKey];
          if (refChild && typeof refChild === "object" && !Array.isArray(refChild)) {
            const obj = refChild as Record<string, unknown>;
            const ref = obj.$ref ?? obj.value;
            if (ref !== undefined) result[canon] = ref;
            else delete result[canon];
          } else {
            delete result[canon];
          }
        } else if (Array.isArray(val) && val.length === 0) {
          delete result[canon];
        }
        continue;
      }
      const cc = collapseColl(netexLibrary, canon, p.schema);
      if (cc) {
        const val = result[canon];
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const inner = (val as Record<string, unknown>)[cc.childKey];
          if (inner !== undefined) result[canon] = inner;
          else delete result[canon];
        } else if (Array.isArray(val) && val.length === 0) {
          delete result[canon];
        }
        continue;
      }
    }

    const shape = classifySchema(p.schema);
    if (shape.kind !== "ref") continue;

    const resolved = resolvePropertyType(netexLibrary, p.schema, name);

    // Collection unwrap: resolvePropertyType says T[] but fake() produced { ChildKey: [...] }
    if (resolved.ts.endsWith("[]") && resolved.via?.some((h) => h.rule === "array-unwrap")) {
      const val = result[canon];
      if (val && typeof val === "object" && !Array.isArray(val)) {
        const inner = val as Record<string, unknown>;
        const keys = Object.keys(inner);
        if (keys.length === 1 && Array.isArray(inner[keys[0]])) {
          result[canon] = inner[keys[0]];
        }
      }
    }
  }

  // Remove excluded props not covered by flattenAllOf (inherited base props)
  if (opts?.excludeProps) {
    for (const k of opts.excludeProps) {
      if (k in result) delete result[k];
    }
  }

  return result;
}

/**
 * Build a formatted XML string from a pre-transformed XML-ready object.
 *
 * Takes the output of `toXmlShape` (with `@_`-prefixed attributes, `#text`
 * for simpleContent, correct property ordering) and wraps it in an XMLBuilder
 * call. This is a thin formatting layer — no schema awareness.
 */
export function buildXml(name: string, xmlShape: Record<string, unknown>): string {
  const builder = new XMLBuilder({
    format: true,
    indentBy: "  ",
    ignoreAttributes: false,
  });
  return builder.build({ [name]: xmlShape }) as string;
}

// ── Schema-aware XML transform ──────────────────────────────────────────────

/**
 * Convention-only fallback for objects without schema context.
 *
 * Applies the same rules as `toXmlShape` but without property ordering
 * or ref-target recursion. Used when a nested object's definition isn't known.
 */
function toXmlShapePlain(obj: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const hasDollarKey = Object.keys(obj).some((k) => k.startsWith("$"));
  const isSimpleContent = "value" in obj && hasDollarKey;
  for (const [key, val] of Object.entries(obj)) {
    if (val === undefined) continue;
    if (key.startsWith("$")) {
      out[`@_${key.slice(1)}`] = typeof val === "boolean" ? String(val) : val;
    } else if (isSimpleContent && key === "value") {
      out["#text"] = typeof val === "boolean" ? String(val) : val;
    } else if (Array.isArray(val)) {
      out[key] = val.map((item) =>
        typeof item === "object" && item !== null
          ? toXmlShapePlain(item as Record<string, unknown>)
          : typeof item === "boolean"
            ? String(item)
            : item,
      );
    } else if (typeof val === "object" && val !== null) {
      out[key] = toXmlShapePlain(val as Record<string, unknown>);
    } else if (typeof val === "boolean") {
      out[key] = String(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

/**
 * Schema-aware transform from stem shape to fast-xml-parser XMLBuilder shape.
 *
 * Converts a flat fake object (from `fake`) to the nested structure
 * that `XMLBuilder` needs for valid XML output:
 *
 * 1. **Property ordering** — iterates properties in JSON Schema definition
 *    order (which matches the XSD `xsd:sequence`), not `obj` key order.
 * 2. **Attributes** — `$`-prefixed keys become `@_`-prefixed.
 * 3. **simpleContent** — for `x-netex-atom: "simpleObj"` types (e.g. refs),
 *    the `value` key becomes `#text`.
 * 4. **Booleans** — stringified (XML text nodes must be strings).
 * 5. **Ref-typed properties** — recurse with the ref target's definition.
 * 6. **Arrays** — map items recursively for ref-typed arrays.
 *
 * @param netexLibrary  JSON Schema definitions.
 * @param name  Definition name (follows $ref chains via `flattenAllOf`).
 * @param obj   Stem object (e.g. from `fake`).
 */
export function toXmlShape(
  netexLibrary: NetexLibrary,
  name: string,
  obj: Record<string, unknown>,
): Record<string, unknown> {
  const schemaProps = flattenAllOf(netexLibrary, name);
  if (schemaProps.length === 0) return toXmlShapePlain(obj);

  const isSimpleContent = resolveAtom(netexLibrary, name) === "simpleObj";
  const out: Record<string, unknown> = {};
  const processed = new Set<string>();

  for (const p of schemaProps) {
    const canonName = p.prop[1];
    if (processed.has(canonName)) continue;
    processed.add(canonName);
    if (!(canonName in obj)) continue;
    const val = obj[canonName];
    if (val === undefined) continue;

    // Attributes: $ → @_
    if (canonName.startsWith("$")) {
      out[`@_${canonName.slice(1)}`] = typeof val === "boolean" ? String(val) : val;
      continue;
    }

    // simpleContent: value → #text
    if (isSimpleContent && canonName === "value") {
      out["#text"] = typeof val === "boolean" ? String(val) : val;
      continue;
    }

    const shape = classifySchema(p.schema);

    // Abstract element substitution: replace abstract head with first concrete member
    let xmlName = canonName;
    let refTarget = shape.kind === "ref" ? shape.target : shape.kind === "refArray" ? shape.target : undefined;
    if (refTarget) {
      const targetDef = netexLibrary[refTarget];
      if (targetDef?.["x-netex-role"] === "abstract" && targetDef?.["x-netex-sg-members"]) {
        const concrete = resolveConcreteElement(netexLibrary, refTarget);
        xmlName = concrete;
        refTarget = concrete;
      }
    }

    if (typeof val === "boolean") {
      out[xmlName] = String(val);
    } else if (Array.isArray(val)) {
      if (shape.kind === "refArray") {
        out[xmlName] = val.map((item) =>
          typeof item === "object" && item !== null
            ? toXmlShape(netexLibrary, refTarget!, item as Record<string, unknown>)
            : typeof item === "boolean"
              ? String(item)
              : item,
        );
      } else {
        out[xmlName] = val.map((item) =>
          typeof item === "object" && item !== null
            ? toXmlShapePlain(item as Record<string, unknown>)
            : typeof item === "boolean"
              ? String(item)
              : item,
        );
      }
    } else if (typeof val === "object" && val !== null) {
      if (shape.kind === "ref") {
        out[xmlName] = toXmlShape(
          netexLibrary,
          refTarget!,
          val as Record<string, unknown>,
        );
      } else {
        out[xmlName] = toXmlShapePlain(val as Record<string, unknown>);
      }
    } else {
      out[xmlName] = val;
    }
  }

  // Keys in obj not covered by schema (defensive fallback)
  for (const key of Object.keys(obj)) {
    if (processed.has(key)) continue;
    const val = obj[key];
    if (val === undefined) continue;
    if (key.startsWith("$")) {
      out[`@_${key.slice(1)}`] = typeof val === "boolean" ? String(val) : val;
    } else if (typeof val === "boolean") {
      out[key] = String(val);
    } else if (typeof val === "object" && val !== null) {
      out[key] = Array.isArray(val)
        ? val.map((item) =>
            typeof item === "object" && item !== null
              ? toXmlShapePlain(item as Record<string, unknown>)
              : typeof item === "boolean"
                ? String(item)
                : item,
          )
        : toXmlShapePlain(val as Record<string, unknown>);
    } else {
      out[key] = val;
    }
  }

  return out;
}

/**
 * Serialize a stem object to formatted XML.
 *
 * Composes `toXmlShape` (schema-aware transform) and `buildXml` (XMLBuilder
 * formatting). This is the recommended single-call API for producing valid
 * XML from `fake` output.
 *
 * @param netexLibrary  JSON Schema definitions.
 * @param name  Definition name (root element name in XML).
 * @param obj   Stem object (e.g. from `fake`).
 */
export function serialize(
  netexLibrary: NetexLibrary,
  name: string,
  obj: Record<string, unknown>,
): string {
  return buildXml(name, toXmlShape(netexLibrary, name, obj));
}
