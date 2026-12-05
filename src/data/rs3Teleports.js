// World tiles and shortcuts from the RuneScape Wiki. Lodestones use spell arrival tiles.
// https://runescape.wiki/w/Lodestone_Network
// https://runescape.wiki/w/Fairy_ring
// https://runescape.wiki/w/Spirit_tree
// https://runescape.wiki/w/War%27s_Retreat_Teleport
export const RS3_LODESTONES = [
  ["Lumbridge", "L", 3233, 3222],
  ["Burthorpe", "B", 2899, 3545],
  ["Lunar Isle", "Alt+L", 2088, 3912],
  ["Bandit Camp", "Alt+B", 3214, 2955],
  ["Taverley", "T", 2878, 3443],
  ["Al Kharid", "A", 3297, 3185],
  ["Varrock", "V", 3214, 3377],
  ["Fort Forinthry", "Shift+F", 3298, 3528],
  ["Edgeville", "E", 3067, 3506],
  ["Falador", "F", 2967, 3404],
  ["Port Sarim", "P", 3011, 3216],
  ["Draynor", "D", 3105, 3299],
  ["Ardougne", "Alt+A", 2634, 3349],
  ["Catherby", "C", 2811, 3450],
  ["Yanille", "Y", 2529, 3095],
  ["Seers' Village", "S", 2689, 3483],
  ["Eagles' Peak", "Alt+E", 2366, 3480],
  ["Tirannwn", "Alt+T", 2254, 3150],
  ["Oo'glog", "O", 2532, 2872],
  ["Karamja", "K", 2761, 3148],
  ["Canifis", "Alt+C", 3517, 3516],
  ["Wilderness Crater", "W", 3143, 3636],
  ["Fremennik Province", "Alt+F", 2712, 3678],
  ["Ashdale", "Shift+A", 2474, 2709],
  ["Prifddinas", "Alt+P", 2208, 3361],
  ["Menaphos", "M", 3216, 2717],
  ["Anachronia", "Alt+D", 5430, 2338],
  ["City of Um", "U", 1083, 1768, 742, 1],
  ["Wendlewick", "Alt+W", 4165, 3312],
].map(([name, hotkey, x, y, mapId = -1, plane = 0]) => ({
  kind: "lodestone", name, hotkey, x, y, mapId, plane,
}));

// AKP leads into the player's house, so it has no fixed tile.
export const RS3_FAIRY_RINGS = [
  ["AIP", "Zanaris", 2412, 4434, 1],
  ["AIQ", "Mudskipper Point", 2996, 3114],
  ["AIR", "Witchaven island", 2700, 3247],
  ["AIS", "Naragi homeworld", 2030, 5982, 649],
  ["AJQ", "Dorgesh-Kaan south dungeon", 2735, 5221, 10004],
  ["AJR", "Fremennik Slayer Dungeon entrance", 2780, 3613],
  ["AJS", "Penguin island near Miscellania", 2500, 3896],
  ["AKP", "Player-owned house", null, null],
  ["AKQ", "Piscatoris Hunter area", 2319, 3619],
  ["AKS", "Feldip Hunter area", 2571, 2956],
  ["ALP", "Cave near Gu'Tanoth", 2468, 4189, 312],
  ["ALQ", "Haunted Woods", 3597, 3495],
  ["ALR", "Abyssal Area", 3059, 4875, 186],
  ["ALS", "McGrubor's Wood", 2644, 3495],
  ["BIP", "Polypore Dungeon entrance", 3410, 3324],
  ["BIQ", "Kalphite Hive entrance", 3251, 3095],
  ["BIR", "Sparse Plane", 2455, 4396, 1],
  ["BIS", "Ardougne Zoo unicorn enclosure", 2635, 3266],
  ["BJP", "Fort Forinthry Grove", 3347, 3540],
  ["BJQ", "Ancient Cavern", 9, 158, 36],
  ["BJR", "Fisher Realm", 2650, 4730, 400],
  ["BJS", "The Lost Grove", 1935, 3139],
  ["BKP", "South of Castle Wars", 2385, 3035],
  ["BKQ", "Enchanted Valley", 3041, 4532, 175],
  ["BKR", "Mort Myre Swamp", 3469, 3431],
  ["BKS", "Inanna's Shrine", 4303, 3202],
  ["BLP", "TzHaar City", 4622, 5147, 12],
  ["BLQ", "Yu'biusk", 2229, 4244, 315],
  ["BLR", "Legends' Guild", 2740, 3351],
  ["CIP", "Miscellania", 2513, 3884],
  ["CIQ", "North-west of Yanille", 2528, 3127],
  ["CIS", "ScapeRune", 3419, 4772, 132],
  ["CJR", "East of Sinclair Mansion", 2705, 3576],
  ["CJS", "Kharazi Jungle", 2901, 2930],
  ["CKP", "Cosmic Entity's plane", 2075, 4848, 361],
  ["CKQ", "Menaphos Imperial district", 3086, 2704],
  ["CKR", "South of Tai Bwo Wannai", 2801, 3003],
  ["CKS", "Canifis", 3447, 3470],
  ["CLP", "Island south of Draynor Village", 3082, 3206],
  ["CLR", "Ape Atoll", 2735, 2742],
  ["CLS", "Hazelmere's island", 2682, 3081],
  ["DIP", "Mos Le'Harmless", 3763, 2930],
  ["DIQ", "Fenmoor", 4722, 3249],
  ["DIR", "Gorak Plane", 3038, 5348, 355],
  ["DIS", "Wizards' Tower", 3092, 3137],
  ["DJP", "Tower of Life", 2658, 3230],
  ["DJR", "West of Sinclair Mansion", 2676, 3587],
  ["DJS", "Prifddinas (Amlodd)", 2130, 3369],
  ["DKP", "South of Musa Point", 2900, 3111],
  ["DKQ", "Glacor Cave", 4183, 5726, 450],
  ["DKR", "Edgeville", 3129, 3496],
  ["DKS", "Rellekka Hunter area", 2744, 3719],
  ["DLP", "North of Amberfell", 4446, 3393],
  ["DLQ", "North of Nardah", 3423, 3016],
  ["DLR", "Poison Waste island", 2213, 3099],
  ["DLS", "Myreque Hideout", 3501, 9821, -1, 3],
].map(([code, name, x, y, mapId = -1, plane = 0]) => ({
  kind: "fairy_ring", code, name, x, y, mapId, plane,
}));

export const RS3_SPIRIT_TREES = [
  ["Tree Gnome Village", 2542, 3169],
  ["Tree Gnome Stronghold", 2462, 3444],
  ["Battlefield of Khazard", 2557, 3259],
  ["Grand Exchange", 3185, 3511],
  ["South Feldip Hills", 2416, 2851],
  ["Port Sarim", 3058, 3257],
  ["Etceteria", 2613, 3855],
  ["Brimhaven", 2800, 3203],
  ["Poison Waste", 2338, 3109],
  ["Prifddinas", 2275, 3371],
  ["Manor Farm", 2661, 3383],
].map(([name, x, y]) => ({
  kind: "spirit_tree", name, x, y, mapId: -1, plane: 0,
}));

export const ALL_TELEPORTS = [
  ...RS3_LODESTONES, ...RS3_FAIRY_RINGS, ...RS3_SPIRIT_TREES,
  { kind: "hub", name: "War's Retreat", x: 3294, y: 10127, mapId: 10003, plane: 0 },
];

const ringsByCode = new Map(RS3_FAIRY_RINGS.map(ring => [ring.code, ring]));

export function lookupFairyRing(code) {
  const ring = ringsByCode.get(typeof code === "string" && code.trim().toUpperCase());
  if (!ring) return null;
  return { code: ring.code, name: ring.name, x: ring.x, y: ring.y };
}
