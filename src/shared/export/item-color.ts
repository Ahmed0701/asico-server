// The color an item's name mentions, for its cell in an export: "Cable 4mm Red" is written in red. The same words as the
// app (English and Arabic, with and without the hamza). A cell has one color, so a name with two ("Yellow Green") takes
// the first. Black is the usual text color and white would not show on the page, so neither is applied.

const COLORS: { css: string; words: string[] }[] = [
  { css: "#DC2626", words: ["red", "أحمر", "احمر", "حمراء"] },
  { css: "#2563EB", words: ["blue", "أزرق", "ازرق", "زرقاء"] },
  { css: "#16A34A", words: ["green", "أخضر", "اخضر", "خضراء"] },
  { css: "#CA8A04", words: ["yellow", "أصفر", "اصفر", "صفراء"] },
  { css: "#EA580C", words: ["orange", "برتقالي"] },
  { css: "#92400E", words: ["brown", "بني"] },
  { css: "#6B7280", words: ["grey", "gray", "رمادي"] },
  { css: "#9333EA", words: ["purple", "violet", "بنفسجي"] },
  { css: "#DB2777", words: ["pink", "وردي", "بمبي"] },
  { css: "", words: ["black", "أسود", "اسود", "سوداء", "white", "أبيض", "ابيض", "بيضاء"] },
];

// A word is a run of letters (Latin or Arabic); digits, spaces, dashes and slashes separate words.
const WORD = /[A-Za-z؀-ۿ]+/g;

/** The text color (#RRGGBB) of a cell holding this item name, or undefined for the usual color. */
export function itemNameColor(name: string): string | undefined {
  for (const match of name.matchAll(WORD)) {
    const word = match[0].toLowerCase();
    const color = COLORS.find((entry) => entry.words.includes(word));
    if (color) return color.css || undefined;
  }
  return undefined;
}
