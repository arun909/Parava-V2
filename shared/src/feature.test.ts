import { describe, expect, test } from "bun:test";
import { FEATURE_STATUSES, hasResult, RESULT_STATUSES } from "./feature.ts";

describe("feature statuses", () => {
  test("only ok and limited come with a result", () => {
    expect(FEATURE_STATUSES.filter(hasResult)).toEqual(["ok", "limited"]);
    expect(RESULT_STATUSES.every((s) => FEATURE_STATUSES.includes(s))).toBe(true);
  });
});
