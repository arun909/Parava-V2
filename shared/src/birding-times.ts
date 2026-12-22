/**
 * When birding is best in a place: the average number of kinds of birds found on a trip, by
 * month and by starting hour (pipeline/src/db/export-birding-times.ts; the Districts page).
 */
export const BIRDING_TIMES_RULES = {
  /** Trips this long count, in minutes: short and very long ones would skew the average. */
  minutes: [30, 120],
  /** Trips a month or an hour needs before its average is given. */
  minTrips: 50,
} as const;

export interface BirdingTimes {
  /** Average kinds of birds per trip, January first; null with too few trips. */
  m: (number | null)[];
  /** The same by the hour the trip started, 0 to 23, local time. */
  h: (number | null)[];
}

export interface BirdingTimesFile {
  years: [number, number];
  /** By district (IN-KL-WA), state (IN-KL) or India (IN). */
  places: Record<string, BirdingTimes>;
}
