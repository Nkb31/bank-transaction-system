// Point-in-time values live on the original review, keyed by transfer ID.
const featureVersion = "amount-ratios-v1";

function features(history, amount) {
  const sorted = [...history].sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  const median = (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2;
  return { featureVersion, historySize: history.length,
    medianRatio: amount / median, thirdLargestRatio: amount / sorted.at(-3) };
}

function validFeatures(row) {
  return (row.featureVersion == null || row.featureVersion === featureVersion)
    && typeof row.version === "string" && /^[a-zA-Z0-9_.-]{1,64}$/.test(row.version)
    && Number.isInteger(row.historySize) && row.historySize >= 20 && row.historySize <= 100
    && Number.isFinite(row.medianRatio) && Number.isFinite(row.thirdLargestRatio)
    && row.medianRatio >= row.thirdLargestRatio && row.thirdLargestRatio > 0
    && (row.anomalyScore == null || Number.isFinite(row.anomalyScore) && row.anomalyScore >= 0 && row.anomalyScore <= 1)
    && (row.isolated == null || typeof row.isolated === "boolean");
}
module.exports = { featureVersion, features, validFeatures };
