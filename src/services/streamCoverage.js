// Wilson bounds stay finite even when all or none of the transfers were flagged.
function period(rows) {
  const sum = key => rows.reduce((total, row) => total + row[key], 0);
  const scored = sum("scored");
  const flagged = sum("flagged");
  const limited = sum("limited");
  const excluded = sum("excluded");
  const unresolved = sum("transfers") - scored - limited - excluded;
  const counts = { scored, flagged, limited, excluded, unresolved };
  if (!scored) return { ...counts, rate: null, bounds: null };
  const z = 1.96;
  const rate = flagged / scored;
  const center = flagged + z * z / 2;
  const radius = z * Math.sqrt(flagged * (1 - rate) + z * z / 4);
  const denominator = scored + z * z;
  return { ...counts, rate, bounds: [
    Math.max(0, (center - radius) / denominator),
    Math.min(1, (center + radius) / denominator),
  ] };
}

module.exports = function coverage(series) {
  const recent = period(series.slice(-15));
  const previous = period(series.slice(0, -15));
  const minimum = 30;
  let comparison = "overlap";
  if (recent.unresolved || previous.unresolved) comparison = "incomplete";
  else if (Math.min(recent.scored, previous.scored) < minimum) comparison = "insufficient";
  else if (recent.bounds[0] > previous.bounds[1]) comparison = "higher";
  else if (recent.bounds[1] < previous.bounds[0]) comparison = "lower";
  return { hour: period(series), recent, previous, minimum, comparison };
};
