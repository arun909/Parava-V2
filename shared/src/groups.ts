/**
 * Bird groups: the ~20 field-guide blocks the species pages browse by.
 *
 * Grouped by look and habit, the way visitors think ("an owl", "some warbler"), not by
 * strict taxonomic order. Each group lists the families in it by scientific name, which
 * stays stable when eBird renames a family's English name. Every family on the India
 * checklist belongs to exactly one group; a family missing here lands in "Other birds".
 */

export interface BirdGroup {
  /** URL segment, e.g. `owls` → /species/group/owls/ */
  id: string;
  label: string;
  /** One line under the label. */
  blurb: string;
  /** eBird slug of the species whose photo covers the group card. */
  cover: string;
  /** Families in this group, by scientific name, in checklist order. */
  families: string[];
}

export const BIRD_GROUPS: BirdGroup[] = [
  {
    id: "waterfowl",
    label: "Ducks, geese & grebes",
    blurb: "Ducks, geese, grebes, flamingos and loons.",
    cover: "bahgoo",
    families: ["Anatidae", "Podicipedidae", "Phoenicopteridae", "Gaviidae"],
  },
  {
    id: "gamebirds",
    label: "Pheasants, partridges & quail",
    blurb: "Peafowl, pheasants, partridges, quail, buttonquail and the megapode.",
    cover: "compea",
    // Buttonquail are shorebird relatives, but look and live like quail.
    families: ["Megapodiidae", "Phasianidae", "Turnicidae"],
  },
  {
    id: "pigeons",
    label: "Pigeons, doves & sandgrouse",
    blurb: "Pigeons, doves, green-pigeons and sandgrouse.",
    cover: "yefpig1",
    families: ["Columbidae", "Pteroclidae"],
  },
  {
    id: "cuckoos",
    label: "Cuckoos, nightjars & swifts",
    blurb: "Cuckoos, koels, coucals, nightjars, swifts and treeswifts.",
    cover: "asikoe2",
    families: ["Cuculidae", "Caprimulgidae", "Apodidae", "Hemiprocnidae"],
  },
  {
    id: "cranes",
    label: "Cranes, rails & bustards",
    blurb: "Cranes, rails, crakes, coots, bustards and the finfoot.",
    cover: "sarcra1",
    families: ["Otididae", "Rallidae", "Heliornithidae", "Gruidae"],
  },
  {
    id: "shorebirds",
    label: "Shorebirds",
    blurb: "Sandpipers, plovers, lapwings, stilts, jacanas and coursers.",
    cover: "rewlap1",
    families: [
      "Burhinidae",
      "Recurvirostridae",
      "Ibidorhynchidae",
      "Haematopodidae",
      "Charadriidae",
      "Rostratulidae",
      "Jacanidae",
      "Scolopacidae",
      "Dromadidae",
      "Glareolidae",
    ],
  },
  {
    id: "gulls",
    label: "Gulls, terns & skuas",
    blurb: "Gulls, terns, skimmers and skuas.",
    cover: "rivter1",
    families: ["Stercorariidae", "Laridae"],
  },
  {
    id: "seabirds",
    label: "Seabirds",
    blurb: "Birds of the open ocean: shearwaters, petrels, boobies, frigatebirds.",
    cover: "brnboo",
    families: [
      "Phaethontidae",
      "Diomedeidae",
      "Oceanitidae",
      "Hydrobatidae",
      "Procellariidae",
      "Fregatidae",
      "Sulidae",
    ],
  },
  {
    id: "herons",
    label: "Herons, storks & pelicans",
    blurb: "Herons, egrets, storks, ibises, cormorants, darters and pelicans.",
    cover: "paisto1",
    families: [
      "Ciconiidae",
      "Anhingidae",
      "Phalacrocoracidae",
      "Threskiornithidae",
      "Ardeidae",
      "Pelecanidae",
    ],
  },
  {
    id: "raptors",
    label: "Eagles, hawks & falcons",
    blurb: "Eagles, hawks, kites, vultures, harriers, the Osprey and falcons.",
    cover: "crseag1",
    families: ["Pandionidae", "Accipitridae", "Falconidae"],
  },
  {
    id: "owls",
    label: "Owls & frogmouths",
    blurb: "Owls, owlets, barn-owls and frogmouths.",
    cover: "spoowl1",
    families: ["Tytonidae", "Strigidae", "Podargidae"],
  },
  {
    id: "kingfishers",
    label: "Kingfishers, hornbills & hoopoe",
    blurb: "Kingfishers, bee-eaters, rollers, hornbills, trogons and the hoopoe.",
    cover: "whtkin2",
    families: ["Trogonidae", "Upupidae", "Bucerotidae", "Meropidae", "Alcedinidae", "Coraciidae"],
  },
  {
    id: "woodpeckers",
    label: "Woodpeckers & barbets",
    blurb: "Woodpeckers, flamebacks, barbets and the honeyguide.",
    cover: "bkrfla1",
    families: ["Megalaimidae", "Indicatoridae", "Picidae"],
  },
  {
    id: "parrots",
    label: "Parrots",
    blurb: "Parakeets and hanging-parrots.",
    cover: "rorpar",
    families: ["Psittaculidae"],
  },
  {
    id: "crows",
    label: "Crows, shrikes & starlings",
    blurb: "Crows, shrikes, drongos, orioles, minivets, monarchs, starlings and mynas.",
    cover: "bladro1",
    families: [
      "Campephagidae",
      "Vireonidae",
      "Pachycephalidae",
      "Oriolidae",
      "Artamidae",
      "Vangidae",
      "Aegithinidae",
      "Rhipiduridae",
      "Dicruridae",
      "Monarchidae",
      "Laniidae",
      "Corvidae",
      "Sturnidae",
      "Bombycillidae",
      "Hypocoliidae",
    ],
  },
  {
    id: "warblers",
    label: "Warblers, tits & nuthatches",
    blurb: "Warblers, prinias, tailorbirds, tits, parrotbills, nuthatches and creepers.",
    cover: "comtai1",
    families: [
      "Paridae",
      "Remizidae",
      "Cisticolidae",
      "Acrocephalidae",
      "Locustellidae",
      "Pnoepygidae",
      "Phylloscopidae",
      "Cettiidae",
      "Aegithalidae",
      "Sylviidae",
      "Paradoxornithidae",
      "Regulidae",
      "Tichodromidae",
      "Sittidae",
      "Salpornithidae",
      "Certhiidae",
      "Troglodytidae",
      "Elachuridae",
    ],
  },
  {
    id: "babblers",
    label: "Babblers, bulbuls & sunbirds",
    blurb: "Babblers, laughingthrushes, bulbuls, white-eyes, sunbirds, leafbirds and pittas.",
    cover: "revbul",
    families: [
      "Eurylaimidae",
      "Pittidae",
      "Pycnonotidae",
      "Zosteropidae",
      "Timaliidae",
      "Pellorneidae",
      "Leiothrichidae",
      "Dicaeidae",
      "Nectariniidae",
      "Irenidae",
      "Chloropseidae",
    ],
  },
  {
    id: "flycatchers",
    label: "Flycatchers, chats & thrushes",
    blurb: "Flycatchers, robins, redstarts, chats, wheatears, thrushes and dippers.",
    cover: "magrob",
    families: ["Stenostiridae", "Cinclidae", "Turdidae", "Muscicapidae"],
  },
  {
    id: "larks",
    label: "Larks, pipits & swallows",
    blurb: "Larks, wagtails, pipits, swallows and martins.",
    cover: "barswa",
    families: ["Alaudidae", "Hirundinidae", "Motacillidae"],
  },
  {
    id: "finches",
    label: "Finches, sparrows & buntings",
    blurb: "Finches, rosefinches, sparrows, weavers, munias, accentors and buntings.",
    cover: "houspa",
    families: [
      "Ploceidae",
      "Estrildidae",
      "Prunellidae",
      "Passeridae",
      "Fringillidae",
      "Calcariidae",
      "Emberizidae",
    ],
  },
];

/** Where a family not listed above goes, so no species is ever dropped. */
export const OTHER_GROUP: BirdGroup = {
  id: "other",
  label: "Other birds",
  blurb: "Families not yet placed in a group.",
  cover: "",
  families: [],
};

const byFamily = new Map(BIRD_GROUPS.flatMap((g) => g.families.map((f) => [f, g] as const)));

/** The group a family belongs to, by scientific family name. */
export const groupOfFamily = (familySci: string): BirdGroup =>
  byFamily.get(familySci) ?? OTHER_GROUP;
