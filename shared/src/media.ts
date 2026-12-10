/**
 * Species photos as exported for the site. The files live on R2 under `media/`; `src` is a
 * path relative to the data base URL (PUBLIC_DATA_URL, or `/data` in local dev).
 */

export type PhotoSource = "commons" | "inat";

export interface PhotoFile {
  /** e.g. `media/photo/commons-49736189/sm.jpg` */
  src: string;
  width: number;
  height: number;
}

export interface SpeciesPhoto {
  /** About 500 px wide, for lists and phones. */
  sm: PhotoFile;
  /** About 1,000–1,280 px wide, for large screens. */
  lg: PhotoFile;
  /** The photographer, as the source credits them. */
  credit: string;
  /** e.g. `CC BY-SA 4.0`, `CC BY-NC`, `CC0 1.0`, `Public domain` */
  licence: string;
  licenceUrl: string | null;
  source: PhotoSource;
  /** The photo's page at the source, which the credit links to. */
  sourceUrl: string;
}

export const PHOTO_SOURCE_NAME: Record<PhotoSource, string> = {
  commons: "Wikimedia Commons",
  inat: "iNaturalist",
};

/** R2 key of one size of a photo. Stable, so the files can be cached forever. */
export const photoKey = (mediaId: string, size: "sm" | "lg"): string =>
  `media/photo/${mediaId}/${size}.jpg`;
