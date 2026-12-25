// Ranks candidate emojis for a search query. Kept free of GJS imports so
// Node tests can exercise it without a GNOME Shell.
export function rankEmojis(results, searchText) {
  const words = searchText
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .filter((word) => word);
  if (words.length === 0) return [];

  // Prefer the emoji's own name, then its description, then CLDR keywords.
  // Whole-word matches beat prefixes, and frequent or shorter names break ties.
  return results
    .map((item) => {
      const nameTokens = (item.name || "").toLowerCase().split(/\s+/);
      const descriptionTokens = (item.description || "").toLowerCase().split(/\s+/);
      const keywordTokens = (item.keywords || "").toLowerCase().split(/\s+/);
      let score = 0;
      let primaryMatch = false;
      for (const word of words) {
        if (nameTokens.includes(word)) {
          score += 5 + 3 / nameTokens.length;
          primaryMatch = true;
        } else if (descriptionTokens.includes(word)) {
          score += 6;
          primaryMatch = true;
        } else if (keywordTokens.includes(word)) {
          score += 5;
        } else if (nameTokens.some((token) => token.startsWith(word))) {
          score += 4;
          primaryMatch = true;
        } else if (descriptionTokens.some((token) => token.startsWith(word))) {
          score += 3;
          primaryMatch = true;
        } else if (keywordTokens.some((token) => token.startsWith(word))) {
          score += 2;
        } else {
          score += 1;
        }
      }
      return { item, score, keywordOnly: !primaryMatch };
    })
    .sort((a, b) =>
      b.score - a.score ||
      b.item.clicked_times - a.item.clicked_times ||
      (a.keywordOnly ? a.item.name.length : a.item.description.length) -
        (b.keywordOnly ? b.item.name.length : b.item.description.length) ||
      a.item.description.length - b.item.description.length ||
      a.item.unicode.localeCompare(b.item.unicode)
    )
    .map(({ item }) => item);
}
