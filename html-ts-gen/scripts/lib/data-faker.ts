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
import type { NetexLibrary, Def, FlatProperty, ChoiceGroup } from "./types.js";
import type { CollapseOpts } from "./collapse.js";
import { collapseRef, collapseColl, collapseCollAsRef, resolveCollRefVerStruct, resolveCollVerStruct } from "./collapse.js";
import { classifySchema, defRole, isDynNocRef, isRefType, refTarget } from "./classify.js";
import { flattenAllOf, collectRequired, collectChoiceGroups } from "./schema-nav.js";
import { resolvePropertyType, resolveAtom } from "./type-res.js";
import { resolveConcreteElement } from "./dep-graph.js";

/** Minimum items per array: default/required fill, and `fill: "multi"` (both raised by minItems, capped by maxItems). */
const MIN_ITEMS = 1, MULTI_ITEMS = 2;

/** Opt-in fill modes for `fake`. Omitted: every prop, `max(minItems, 1)` items per array. */
export interface FakeOpts {
  /** `required`: only `collectRequired` props plus the picked alternative of each required choice group.
   *  `multi`: `max(minItems, 2)` items per array, capped at `maxItems`. */
  fill?: "required" | "multi";
}

/**
 * Greedy choice pick, innermost group first: each group takes its first alternative that still has a
 * non-suppressed name, then suppresses every name found only in its other alternatives (even one an
 * inner group picked: the outer choice ruled that branch out).
 * Timeband → StartTime, EndTime, DayOffset; G1=(A|B), G2=(B|C) → A, C; (B|C) inside (A|(B|C)) → A.
 */
function pickChoices(groups: ChoiceGroup[]): { picked: string[][]; suppressed: Set<string> } {
  return groups.reduce(
    ({ picked, suppressed }, g) => {
      const alt = g.alts.find((a) => a.some((n) => !suppressed.has(n))) ?? g.alts[0];
      const drop = g.alts.filter((a) => a !== alt).flat().filter((n) => !alt.includes(n));
      return { picked: [...picked, alt], suppressed: new Set([...suppressed, ...drop]) };
    },
    { picked: [] as string[][], suppressed: new Set<string>() },
  );
}

/** An `xsd:maxOccurs > 1` array (not an inline `xsd:list`, which is one text value). */
const isOccurrenceArray = (s: Def): boolean => s.type === "array" && !!s.items && s["x-netex-atom"] !== "array";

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
    } else if (shape.kind === "refArray" && netexLibrary[shape.target]?.enum) {
      // xsd:list of enum tokens (e.g. InfoLink @typeOfInfoLink): one valid token
      result[propName] = [netexLibrary[shape.target].enum[0]];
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

/**
 * Fake a `_RelStructure` collection with the child the collapse logic picks (a Ref child
 * first, else its single entity/structure child), repeated per the child's bounds.
 * Other children stay out, so collapsed and uncollapsed views agree. Null when neither fits.
 */
function fakeCollection(
  netexLibrary: NetexLibrary,
  collName: string,
  reps: (arraySchema: Def) => number,
): Record<string, unknown> | null {
  const key = resolveCollRefVerStruct(netexLibrary, collName)?.refChildKey
    ?? resolveCollVerStruct(netexLibrary, collName)?.childKey;
  const child = key && flattenAllOf(netexLibrary, collName).find((p) => p.prop[1] === key);
  if (!child) return null;
  const isArr = child.schema.type === "array" && child.schema.items;
  const itemSchema = isArr ? child.schema.items : child.schema;
  const target = refTarget(itemSchema);
  const item = fakeValue(netexLibrary, collName, key, itemSchema, reps)
    ?? (target ? fakeMinimal(netexLibrary, target) : undefined);
  if (item === undefined || (Array.isArray(item) && item.length === 0)) return null;
  return { [key]: isArr ? repeat(item, reps(child.schema)) : item };
}

/** Types being minimally faked right now; breaks entity → collection → entity cycles. */
const minimalInProgress = new Set<string>();

/**
 * A minimal valid instance of a complex item the shallow faker can't build: its required
 * properties, plus `$version` when it has one (PublicationDelivery's `*_AnyVersionedKey`
 * xsd:keys need `@id` + `@version` on nested entities too). Undefined on a cycle.
 */
function fakeMinimal(netexLibrary: NetexLibrary, name: string): Record<string, unknown> | undefined {
  if (minimalInProgress.has(name)) return undefined;
  minimalInProgress.add(name);
  try {
    const out = fake(netexLibrary, name, { fill: "required" });
    const hasVersion = flattenAllOf(netexLibrary, name).some((p) => p.prop[1] === "$version");
    return hasVersion ? { ...out, $version: "1" } : out;
  } finally {
    minimalInProgress.delete(name);
  }
}

/** `n` independent copies of `item`. */
function repeat<T>(item: T, n: number): T[] {
  // Distinct $id per copy: identity constraints (xsd:key/unique) reject duplicate ids.
  return Array.from({ length: n }, (_, i) => {
    const copy = structuredClone(item);
    if (i > 0 && isObj(copy) && typeof copy.$id === "string") copy.$id = `${copy.$id}-${i + 1}`;
    return copy;
  });
}

/**
 * Generate a fully populated fake object from JSON Schema definitions.
 *
 * Uses `flattenAllOf` (pre-inline) to collect all properties, then fills
 * each with a sensible default value based on its resolved type.
 *
 * Choices: reads `x-netex-choice-groups` along the inheritance chain and emits one
 * alternative per group (see `pickChoices`). Arrays get `max(minItems, 1)` items
 * (`multi`: `max(minItems, 2)`), capped at `maxItems`.
 *
 * @param {NetexLibrary} netexLibrary JSON Schema definitions.
 * @param {string} name Definition name.
 * @param {FakeOpts} [opts] Opt-in fill mode; default fills every prop.
 * @returns {Record<string, unknown>} Stem object, input for `serialize`.
 */
export function fake(netexLibrary: NetexLibrary, name: string, opts?: FakeOpts): Record<string, unknown> {
  const groups = collectChoiceGroups(netexLibrary, name);
  const { picked, suppressed } = pickChoices(groups);
  const keep =
    opts?.fill === "required"
      ? new Set([...collectRequired(netexLibrary, name), ...groups.flatMap((g, i) => (g.required ? picked[i] : []))])
      : null;
  const reps = (s: Def): number =>
    Math.min(Math.max(s.minItems ?? 0, opts?.fill === "multi" ? MULTI_ITEMS : MIN_ITEMS), s.maxItems ?? Infinity);

  const entries = flattenAllOf(netexLibrary, name)
    .filter(({ prop: [raw] }) => !suppressed.has(raw) && (!keep || keep.has(raw)))
    .map(({ prop: [, propName], schema }) => {
      if (!isOccurrenceArray(schema)) return [propName, fakeValue(netexLibrary, name, propName, schema, reps)] as const;
      const item = fakeValue(netexLibrary, name, propName, schema.items, reps);
      return [propName, item === undefined ? [] : repeat(item, reps(schema))] as const;
    });
  return Object.fromEntries(entries.filter(([, v]) => v !== undefined));
}

/** Fake one (non-occurrence-array) value; `undefined` means omit the property. */
function fakeValue(
  netexLibrary: NetexLibrary,
  name: string,
  propName: string,
  schema: Def,
  reps: (arraySchema: Def) => number,
): unknown {
  // x-fixed-single-enum: use the context-resolved value
  if (typeof schema["x-fixed-single-enum"] === "string") return name;

  // Dynamic NameOfClass ref — use the parent type name as a sensible default
  if (isDynNocRef(schema)) return name;

  if (propName === "$id") return `ENT:${name}:1`;
  if (propName === "$version") return "1";

  const resolved = resolvePropertyType(netexLibrary, schema, name);

  // Enum name (stamped enumeration); a `T[]` here is an xsd:list of enum tokens
  const lastHop = resolved.via?.[resolved.via.length - 1];
  if (lastHop?.rule === "enum") {
    const enumDef = netexLibrary[lastHop.name];
    if (enumDef?.enum) return resolved.ts.endsWith("[]") ? [enumDef.enum[0]] : enumDef.enum[0];
  }

  // Reference type
  const shape = classifySchema(schema);
  if (shape.kind === "ref") {
    const targetDef = netexLibrary[shape.target];
    const role = defRole(targetDef);
    if (role === "reference") return fakeRef(netexLibrary, shape.target);
    if (role === "abstract" && targetDef?.["x-netex-sg-members"]) {
      return fakeRef(netexLibrary, resolveConcreteElement(netexLibrary, shape.target));
    }
    if (role === "collection") return fakeCollection(netexLibrary, shape.target, reps) ?? [];

    // Empty-object types (e.g. Extensions — xsd:any wrapper, no properties).
    // Skip — emitting content for an element-only empty type causes validation errors
    const resolvedTarget = resolveRefTarget(netexLibrary, shape.target);
    const resolvedDef = netexLibrary[resolvedTarget];
    if (resolvedDef && resolvedDef.type === "object" && !resolvedDef.properties && !resolvedDef.allOf) return undefined;

    // Unannotated collection wrapper (e.g. keyList → KeyListStructure, privateCodes → PrivateCodesStructure)
    if (resolvedDef && !resolvedDef["x-netex-role"] && !resolvedDef["x-netex-atom"]) {
      const child = fakeCollectionWrapper(netexLibrary, resolvedTarget, reps);
      if (child) return child;
    }

    // Atom types (simpleObj)
    const atom = resolveAtom(netexLibrary, shape.target);
    if (atom === "simpleObj") return tryFakeShallow(netexLibrary, shape.target) ?? {};
    // Single-prop atom collapses to primitive — check format on terminal def
    if (atom && atom !== "array") {
      const fmt = netexLibrary[resolveRefTarget(netexLibrary, shape.target)]?.format;
      if (fmt === "duration") return "PT1H";
      if (fmt === "date-time") return "2025-01-01T00:00:00";
      if (fmt === "date") return "2025-01-01";
      if (fmt === "time") return "00:00:00";
      if (atom === "number" || atom === "integer") return 0;
      if (atom === "boolean") return false;
      return "string";
    }
  }

  // Primitives
  if (!resolved.complex) {
    const ts = resolved.ts;
    if (ts === "boolean") return false;
    if (ts === "number" || ts === "integer") return 0;
    if (ts.includes("/* date-time */")) return "2025-01-01T00:00:00";
    if (ts.includes("/* date */")) return "2025-01-01";
    if (ts.includes("/* time */")) return "00:00:00";
    if (ts.includes("/* duration */")) return "PT1H";
    // Fixed literal (single quoted value, no union)
    if (ts.startsWith('"') && !ts.includes("|")) return JSON.parse(ts);
    if (ts === "string" || ts.startsWith('"')) return "string";
    // xsd:list of primitives: one token
    if (ts.endsWith("[]")) return [{ number: 0, integer: 0, boolean: false }[ts.slice(0, -2)] ?? "string"];
    return "string";
  }

  // Shallow-complex: all inner props are non-complex
  if (resolved.ts.endsWith("[]")) {
    // Wrapper resolving to T[] (e.g. TextType[], KeyValueStructure[]) — one-element sample
    const itemType = resolved.ts.slice(0, -2);
    const shallow = netexLibrary[itemType] ? tryFakeShallow(netexLibrary, itemType) : null;
    if (shallow) return [shallow];
  } else if (shape.kind === "ref") {
    // Single ref (e.g. PassengerCapacity → PassengerCapacityStructure)
    const shallow = netexLibrary[shape.target] ? tryFakeShallow(netexLibrary, shape.target) : null;
    if (shallow) return shallow;
  }

  // Non-shallow refArray — empty array fallback
  if (shape.kind === "refArray") return [];

  // Complex types with nested complexity — omit to keep fake shallow
  return undefined;
}

// ── Interface-shape transform ────────────────────────────────────────────────

/** Attribute or text value for XMLBuilder: booleans as text, xsd:list arrays as one space-separated token string. */
const xmlText = (v: unknown): unknown => (Array.isArray(v) ? v.join(" ") : typeof v === "boolean" ? String(v) : v);
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** A faked ref object (or array of them) → its ref string(s); undefined when nothing is left. */
const refsOf = (v: unknown): unknown => {
  const one = (o: unknown) => (isObj(o) ? (o.$ref ?? o.value) : undefined);
  if (!Array.isArray(v)) return one(v);
  const refs = v.map(one).filter((r) => r !== undefined);
  return refs.length > 0 ? refs : undefined;
};
const setOrDelete = (o: Record<string, unknown>, k: string, v: unknown): void => {
  if (v === undefined) delete o[k];
  else o[k] = v;
};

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
        setOrDelete(result, canon, refsOf(result[canon]));
        continue;
      }
    }

    // Collapse collections: prefer ref-path (Ref child), fall back to entity-path
    if (collapse?.collapseCollections && isRefType(p.schema)) {
      const ccRef = collapseCollAsRef(netexLibrary, canon, p.schema);
      if (ccRef) {
        const val = result[canon];
        const refChild = isObj(val) ? val[ccRef.refChildKey] : undefined;
        setOrDelete(result, canon, refsOf(refChild));
        continue;
      }
      const cc = collapseColl(netexLibrary, canon, p.schema);
      if (cc) {
        const val = result[canon];
        if (val && typeof val === "object" && !Array.isArray(val)) {
          const inner = (val as Record<string, unknown>)[cc.childKey];
          // Unwrapped items are cc.target objects: flatten them too (their refs collapse as well)
          const flatItem = (i: unknown) => (isObj(i) ? flattenFake(netexLibrary, cc.target, i, { collapse }) : i);
          setOrDelete(result, canon, Array.isArray(inner) ? inner.map(flatItem) : inner === undefined ? undefined : flatItem(inner));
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
      out[`@_${key.slice(1)}`] = xmlText(val);
    } else if (isSimpleContent && key === "value") {
      out["#text"] = xmlText(val);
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
      out[`@_${canonName.slice(1)}`] = xmlText(val);
      continue;
    }

    // simpleContent: value → #text
    if (isSimpleContent && canonName === "value") {
      out["#text"] = xmlText(val);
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
      out[`@_${key.slice(1)}`] = xmlText(val);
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
