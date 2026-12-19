async function call(path, body, headers) {
  try {
    const base = new URL(process.env.BTS_ML_URL || "http://127.0.0.1:8765");
    const token = process.env.BTS_ML_TOKEN;
    if (base.protocol !== "https:" && !["localhost", "127.0.0.1", "ml"].includes(base.hostname)) return null;
    if (token) headers.Authorization = "Bearer " + token;
    const response = await fetch(base.origin + "/" + path, {
      method: body === undefined ? "GET" : "POST", headers,
      body: JSON.stringify(body), signal: AbortSignal.timeout(path === "ask" ? 8000 : 2000),
      redirect: "error",
    });
    if (response.ok) return await response.json();
  } catch { /* Local service may be offline. */ }
  return null;
}

module.exports = (path, body) => require("./telemetry").inference(path, headers => call(path, body, headers));
