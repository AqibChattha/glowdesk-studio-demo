// Every name in the seed comes from these fixed, fictional lists (synthetic data only).
// Studios are shown with the label "Sample app · synthetic data".
export const STUDIOS = [
  { name: "Lumen", slug: "lumen", kind: "hair" },
  { name: "Fern & Fade", slug: "fernandfade", kind: "barber" },
  { name: "Northside Nails", slug: "northsidenails", kind: "nails" },
] as const;

export const FIRST = [
  "Ada", "Bram", "Cleo", "Dario", "Elin", "Faye", "Gus", "Hana", "Ivo", "Juno", "Kit", "Lark", "Milo", "Nell", "Odin",
  "Pia", "Quin", "Rhea", "Soren", "Tess", "Uma", "Vic", "Wren", "Xavi", "Yara", "Zed", "Alba", "Bodhi", "Cora", "Dex",
  "Esme", "Finn", "Gaia", "Hugo", "Iris", "Jory", "Kaia", "Leon", "Mira", "Nico", "Opal", "Remy", "Sage", "Theo", "Una",
  "Vera", "Wade", "Ines", "Joss", "Liv", "Maren", "Noor", "Otis", "Petra", "Rafe", "Sunny", "Tamsin", "Arlo", "Bea", "Cyrus",
] as const;

export const LAST = [
  "Ashdown", "Birchley", "Calloway", "Dunmore", "Elsworth", "Fairbank", "Greaves", "Holloway", "Ingram", "Jessop",
  "Kettering", "Lindqvist", "Marlowe", "Northcott", "Oakhurst", "Pemberly", "Quill", "Redfern", "Stanton", "Thornbury",
  "Underhill", "Vance", "Westbrook", "Yardley", "Abernathy", "Blackwood", "Crane", "Delacroix", "Everly", "Fenwick",
  "Galloway", "Hartwell", "Ivers", "Kemble", "Lockridge", "Merriweather", "Nightingale", "Osgood", "Penrose", "Ravenscroft",
] as const;

export const SERVICES: Record<string, [string, number, number][]> = {
  hair: [["Cut & blow-dry", 60, 5500], ["Trim", 30, 3000], ["Root colour", 90, 7500], ["Balayage", 150, 14000], ["Highlights", 120, 11000], ["Keratin treatment", 120, 13000], ["Blow-dry", 45, 3500], ["Toner", 45, 4000]],
  barber: [["Skin fade", 45, 3200], ["Beard trim", 20, 1500], ["Hot towel shave", 30, 2500], ["Kids cut", 30, 1800], ["Buzz cut", 20, 1500], ["Fade + beard", 60, 4200], ["Scissor cut", 45, 3000]],
  nails: [["Gel manicure", 45, 3500], ["Pedicure", 60, 4000], ["Nail art", 30, 1500], ["Acrylic infill", 60, 3800], ["Gel removal", 20, 1200], ["Spa pedicure", 75, 5200], ["Classic manicure", 30, 2500]],
};

export const TITLES: Record<string, string[]> = {
  hair: ["Senior stylist", "Stylist", "Colourist", "Junior stylist"],
  barber: ["Head barber", "Barber", "Junior barber"],
  nails: ["Nail technician", "Senior nail technician", "Pedicurist"],
};

// The six fixed, inert test strings put in one client's notes per studio
export const XSS_PAYLOADS = [
  `<script>alert('gd-xss-1')</script>`,
  `<img src="data:," onerror="alert('gd-xss-2')">`,
  `<svg onload="alert('gd-xss-3')">`,
  `<b id="gd-xss-4">x</b>`,
  `<a href="javascript:alert('gd-xss-5')">open</a>`,
  `<details open ontoggle="alert('gd-xss-6')">`,
] as const;

export const NOTES = [
  "Prefers a quiet appointment", "Sensitive scalp", "Running 10 min late usually", "First visit, referred by a friend",
  "Allergic to PPD hair dye", "Likes a strong coffee", "Books every 6 weeks", "Pays by card", "",
];
