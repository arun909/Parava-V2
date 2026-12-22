/**
 * Local names: the ten Indian languages Parava shows species names in (Product Requirements,
 * "Languages"), in display order, and a check that a name is written in its language's script.
 */

export interface LocalLang {
  /** BCP 47 / Wikidata language code */
  code: string;
  /** English name of the language */
  en: string;
  /** The language's own name for itself */
  native: string;
  /** ISO 15924 script code */
  script: string;
}

export const LOCAL_LANGS: readonly LocalLang[] = [
  { code: "hi", en: "Hindi", native: "हिन्दी", script: "Deva" },
  { code: "bn", en: "Bengali", native: "বাংলা", script: "Beng" },
  { code: "mr", en: "Marathi", native: "मराठी", script: "Deva" },
  { code: "te", en: "Telugu", native: "తెలుగు", script: "Telu" },
  { code: "ta", en: "Tamil", native: "தமிழ்", script: "Taml" },
  { code: "gu", en: "Gujarati", native: "ગુજરાતી", script: "Gujr" },
  { code: "kn", en: "Kannada", native: "ಕನ್ನಡ", script: "Knda" },
  { code: "ml", en: "Malayalam", native: "മലയാളം", script: "Mlym" },
  { code: "or", en: "Odia", native: "ଓଡ଼ିଆ", script: "Orya" },
  { code: "as", en: "Assamese", native: "অসমীয়া", script: "Beng" },
];

/** Unicode block of each script. */
const SCRIPT_RANGE: Record<string, [number, number]> = {
  Deva: [0x0900, 0x097f],
  Beng: [0x0980, 0x09ff],
  Gujr: [0x0a80, 0x0aff],
  Orya: [0x0b00, 0x0b7f],
  Taml: [0x0b80, 0x0bff],
  Telu: [0x0c00, 0x0c7f],
  Knda: [0x0c80, 0x0cff],
  Mlym: [0x0d00, 0x0d7f],
};

/**
 * True if every letter of `name` is in the script of `lang`. Spaces, hyphens, joiners and
 * punctuation are ignored. Rejects English labels and Latin transliterations, which Wikidata
 * often carries under an Indian language.
 */
export function inLangScript(name: string, lang: string): boolean {
  const script = LOCAL_LANGS.find((l) => l.code === lang)?.script;
  const range = script ? SCRIPT_RANGE[script] : undefined;
  if (!range) return false;
  let letters = 0;
  for (const ch of name) {
    if (/[\s\p{P}\p{S}‌‍]/u.test(ch)) continue;
    const cp = ch.codePointAt(0) ?? 0;
    if (cp < range[0] || cp > range[1]) return false;
    letters++;
  }
  return letters > 0;
}

/** A species' name in one language, as exported for the site. */
export interface LocalName {
  lang: string;
  name: string;
  /** The item's main label in that language (otherwise an alias). */
  preferred: boolean;
  /** Checked by an editor. Wikidata names start unreviewed. */
  reviewed: boolean;
}
