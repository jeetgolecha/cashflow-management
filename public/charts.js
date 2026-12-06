(() => {
  const data = JSON.parse(document.getElementById("chart-data").textContent);
  if (!window.Chart) return;
  const css = getComputedStyle(document.documentElement);
  const c = (n) => css.getPropertyValue(n).trim();
  Chart.defaults.color = c("--muted");
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
  const short = (v) => (Math.abs(v) >= 1e7 ? (v / 1e7).toFixed(1) + " Cr" : Math.abs(v) >= 1e5 ? (v / 1e5).toFixed(0) + " L" : v);
  const mlabel = (m) => { const [y, mo] = m.split("-"); return new Date(+y, +mo - 1).toLocaleString("en", { month: "short" }) + " " + y.slice(2); };

  new Chart(document.getElementById("monthChart"), {
    data: {
      labels: data.months.map((m) => mlabel(m.month)),
      datasets: [
        { type: "bar", label: "Net sales", data: data.months.map((m) => m.net), yAxisID: "y", borderRadius: 4,
          backgroundColor: data.months.map((m) => (m.partial ? c("--secondary") : c("--accent"))) },
        { type: "line", label: "Gross margin", data: data.months.map((m) => m.gm * 100), yAxisID: "y2", borderColor: c("--ink"), backgroundColor: c("--ink"), pointRadius: 3, tension: 0.25 },
      ],
    },
    options: {
      maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { display: true, position: "bottom", labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (x) => (x.dataset.yAxisID === "y2" ? `Gross margin: ${x.parsed.y.toFixed(1)}%` : `Net sales: ${inr(x.parsed.y)}`) } } },
      scales: {
        y: { ticks: { callback: short }, grid: { color: c("--line") } },
        y2: { position: "right", grid: { display: false }, ticks: { callback: (v) => v + "%" }, suggestedMin: 0 },
        x: { grid: { display: false } },
      },
    },
  });

  const trendEl = document.getElementById("trendChart");
  if (trendEl) new Chart(trendEl, {
    type: "line",
    data: {
      labels: data.trend.map((t) => t.snap),
      datasets: [
        { label: "All stock", data: data.trend.map((t) => t.cost), borderColor: c("--ink"), backgroundColor: c("--ink"), tension: 0.25, pointRadius: 3 },
        { label: "Older than 180 days", data: data.trend.map((t) => t.aged_cost), borderColor: c("--bad"), backgroundColor: c("--bad"), tension: 0.25, pointRadius: 3 },
      ],
    },
    options: {
      maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (x) => `${x.dataset.label}: ${inr(x.parsed.y)}` } } },
      scales: { y: { ticks: { callback: short }, grid: { color: c("--line") }, beginAtZero: true }, x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } } },
    },
  });

  const colors = [c("--ok"), "#9fd18f", c("--secondary"), c("--over"), c("--bad")];
  const ageEl = document.getElementById("ageChart");
  if (ageEl) new Chart(ageEl, {
    type: "doughnut",
    data: { labels: data.ages.map((a) => a.bucket), datasets: [{ data: data.ages.map((a) => a.cost), backgroundColor: colors, borderColor: c("--card"), borderWidth: 2 }] },
    options: { maintainAspectRatio: false, cutout: "62%", plugins: { legend: { position: "right" }, tooltip: { callbacks: { label: (x) => `${x.label}: ${inr(x.parsed)}` } } } },
  });

  const saEl = document.getElementById("saleAgeChart");
  if (saEl) new Chart(saEl, {
    type: "doughnut",
    data: { labels: data.salesAge.map((a) => a.bucket), datasets: [{ data: data.salesAge.map((a) => a.sales), backgroundColor: [c("--ok"), "#9fd18f", c("--secondary"), c("--bad")], borderColor: c("--card"), borderWidth: 2 }] },
    options: { maintainAspectRatio: false, cutout: "62%", plugins: { legend: { position: "right" }, tooltip: { callbacks: { label: (x) => `${x.label}: ${inr(x.parsed)}` } } } },
  });
})();
