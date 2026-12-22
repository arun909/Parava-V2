import { describe, expect, test } from "bun:test";
import { cell25 } from "./cell.ts";
import {
  binShares,
  type CellCounts,
  type CellMonth,
  cellBox,
  cellCentre,
  cellShares,
  hiddenAt,
  inDates,
  MOVE_MIN_SHIFT_KM,
  monthsOfWeeks,
  movementFromCells,
  movementReason,
  movementSummary,
  pct,
  rangeReason,
  type SightingsInput,
  sensitiveEffect,
  sensitiveNote,
  shareStep,
  sightingsReason,
  stateShares,
  stepLabel,
  WW_MIN,
  WW_SEASON_MONTHS,
  WW_SEASONS,
  weekShares,
  weeksInDates,
  weightedCentre,
  whenReason,
  whereReason,
} from "./wherewhen.ts";

describe("grid", () => {
  test("a cell's box holds the points binned into it", () => {
    for (const [lat, lon] of [
      [10.13, 76.7],
      [28.61, 77.21],
      [8.0, 77.0],
      [34.999, 74.999],
    ] as const) {
      const [w, s, e, n] = cellBox(cell25(lat, lon));
      expect(lon).toBeGreaterThanOrEqual(w);
      expect(lon).toBeLessThan(e);
      expect(lat).toBeGreaterThanOrEqual(s);
      expect(lat).toBeLessThan(n);
      expect(e - w).toBeCloseTo(0.25);
      expect(n - s).toBeCloseTo(0.25);
    }
  });
  test("cell centre", () => {
    expect(cellCentre(cell25(10.1, 76.6))).toEqual([76.625, 10.125]);
  });
  test("rejects other keys", () => {
    expect(() => cellBox("IN-KL")).toThrow();
  });
});

const A = cell25(10.1, 76.6);
const B = cell25(28.6, 77.2);
const C = cell25(20.1, 80.1);

describe("cell shares", () => {
  const effort = {
    cells: [
      [A, 100, 30, 10, 40, 20],
      [B, 19, 5, 4, 5, 5], // too few checklists
      [C, 50, 25, 25, 0, 0],
    ] as CellCounts[],
  };
  test("share of checklists, thin cells hidden, zero where not reported", () => {
    const s = cellShares(
      {
        cells: [
          [A, 25, 20, 5, 0, 0],
          [B, 3, 1, 1, 1, 0],
        ],
      },
      effort,
    );
    expect(s.shown).toEqual([
      { cell: A, lists: 100, det: 25, share: 0.25 },
      { cell: C, lists: 50, det: 0, share: 0 },
    ]);
    expect(s.thin).toEqual([B]);
    expect(s.thinDet).toBe(3);
    expect(s).toMatchObject({ lists: 150, det: 25 });
  });
  test("by season, using that season's checklists", () => {
    const s = cellShares({ cells: [[A, 25, 20, 5, 0, 0]] }, effort, "winter");
    expect(s.shown.map((c) => [c.cell, c.share])).toEqual([
      [A, 20 / 30],
      [C, 0],
    ]);
    // C has no monsoon checklists at all: not shown, not thin
    const a = cellShares({ cells: [[A, 25, 20, 5, 0, 0]] }, effort, "monsoon");
    expect(a.shown.map((c) => c.cell)).toEqual([A]);
    expect(a.thin).toEqual([B]);
  });
  test("the seasons cover every month once", () => {
    const months = WW_SEASONS.flatMap((s) => WW_SEASON_MONTHS[s]).sort((a, b) => a - b);
    expect(months).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });
  test("the bird's own checklists win over the shared ones", () => {
    const s = cellShares(
      { cells: [[A, 5, 0, 0, 0, 0]], effort: { ...emptyEffort, cells: [[A, 20, 0, 0, 0, 0]] } },
      effort,
    );
    expect(s.shown).toEqual([{ cell: A, lists: 20, det: 5, share: 0.25 }]);
  });
  test("a share never exceeds 1", () => {
    expect(cellShares({ cells: [[A, 500, 0, 0, 0, 0]] }, effort).shown[0]?.share).toBe(1);
  });
});

const emptyEffort = { total: 0, cells: [], weeks: new Array(48).fill(0), states: {} };

describe("week and month shares", () => {
  test("thin and hidden bins have no share", () => {
    expect(binShares([5, 5, 5], [100, 10, 100], 50, [3])).toEqual([
      { lists: 100, det: 5, share: 0.05, status: "ok" },
      { lists: 10, det: 5, share: null, status: "thin" },
      { lists: 100, det: 5, share: null, status: "hidden" },
    ]);
  });
  test("48 weeks of India", () => {
    const lists = new Array(48).fill(1000);
    const det = new Array(48).fill(0).map((_, i) => (i < 12 || i >= 40 ? 300 : 0));
    const w = weekShares({ weeks: det }, { weeks: lists });
    expect(w).toHaveLength(48);
    expect(w[0]?.share).toBe(0.3);
    expect(w[20]?.share).toBe(0);
  });
  test("a state hidden all year has no chart; hidden weeks hide their months", () => {
    const states = { "IN-KL": new Array(12).fill(100) };
    const file = {
      states: { "IN-KL": new Array(12).fill(10) },
      hidden: { note: "", states: ["IN-GA"], weeks: [5, 6] },
    };
    expect(stateShares(file, { states }, "IN-GA")).toBeNull();
    const kl = stateShares(file, { states }, "IN-KL") ?? [];
    expect(kl[1]?.status).toBe("hidden");
    expect(kl[0]).toEqual({ lists: 100, det: 10, share: 0.1, status: "ok" });
    // A state with no checklists: every month too thin, but hidden February stays hidden
    expect(stateShares(file, { states }, "IN-LA")?.map((b) => b.status)).toEqual([
      "thin",
      "hidden",
      ...new Array(10).fill("thin"),
    ]);
  });
  test("months of weeks", () => {
    expect(monthsOfWeeks([4, 5, 8, 9])).toEqual([1, 2, 3]);
  });
});

describe("share words", () => {
  test("steps", () => {
    expect(shareStep(0)).toBe(-1);
    expect(shareStep(0.01)).toBe(0);
    expect(shareStep(0.02)).toBe(0);
    expect(shareStep(0.03)).toBe(1);
    expect(shareStep(0.1)).toBe(1);
    expect(shareStep(0.7)).toBe(4);
    expect(stepLabel(0)).toBe("up to 2%");
    expect(stepLabel(1)).toBe("2–10%");
    expect(stepLabel(2)).toBe("10–25%");
    expect(stepLabel(4)).toBe("over 50%");
    expect(pct(0.004)).toBe("<1%");
    expect(pct(0)).toBe("0%");
    expect(pct(0.256)).toBe("26%");
  });
});

describe("sensitive species", () => {
  test("dates, including over the year end", () => {
    expect(inDates("03-15", { from: "02-01", to: "07-31" })).toBe(true);
    expect(inDates("08-01", { from: "02-01", to: "07-31" })).toBe(false);
    expect(inDates("12-20", { from: "11-01", to: "03-31" })).toBe(true);
    expect(inDates("05-01", {})).toBe(true);
  });
  test("hidden where and when a rule says", () => {
    const rules = [{ states: ["IN-GJ"], from: "11-01", to: "12-31" }];
    expect(hiddenAt(rules, "IN-GJ", "11-15")).toBe(true);
    expect(hiddenAt(rules, "IN-GJ", "10-31")).toBe(false);
    expect(hiddenAt(rules, "IN-KL", "11-15")).toBe(false);
  });
  test("weeks touched by dates", () => {
    expect(weeksInDates({ from: "02-01", to: "07-31" })).toEqual(
      Array.from({ length: 24 }, (_, i) => i + 5),
    );
    // 15 Jan falls in week 3 (15-21 Jan); 1 Feb in week 5
    expect(weeksInDates({ from: "01-15", to: "02-01" })).toEqual([3, 4, 5]);
  });
  test("effects", () => {
    expect(sensitiveEffect([{ states: "all" }]).whole).toBe(true);
    expect(sensitiveEffect([{ states: ["IN-KL", "IN-GA"] }])).toEqual({
      whole: false,
      states: ["IN-GA", "IN-KL"],
      weeks: [],
      partial: [],
    });
    const skimmer = sensitiveEffect([{ states: "all", from: "02-01", to: "06-30" }]);
    expect(skimmer.whole).toBe(false);
    expect(skimmer.weeks[0]).toBe(5);
    expect(skimmer.weeks.at(-1)).toBe(24);
    expect(
      sensitiveEffect([{ states: ["IN-GJ"], from: "01-01", to: "03-31" }]).partial,
    ).toHaveLength(1);
  });
  test("plain-words note", () => {
    const names: Record<string, string> = { "IN-GA": "Goa", "IN-KL": "Kerala" };
    expect(sensitiveNote([{ states: ["IN-GA", "IN-KL"] }], (c) => names[c] ?? c)).toBe(
      "To protect this bird, eBird hides its sightings in Goa and Kerala. Those places and dates are left out here, so the map and chart show only the rest.",
    );
    expect(sensitiveNote([{ states: "all", from: "02-01", to: "07-31" }])).toContain(
      "everywhere in India from 1 Feb to 31 Jul",
    );
    expect(sensitiveNote([{ states: "all" }])).toBeNull();
    expect(sensitiveNote([])).toBeNull();
  });
});

describe("movement from sightings", () => {
  test("weighted centre", () => {
    expect(
      weightedCentre([
        [10, 0, 1],
        [20, 0, 1],
      ])?.[0],
    ).toBeCloseTo(15);
    expect(
      weightedCentre([
        [10, 0, 3],
        [20, 0, 1],
      ])?.[0],
    ).toBeCloseTo(12.5, 1);
    expect(weightedCentre([[10, 0, 0]])).toBeNull();
  });

  // Two well-birded places 1,900 km apart, birded every month
  const north = cell25(30.1, 78.1);
  const south = cell25(12.1, 77.1);
  const year = (det: (cell: string, month: number) => number): CellMonth[] =>
    [north, south].flatMap((cell) =>
      Array.from({ length: 12 }, (_, i) => ({
        cell,
        month: i + 1,
        lists: 100,
        det: det(cell, i + 1),
      })),
    );

  test("a bird that breeds in the north and winters in the south moves", () => {
    const m = movementFromCells(
      year((cell, month) => {
        const summer = month >= 4 && month <= 9;
        return cell === north ? (summer ? 40 : 0) : summer ? 0 : 40;
      }),
    );
    expect(m.ok).toBe(true);
    expect(m.shiftKm).toBeGreaterThan(1500);
    expect(m.months.filter(Boolean)).toHaveLength(12);
    expect(m.months[5]?.[1]).toBeCloseTo(30.125, 1);
    expect(m.months[0]?.[1]).toBeCloseTo(12.125, 1);
  });

  test("a bird seen at the same rate in both places all year stays put", () => {
    const m = movementFromCells(
      year(() => 30),
      "resident-and-altitudinal-migrant",
    );
    expect(m.ok).toBe(false);
    expect(m.shiftKm).toBeLessThan(MOVE_MIN_SHIFT_KM);
    expect(m.reason).toContain("Seen in much the same parts of India all year");
    expect(m.reason).toContain("up and down the hills");
  });

  test("more birders in one place in one season doesn't make a movement", () => {
    // Same share of checklists all year; summer brings ten times the checklists to the north
    const rows = year((cell, month) => (cell === north && month >= 4 && month <= 7 ? 300 : 30)).map(
      (r) => (r.cell === north && r.month >= 4 && r.month <= 7 ? { ...r, lists: 1000 } : r),
    );
    expect(movementFromCells(rows).ok).toBe(false);
  });

  test("places birded in one season only are left out", () => {
    const highUp = cell25(32.6, 77.1);
    const rows = [
      ...year(() => 30),
      ...[5, 6, 7].map((month) => ({ cell: highUp, month, lists: 200, det: 150 })),
    ];
    expect(movementFromCells(rows).ok).toBe(false);
  });

  test("a bird absent from India in some months still shows its movement", () => {
    const m = movementFromCells(
      year((cell, month) => {
        if ([3, 8, 9, 10].includes(month)) return 0;
        const summer = month >= 4 && month <= 7;
        return cell === north ? (summer ? 40 : 0) : summer ? 0 : 40;
      }),
    );
    expect(m.ok).toBe(true);
    expect(m.months.filter(Boolean)).toHaveLength(8);
  });

  test("a winter visitor: in India in one season only", () => {
    const m = movementFromCells(year((_, month) => (month >= 11 || month <= 2 ? 40 : 0)));
    expect(m.ok).toBe(false);
    expect(m.reason).toBe(
      "It's reported in India mainly in November–February and too rarely in April–July to compare where it is, so no movement within India is drawn.",
    );
  });

  test("too few sightings to tell", () => {
    const m = movementFromCells(year(() => 2));
    expect(m.ok).toBe(false);
    expect(m.reason).toContain("Too few sightings");
  });
});

describe("reasons", () => {
  const base: SightingsInput = {
    loaded: true,
    years: [2016, 2025],
    total: 500,
    status: "resident",
    sensitive: undefined,
  };
  test("a well-recorded bird has a map and a chart", () => {
    expect(sightingsReason(base)).toBeNull();
    expect(whereReason(base)).toBeNull();
    expect(whenReason(base)).toBeNull();
  });
  test("each absence in words", () => {
    expect(sightingsReason({ ...base, loaded: false })).toContain("haven't been added");
    expect(sightingsReason({ ...base, total: 0 })).toBe(
      "No eBird checklist from India reported it in 2016–2025.",
    );
    expect(sightingsReason({ ...base, total: undefined, status: "resident-extirpated" })).toContain(
      "no longer occurs in India",
    );
    expect(sightingsReason({ ...base, total: 3 })).toBe(
      `Too few records in India to say: only 3 checklists reported it in 2016–2025 (at least ${WW_MIN.speciesLists} are needed).`,
    );
    expect(sightingsReason({ ...base, total: 1 })).toContain("only 1 checklist reported");
  });
  test("a bird eBird hides everywhere says so, even before the data is in", () => {
    const r = sightingsReason({ ...base, loaded: false, sensitive: [{ states: "all" }] });
    expect(r).toContain("eBird hides where it is seen");
  });
  test("partly hidden and no records left: never says nobody reported it", () => {
    expect(sightingsReason({ ...base, total: 0, sensitive: [{ states: ["IN-KL"] }] })).toBe(
      "No eBird checklist from India reported it in 2016–2025 outside the places and dates where eBird hides it to protect it.",
    );
  });
  test("partly hidden and few records", () => {
    expect(sightingsReason({ ...base, total: 4, sensitive: [{ states: ["IN-GJ"] }] })).toContain(
      "eBird also hides some of its sightings",
    );
  });
  test("map: reported only in thin places", () => {
    const shares = { shown: [], thin: [A], thinDet: 4, lists: 0, det: 0 };
    expect(whereReason(base, shares)).toContain("too few checklists");
    expect(whereReason(base, { ...shares, thinDet: 0 })).toContain(
      "wasn't reported in this season",
    );
    expect(whereReason(base, { ...shares, det: 1 })).toBeNull();
  });
  test("chart: nothing to show", () => {
    expect(whenReason(base, binShares([1], [10], 50))).toContain("Too few checklists");
    expect(whenReason(base, binShares([1], [100], 50, [1]))).toContain("hides");
    expect(whenReason(base, binShares([1], [100], 50))).toBeNull();
  });
  test("movement", () => {
    expect(movementReason({ ...base, total: 2 })).toContain("Too few records");
    expect(
      movementReason(base, {
        ok: false,
        reason: "Seen in much the same parts",
        shiftKm: 20,
        months: [],
      }),
    ).toBe("Seen in much the same parts");
    expect(movementReason(base, { ok: true, reason: null, shiftKm: 900, months: [] })).toBeNull();
  });
  test("modelled range", () => {
    expect(rangeReason(null, "houcro1")).toContain("haven't been added");
    expect(rangeReason({}, "houcro1")).toContain("hasn't been checked");
    expect(rangeReason({ x: { model: false, seasons: [], resident: false } }, "x")).toContain(
      "hasn't modelled this bird",
    );
    expect(rangeReason({ x: { model: true, seasons: [], resident: true } }, "x")).toContain(
      "no range in or near India",
    );
    expect(
      rangeReason({ x: { model: true, seasons: ["resident"], resident: true } }, "x"),
    ).toBeNull();
  });
});

describe("movement in one plain line", () => {
  const year = (dets: (month: number) => number) =>
    Array.from({ length: 12 }, (_, i) => ({
      cell: cell25(20, 78),
      month: i + 1,
      lists: 100,
      det: dets(i + 1),
    }));
  test("follows movementFromCells' own words", () => {
    expect(movementSummary(movementFromCells(year(() => 40)))).toBe(
      "Seen in much the same parts of India all year.",
    );
    expect(
      movementSummary(
        movementFromCells(
          year(() => 40),
          "altitudinal-migrant",
        ),
      ),
    ).toContain("up and down the hills");
    expect(movementSummary(movementFromCells(year((m) => (m >= 11 || m <= 2 ? 40 : 0))))).toBe(
      "Seen in India mainly in winter.",
    );
  });
  test("a mover says how far, rounded; unknown says nothing", () => {
    expect(movementSummary({ ok: true, reason: null, shiftKm: 1234, months: [] })).toContain(
      "about 1,250 km",
    );
    expect(movementSummary(movementFromCells(year(() => 0)))).toBeNull();
    expect(movementSummary(null)).toBeNull();
  });
});
