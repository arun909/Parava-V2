import { describe, expect, test } from "bun:test";
import {
  type FilterFacts,
  filterFromQuery,
  filterToQuery,
  matches,
  NO_FILTER,
  statusTags,
} from "./species-filter";

describe("statusTags", () => {
  test("single statuses", () => {
    expect(statusTags("resident")).toEqual(["resident"]);
    expect(statusTags("winter-migrant")).toEqual(["winter"]);
    expect(statusTags("summer-migrant")).toEqual(["summer"]);
    expect(statusTags("passage-migrant")).toEqual(["passage"]);
    expect(statusTags("within-india-migrant")).toEqual(["within"]);
  });

  test("local and altitudinal movers count as resident", () => {
    expect(statusTags("altitudinal-migrant")).toEqual(["resident"]);
    expect(statusTags("local-migrant-and-winter-migrant")).toEqual(["resident", "winter"]);
    expect(statusTags("resident-and-altitudinal-migrant")).toEqual(["resident"]);
  });

  test("combined statuses give every tag", () => {
    expect(statusTags("resident-and-winter-migrant")).toEqual(["resident", "winter"]);
    expect(statusTags("winter-migrant-and-localized-summer-migrant")).toEqual(["winter", "summer"]);
    expect(statusTags("localized-summer-and-winter-migrant")).toEqual(["winter", "summer"]);
    expect(statusTags("within-india-migrant-and-winter-migrant")).toEqual(["winter", "within"]);
  });

  test("extirpated, uncertain and missing give nothing", () => {
    expect(statusTags("resident-extirpated")).toEqual([]);
    expect(statusTags("winter-migrant-extirpated")).toEqual([]);
    expect(statusTags("uncertain")).toEqual([]);
    expect(statusTags(null)).toEqual([]);
  });
});

describe("matches", () => {
  const bird: FilterFacts = { k: ["resident", "winter"], e: true, th: false, hp: true };

  test("no filter matches everything", () => {
    expect(matches(bird, NO_FILTER)).toBe(true);
  });

  test("filters combine with AND", () => {
    expect(matches(bird, { ...NO_FILTER, status: "winter", endemic: true, priority: true })).toBe(
      true,
    );
    expect(matches(bird, { ...NO_FILTER, status: "summer" })).toBe(false);
    expect(matches(bird, { ...NO_FILTER, endemic: true, threatened: true })).toBe(false);
  });
});

describe("query", () => {
  test("round trip", () => {
    const f = { status: "winter" as const, endemic: true, threatened: false, priority: true };
    expect(filterFromQuery(new URLSearchParams(filterToQuery(f)))).toEqual(f);
    expect(filterToQuery(NO_FILTER)).toBe("");
  });

  test("unknown status is ignored", () => {
    expect(filterFromQuery(new URLSearchParams("status=martian")).status).toBeNull();
  });
});
