// Sparse binary vectors combine literal tokens and a small banking vocabulary.
// Versioned alongside each transfer. Old records can be embedded at read time.
const groups = [
  "food meals meal eating dining lunch dinner breakfast restaurant cafe coffee pizza groceries grocery swiggy zomato",
  "transport travel commute commuting rides ride uber ola taxi cab metro train flight bus petrol fuel",
  "bills utilities utility electricity power recharge broadband mobile internet phone water",
  "shopping clothes clothing footwear shoes electronics amazon flipkart myntra",
  "rent housing lease landlord hostel accommodation",
  "health healthcare medicine pharmacy doctor hospital medical",
  "education school tuition university college courses course fees",
];
const concepts = new Map(groups.flatMap((words, i) => words.split(" ").map(word => [word, "#" + i])));
const skip = new Set("a an the of for and in to on my payments payment transaction transactions transfer transfers like related similar spending expenses".split(" "));

function vector(text) {
  const tokens = new Set();
  for (const word of text.normalize("NFKC").toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) || []) {
    if (skip.has(word)) continue;
    tokens.add(word);
    if (concepts.has(word)) tokens.add(concepts.get(word));
  }
  return [...tokens];
}

function rank(query, rows) {
  const terms = new Set(vector(query));
  if (!terms.size) return [];
  const hits = [];
  for (const row of rows) {
    const words = row.conceptsV1 ?? vector([row.category, row.description].join(" "));
    const overlap = words.filter(word => terms.has(word)).length;
    if (!overlap) continue;
    const score = overlap / Math.sqrt(terms.size * words.length);
    hits.push({ score, row });
  }
  return hits.sort((a,b) => b.score - a.score || b.row.createdAt - a.row.createdAt).slice(0, 5)
    .map(({ row }) => ({
      reference: String(row._id).slice(-8), date: row.createdAt, category: row.category || "Other",
      note: row.description || "", amount: row.amountPaise ?? Math.round(row.amount * 100),
    }));
}

module.exports = { vector, rank };
