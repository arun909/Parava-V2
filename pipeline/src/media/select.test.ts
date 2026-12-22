import { describe, expect, test } from "bun:test";
import {
  type CommonsPage,
  choose,
  commonsLicence,
  fromCommons,
  fromInat,
  type InatPhoto,
  inatLicence,
  licenceUrl,
  plainText,
  smallSize,
  sourceUrl,
} from "./select.ts";

const commonsPage = (
  over: Partial<NonNullable<CommonsPage["imageinfo"]>[0]> = {},
): CommonsPage => ({
  pageid: 49736189,
  title: "File:Peacock Plumage.jpg",
  imageinfo: [
    {
      width: 5184,
      height: 3174,
      mime: "image/jpeg",
      url: "https://upload.wikimedia.org/wikipedia/commons/c/c5/Peacock_Plumage.jpg?utm_source=x",
      thumburl: "https://thumb.wikimedia.org/.../500px-Peacock_Plumage.jpg?utm_source=x",
      thumbwidth: 500,
      responsiveUrls: { "2": "https://thumb.wikimedia.org/.../1280px-Peacock_Plumage.jpg?utm=1" },
      extmetadata: {
        Artist: { value: '<a href="//commons.wikimedia.org/wiki/User:J">Jatin&nbsp;Sindhu</a>' },
        LicenseShortName: { value: "CC BY-SA 4.0" },
      },
      ...over,
    },
  ],
});

const inatPhoto = (over: Partial<InatPhoto> = {}): InatPhoto => ({
  id: 5719826,
  license_code: "cc-by-nc",
  attribution: "(c) Daniel George, some rights reserved (CC BY-NC), uploaded by Daniel George",
  attribution_name: "Daniel George",
  url: "https://inaturalist-open-data.s3.amazonaws.com/photos/5719826/square.jpg",
  original_dimensions: { width: 2048, height: 1365 },
  ...over,
});

describe("licences", () => {
  test("Commons: keeps CC BY, CC BY-SA, CC0 and public domain", () => {
    expect(commonsLicence("CC BY-SA 4.0")).toBe("CC BY-SA 4.0");
    expect(commonsLicence("CC BY 2.0")).toBe("CC BY 2.0");
    expect(commonsLicence("CC0")).toBe("CC0 1.0");
    expect(commonsLicence("Public domain")).toBe("Public domain");
    expect(commonsLicence("GFDL")).toBeNull();
    expect(commonsLicence(undefined)).toBeNull();
  });

  test("iNaturalist: drops ND and all rights reserved", () => {
    expect(inatLicence("cc-by-nc-sa")).toBe("CC BY-NC-SA");
    expect(inatLicence("pd")).toBe("Public domain");
    expect(inatLicence("cc-by-nd")).toBeNull();
    expect(inatLicence("cc-by-nc-nd")).toBeNull();
    expect(inatLicence(null)).toBeNull();
  });

  test("deed URLs", () => {
    expect(licenceUrl("CC BY-SA 4.0")).toBe("https://creativecommons.org/licenses/by-sa/4.0/");
    expect(licenceUrl("CC BY-NC")).toBe("https://creativecommons.org/licenses/by-nc/4.0/");
    expect(licenceUrl("CC0 1.0")).toBe("https://creativecommons.org/publicdomain/zero/1.0/");
  });
});

test("plainText strips tags and entities", () => {
  expect(plainText('<a href="x">A&amp;B</a>&#32;<i>C</i>')).toBe("A&B C");
});

describe("fromCommons", () => {
  test("a large CC BY-SA photo", () => {
    const v = fromCommons(commonsPage());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.photo).toMatchObject({
      mediaId: "commons-49736189",
      credit: "Jatin Sindhu",
      licence: "CC BY-SA 4.0",
      width: 1280,
      height: 784,
    });
    expect(v.photo.lgUrl).not.toContain("?");
    expect(v.photo.smUrl).toContain("500px");
  });

  test("a file 961–1280 px wide gets the 960 px thumbnail, never the original", () => {
    const v = fromCommons(commonsPage({ width: 1000, height: 800 }));
    expect(v.ok && v.photo.lgUrl).toBe("https://thumb.wikimedia.org/.../960px-Peacock_Plumage.jpg");
    expect(v.ok && [v.photo.width, v.photo.height]).toEqual([960, 768]);
  });

  test("a file 960 px wide or less is passed over (iNaturalist is tried next)", () => {
    expect(fromCommons(commonsPage({ width: 900, height: 700 }))).toMatchObject({ ok: false });
  });

  test("rejects small files, PNGs, unknown licences and missing authors", () => {
    expect(fromCommons(commonsPage({ width: 400, height: 300 }))).toMatchObject({ ok: false });
    expect(fromCommons(commonsPage({ mime: "image/png" }))).toMatchObject({ ok: false });
    expect(
      fromCommons(commonsPage({ extmetadata: { LicenseShortName: { value: "GFDL" } } })),
    ).toMatchObject({ ok: false, reason: "licence GFDL" });
    expect(
      fromCommons(commonsPage({ extmetadata: { LicenseShortName: { value: "CC BY 4.0" } } })),
    ).toMatchObject({ ok: false, reason: "no author to credit" });
    expect(fromCommons({ title: "File:X.jpg", missing: true })).toMatchObject({ ok: false });
  });

  test("public domain without an author is fine", () => {
    const v = fromCommons(
      commonsPage({ extmetadata: { LicenseShortName: { value: "Public domain" } } }),
    );
    expect(v.ok && v.photo.credit).toBe("Unknown author");
  });
});

describe("fromInat", () => {
  test("medium and large URLs, long edge 1024", () => {
    const v = fromInat(inatPhoto());
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.photo.smUrl).toEndWith("/5719826/medium.jpg");
    expect(v.photo.lgUrl).toEndWith("/5719826/large.jpg");
    expect([v.photo.width, v.photo.height]).toEqual([1024, 683]);
    expect(v.photo.credit).toBe("Daniel George");
  });

  test("falls back to the name in the attribution", () => {
    const v = fromInat(inatPhoto({ attribution_name: null }));
    expect(v.ok && v.photo.credit).toBe("Daniel George");
  });

  test("rejects ND, all rights reserved and PNGs", () => {
    expect(fromInat(inatPhoto({ license_code: "cc-by-nd" }))).toMatchObject({ ok: false });
    expect(fromInat(inatPhoto({ license_code: null }))).toMatchObject({ ok: false });
    expect(fromInat(inatPhoto({ url: "https://x/photos/1/square.png" }))).toMatchObject({
      ok: false,
    });
  });
});

test("choose takes the first acceptable candidate and explains the rest", () => {
  const c = choose([
    { label: "commons X", verdict: { ok: false, reason: "licence GFDL" } },
    { label: "inat 1", verdict: fromInat(inatPhoto()) },
    { label: "inat 2", verdict: fromInat(inatPhoto({ id: 2 })) },
  ]);
  expect(c.photo?.mediaId).toBe("inat-5719826");
  expect(c.rejected).toEqual(["commons X: licence GFDL"]);
});

test("small sizes follow each source's rule", () => {
  expect(smallSize("commons", 1280, 784)).toEqual({ width: 500, height: 306 });
  expect(smallSize("inat", 683, 1024)).toEqual({ width: 333, height: 500 });
});

test("source pages", () => {
  expect(sourceUrl("commons", "File:Pitta brachyura.jpg")).toBe(
    "https://commons.wikimedia.org/wiki/File:Pitta_brachyura.jpg",
  );
  expect(sourceUrl("inat", "5719826")).toBe("https://www.inaturalist.org/photos/5719826");
});
