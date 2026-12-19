const { unusual } = require("../src/services/analytics");
let seed = 42;
const random = () => (seed = seed * 16807 % 2147483647) / 2147483647;
let detected = 0, positives = 0, falseAlerts = 0;
for (let user = 0; user < 100; user++) {
  const history = [];
  const base = 10000 + random() * 90000;
  for (let i = 0; i < 365; i++) {
    const anomaly = random() < 0.01;
    const amountPaise = Math.round(base * (0.2 + random() * 2) * (anomaly ? 12 : random() < 0.01 ? 5 : 1));
    const flagged = unusual(amountPaise, history);
    if (anomaly) positives++;
    if (flagged && anomaly) detected++;
    if (flagged && !anomaly) falseAlerts++;
    history.push(amountPaise);
    const createdAt = new Date(Date.UTC(2025, 0, i + 1, 8)).toISOString();
    const category = ["Food", "Rent", "Transport", "Shopping", "Bills"][Math.floor(random() * 5)];
    console.log(JSON.stringify({ fromAccount: "demo-" + user, toAccount: "shop-" + category,
      createdAt, category, amountPaise, status: "COMPLETED", transactionType: "TRANSFER", anomaly, flagged }));
  }
}
console.error({ positives, detected, falseAlerts, precision: detected / (detected + falseAlerts), recall: detected / positives });
