/** Schema navigation: inheritance walking, property flattening, inlining. */

import type { ChoiceGroup, Def, NetexLibrary, FlatProperty, InheritanceNode } from "./types.js";
import { deref, canonicalPropName } from "./util.js";
import { resolveType } from "./classify.js";

/** Base types inherited by every NeTEx entity — infrastructure clutter (id, version, status, etc.). */
export const OMNIPRESENT_DEFS = new Set([
  "EntityStructure",
  "EntityInVersionStructure",
]);

/** Omnipresent props retained even when omni-filtering — required for valid NeTEx XML. */
export const ESSENTIAL_OMNI_PROPS = new Set(["$id", "$version"]);

/**
 * Build a merged exclusion set from explicit prop names + optional omni filtering.
 * Shared by CLI (ts-gen) and browser (schema-viewer-host-app).
 */
export function buildExclSet(
  allProps: FlatProperty[],
  opts?: { omni?: boolean; explicit?: Set<string> },
): Set<string> | undefined {
  const excl = new Set(opts?.explicit ?? []);
  if (opts?.omni) {
    const kept = new Set(
      allProps.filter((p) => !OMNIPRESENT_DEFS.has(p.origin)).map((p) => p.prop[1]),
    );
    for (const p of allProps)
      if (!kept.has(p.prop[1]) && !ESSENTIAL_OMNI_PROPS.has(p.prop[1])) excl.add(p.prop[1]);
  }
  return excl.size > 0 ? excl : undefined;
}

/** Flatten allOf inheritance to a list of properties with their origin type. */
export function flattenAllOf(
  netexLibrary: NetexLibrary,
  name: string,
  opts?: { excludeOmni?: boolean },
): FlatProperty[] {
  const results: FlatProperty[] = [];
  const visited = new Set<string>();

  function walk(n: string): void {
    if (visited.has(n)) return;
    visited.add(n);
    const def = netexLibrary[n];
    if (!def) return;
    if (def.$ref) {
      walk(deref(def.$ref));
      return;
    }
    if (def.allOf) {
      for (const entry of def.allOf) {
        if (entry.$ref) {
          walk(deref(entry.$ref));
        } else if (entry.properties) {
          for (const [pn, pv] of Object.entries(entry.properties) as [string, Def][]) {
            results.push({
              prop: [pn, canonicalPropName(pn, pv)],
              type: resolveType(pv),
              desc: pv.description || "",
              origin: n,
              schema: pv,
            });
          }
        }
      }
    }
    if (def.properties) {
      for (const [pn, pv] of Object.entries(def.properties) as [string, Def][]) {
        if (!results.some((r) => r.prop[0] === pn && r.origin === n)) {
          results.push({
            prop: [pn, canonicalPropName(pn, pv)],
            type: resolveType(pv),
            desc: pv.description || "",
            origin: n,
            schema: pv,
          });
        }
      }
    }
  }
  walk(name);
  return opts?.excludeOmni ? results.filter((r) => !OMNIPRESENT_DEFS.has(r.origin)) : results;
}

/**
 * Schema objects along the `$ref`/`allOf` inheritance chain, base first: each allOf entry
 * (after its `$ref` parent) and then the def itself. A bare `$ref` alias contributes only its target.
 */
function chainSchemas(netexLibrary: NetexLibrary, name: string): Def[] {
  const visited = new Set<string>();
  const walk = (n: string): Def[] => {
    if (visited.has(n)) return [];
    visited.add(n);
    const def = netexLibrary[n];
    if (!def) return [];
    if (def.$ref) return walk(deref(def.$ref));
    const fromAllOf = (def.allOf ?? []).flatMap((e: Def) => [...(e.$ref ? walk(deref(e.$ref)) : []), e]);
    return [...fromAllOf, def];
  };
  return walk(name);
}

/**
 * Collect `x-netex-choice-groups` along the inheritance chain, base first.
 * @param {NetexLibrary} netexLibrary JSON Schema definitions.
 * @param {string} name Definition name.
 * @returns {ChoiceGroup[]} Groups in stamped order (innermost choice first within one schema object).
 */
export function collectChoiceGroups(netexLibrary: NetexLibrary, name: string): ChoiceGroup[] {
  return chainSchemas(netexLibrary, name).flatMap((s) => s["x-netex-choice-groups"] ?? []);
}

/** Collect all required property names from the inheritance chain. */
export function collectRequired(
  netexLibrary: NetexLibrary,
  name: string,
  opts?: { excludeOmni?: boolean },
): Set<string> {
  const req = new Set<string>(chainSchemas(netexLibrary, name).flatMap((s) => s.required ?? []));
  if (opts?.excludeOmni) {
    for (const omni of OMNIPRESENT_DEFS) {
      const def = netexLibrary[omni];
      if (def?.required) def.required.forEach((r: string) => req.delete(r));
      for (const ao of def?.allOf ?? []) {
        if (ao.required) ao.required.forEach((r: string) => req.delete(r));
      }
    }
  }
  return req;
}

/**
 * Walk the allOf/$ref chain to build a bottom-up inheritance list.
 *
 * Each entry contains the type name and properties defined directly on that type
 * (not inherited). The chain is ordered root-first (base class at index 0,
 * the requested type at the end).
 *
 * Used by the Graph tab to render the SVG inheritance diagram.
 */
export function buildInheritanceChain(netexLibrary: NetexLibrary, name: string): InheritanceNode[] {
  const chain: InheritanceNode[] = [];
  const visited = new Set<string>();

  function walk(n: string): void {
    if (visited.has(n)) return;
    visited.add(n);
    const def = netexLibrary[n];
    if (!def) return;
    if (def.$ref) {
      walk(deref(def.$ref));
      return;
    }
    let parent: string | null = null;
    const ownProps: InheritanceNode["ownProps"] = [];
    if (def.allOf) {
      for (const entry of def.allOf as Def[]) {
        if (entry.$ref) parent = deref(entry.$ref);
        else if (entry.properties) {
          for (const [k, v] of Object.entries(entry.properties))
            ownProps.push({ name: k, schema: v as Record<string, unknown> });
        }
      }
    }
    if (def.properties) {
      for (const [k, v] of Object.entries(def.properties) as [string, Def][]) {
        if (!ownProps.some((p) => p.name === k)) ownProps.push({ name: k, schema: v });
      }
    }
    if (parent) walk(parent);
    chain.push({ name: n, ownProps });
  }
  walk(name);
  return chain;
}

