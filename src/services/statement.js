const PDFDocument = require("pdfkit");
const Ledger = require("../models/ledger.model");
const Transaction = require("../models/transaction.model");

const money = value => (value / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ink = "#132945";
const muted = "#53667c";

function render(account, period, opening, entries) {
  const doc = new PDFDocument({ size: "A4", margin: 0, autoFirstPage: false,
    info: { Title: "BTS account statement " + period } });
  const draw = (str, x, y, width, size = 10, color = ink, bold = false, align = "left") => {
    doc.font(bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(color);
    if (doc.widthOfString(str) > width) doc.fontSize(size * width / doc.widthOfString(str));
    doc.text(str, x, y, { width, align, lineBreak: false });
  };
  const totals = { CREDIT: 0, DEBIT: 0 };
  for (const row of entries) totals[row.type] += row.value;
  const closing = opening + totals.CREDIT - totals.DEBIT;
  if (![opening, closing, ...Object.values(totals)].every(Number.isSafeInteger)) throw new Error("Statement exceeds safe precision");
  const pages = Math.max(1, Math.ceil(entries.length / 21));
  let balance = opening;
  for (let page = 0; page < pages; page++) {
    doc.addPage();
    doc.rect(0, 0, 595, 109).fill(ink);
    draw("BTS", 34, 24, 70, 16, "#67e8f9", true);
    draw("Account statement", 34, 55, 330, 23, "white", true);
    draw(period + "   /   INR", 360, 27, 200, 12, "white", true, "right");
    draw("Account ending " + String(account).slice(-8), 330, 62, 230, 11, "white", false, "right");
    ["Opening", "Credits", "Debits", "Closing"].forEach((label, i) => {
      draw(label, 34 + i*134, 131, 125, 10, muted);
      draw(money([opening, totals.CREDIT, totals.DEBIT, closing][i]), 34 + i*134, 149, 125, 13, ink, true);
    });
    doc.rect(30, 184, 535, 25).fill("#e7f0f8");
    const columns = [[35, 61], [99, 145], [245, 99], [348, 99], [451, 109]];
    ["Date (IST)", "Transaction reference", "Debit", "Credit", "Balance"].forEach((title,i) =>
      draw(title, columns[i][0], 192, columns[i][1], 9, muted, true, i > 1 ? "right" : "left"));
    if (!entries.length) draw("No posted entries in this period.", 35, 228, 300, 11, muted);
    entries.slice(page*21, (page+1)*21).forEach((row,i) => {
      const debit = row.type === "DEBIT";
      balance += debit ? -row.value : row.value;
      const y = 221 + i * 26;
      const date = new Date(+row.date + 19800000).toISOString().slice(5,10).split("-").reverse().join("/");
      const cells = [date, String(row.transaction), debit ? money(row.value) : "-", debit ? "-" : money(row.value), money(balance)];
      cells.forEach((text,j) => draw(text, columns[j][0], y, columns[j][1], j === 1 ? 8 : 9, ink, j === 4, j > 1 ? "right" : "left"));
      doc.rect(34, y+17, 526, 0.5).fill("#dbe5ef");
    });
    draw("BTS   /   Posted ledger entries in INR   /   Generated " + new Date().toISOString().slice(0,16).replace("T"," ") + " UTC", 34, 794, 436, 9, muted);
    draw("Page " + (page+1) + " of " + pages, 470, 794, 90, 9, muted, false, "right");
  }
  return doc;
}

async function statementData(account, period) {
  const start = new Date(period + "-01T00:00:00Z");
  const end = new Date(start);
  end.setUTCMonth(end.getUTCMonth()+1);
  start.setUTCMinutes(-330);
  end.setUTCMinutes(-330);
  const rows = Ledger.aggregate([
    { $match: { account } },
    { $lookup: { from: Transaction.collection.name, localField: "transaction", foreignField: "_id", as: "tx" } },
    { $project: { type: 1, transaction: 1, date: { $first: "$tx.createdAt" },
      value: { $ifNull: ["$amountPaise", { $round: [{ $multiply: [{ $toDecimal: "$amount" }, 100] }] }] } } },
    { $sort: { date: 1, transaction: 1, _id: 1 } },
  ]).allowDiskUse(true).cursor();
  let opening = 0;
  const entries = [];
  for await (const row of rows) {
    if (!row.date) throw new Error("Missing ledger reference");
    if (row.date >= end) break;
    const value = Number(row.value);
    if (!Number.isSafeInteger(value)) throw new Error("Invalid entry");
    if (row.date < start) opening += row.type === "DEBIT" ? -value : value;
    else entries.push({ ...row, value });
  }
  return { opening, entries };
}

async function statement(res, account, period) {
  const { opening, entries } = await statementData(account, period);
  const doc = render(account, period, opening, entries);
  res.attachment("BTS-" + String(account).slice(-8) + "-" + period + ".pdf");
  doc.pipe(res);
  doc.end();
}

module.exports = { statement, statementData, render };
