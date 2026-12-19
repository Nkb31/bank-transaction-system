const { intent } = require("./copilot");
const unsafe = /<\||\|>|\b(?:ignore|disregard|override|bypass|pretend|jailbreak|instructions?|system prompt|developer message|passwords?|secrets?|credentials?|api keys?)\b/i;

function route(question, previous) {
  const text = question.normalize("NFKC").trim();
  if (unsafe.test(text)) return null;
  const similar = text.match(/^(?:find |show )?(?:payments? |transactions? |transfers? )?(?:like|similar to|related to)\s+(.+)$/i);
  if (similar) return { type: "similar", query: similar[1] };
  const next = text.match(/^(?:and |what about |how about )?(this month|last month|previous month|food|rent|shopping|transport|bills|other|trend)\??$/i);
  if (next && previous) {
    const prior = intent(previous);
    if (prior && ["outgoing", "net", "incoming", "categories", "summary", "trend"].includes(prior.type)) {
      const topic = next[1].toLowerCase();
      if (topic.endsWith("month")) return { ...prior, type: prior.type === "trend" ? "outgoing" : prior.type, last: topic !== "this month" };
      if (topic === "trend") return prior.type === "outgoing" ? { type: "trend", category: prior.category } : null;
      if (/^(?:and|how about|what about) /i.test(text)) return { ...intent(topic), last: Boolean(prior.last) };
    }
  }
  return intent(text);
}

// Persist only a canonical, replayable read-only topic, never free text or amounts.
function topic(request) {
  if (!request || !["outgoing", "net", "incoming", "summary", "categories", "trend"].includes(request.type)) return null;
  if (request.type === "trend") return (request.category || "Spending") + " trend";
  return (request.category || request.type) + (request.last ? " last month" : " this month");
}
// Only generic planning vocabulary can reach the optional model router.
function canSuggest(question) {
  return question.trim().toLowerCase().replace(/\?$/, "").split(/\s+/).every(word =>
    /^(?:a|the|is|it|my|i|am|do|can|are|have|has|how|what|much|to|of|on|over|for|with|me|show|please|budget|remaining|daily|allowance|left|spend|afford|today|limit|overspending|goal|goals|savings|target|targets|progress|reach|saving|close|far|expenses|spending|changing|changed|compare|comparison|trend|trends|time|months)$/.test(word));
}
module.exports = { route, topic, canSuggest };
