(() => {
  const d = JSON.parse(document.getElementById("cf-data").textContent), el = document.getElementById("cfChart");
  if (!window.Chart || !el) return;
  const css = getComputedStyle(document.documentElement), c = (n) => css.getPropertyValue(n).trim();
  Chart.defaults.color = c("--muted"); Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
  const short = (v) => (Math.abs(v) >= 1e7 ? (v / 1e7).toFixed(1) + " Cr" : Math.abs(v) >= 1e5 ? (v / 1e5).toFixed(0) + " L" : v);
  const labels = d.rows.map((r) => r.label), idx = new Map(d.rows.map((r, i) => [r.m, i]));
  const stock = labels.map(() => null);
  d.snaps.forEach((s) => { const i = idx.get(s.snap.slice(0, 7)); if (i !== undefined) stock[i] = s.cost; });     // latest report in each month
  new Chart(el, {
    data: { labels, datasets: [
      { type: "bar", label: "Bought", data: d.rows.map((r) => r.bought), backgroundColor: d.rows.map((r) => (r.q === "full" ? c("--accent") : c("--secondary"))), borderRadius: 3 },
      { type: "bar", label: "Sold, at cost", data: d.rows.map((r) => r.cogs), backgroundColor: c("--ink"), borderRadius: 3 },
      { type: "line", label: "Stock at cost", data: stock, borderColor: c("--bad"), backgroundColor: c("--bad"), spanGaps: true, pointRadius: 3, tension: 0.2 },
    ] },
    options: { maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (x) => (x.parsed.y == null ? "" : `${x.dataset.label}: ${inr(x.parsed.y)}`) } } },
      scales: { y: { ticks: { callback: short }, grid: { color: c("--line") }, beginAtZero: true }, x: { grid: { display: false } } } },
  });
})();
