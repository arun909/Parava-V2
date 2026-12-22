/**
 * The eBird refresh's steps, in build order (docs/Parava — eBird data plan.md, "Feature
 * modules"). The runner (runner.ts) builds them in this order, each after its dependencies.
 *
 * To add a feature: make pipeline/src/features/<name>/ (rules, build, check, publish, tests, as
 * in wherewhen/), export a Feature from it and append it here. A species-level feature writes a
 * feature_status row for every species in species_profile, and its table holds only 'ok' and
 * 'limited' results.
 */
import { cubeFeature, profileFeature } from "./cube.ts";
import { arrivalShiftFeature } from "./arrival_shift/register.ts";
import { coverageFeature } from "./coverage/register.ts";
import { districtMonthFeature } from "./district_month/register.ts";
import type { Feature } from "./feature.ts";
import { gatheringFeature } from "./gathering/register.ts";
import { phenologyFeature } from "./phenology/register.ts";
import { rangeSeasonFeature } from "./range_season/register.ts";
import { stateSpeciesFeature } from "./state_species/register.ts";
import { wherewhenFeature } from "./wherewhen/register.ts";
import { yearVsNormalFeature } from "./year_vs_normal/register.ts";

export type { Feature } from "./feature.ts";

/** Dependency order: the cube and profile first; arrival_shift after phenology, which it reads. */
export const FEATURES: readonly Feature[] = [
  cubeFeature,
  profileFeature,
  wherewhenFeature,
  coverageFeature,
  stateSpeciesFeature,
  yearVsNormalFeature,
  gatheringFeature,
  phenologyFeature,
  districtMonthFeature,
  rangeSeasonFeature,
  arrivalShiftFeature,
];

/**
 * Check a registry: unique names, dependencies known and listed earlier. Returns it in order.
 * Throws on a mistake, so a bad registry fails before anything is built.
 */
export function ordered(features: readonly Feature[]): Feature[] {
  const seen = new Set<string>();
  for (const f of features) {
    if (seen.has(f.name)) throw new Error(`feature registry: ${f.name} is listed twice`);
    for (const d of f.dependsOn)
      if (!seen.has(d))
        throw new Error(
          `feature registry: ${f.name} depends on ${d}, which ${features.some((g) => g.name === d) ? "comes after it" : "is not registered"}`,
        );
    seen.add(f.name);
  }
  return [...features];
}

/** A feature and everything it depends on, in registry order. */
export function withDependencies(features: readonly Feature[], name: string): Feature[] {
  const byName = new Map(features.map((f) => [f.name, f]));
  if (!byName.has(name))
    throw new Error(
      `${name} is not a registered feature (registered: ${features.map((f) => f.name).join(", ")})`,
    );
  const need = new Set<string>();
  const visit = (n: string) => {
    if (need.has(n)) return;
    need.add(n);
    for (const d of byName.get(n)?.dependsOn ?? []) visit(d);
  };
  visit(name);
  return features.filter((f) => need.has(f.name));
}
