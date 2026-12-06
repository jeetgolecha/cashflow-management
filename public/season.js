(() => {
  const weeks = JSON.parse(document.getElementById("season-data").textContent);
  const el = document.getElementById("seasonChart");
  if (!window.Chart || !el || !weeks.length) return;
  const css = getComputedStyle(document.documentElement), c = (n) => css.getPropertyValue(n).trim();
  Chart.defaults.color = c("--muted"); Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
  const short = (v) => (Math.abs(v) >= 1e7 ? (v / 1e7).toFixed(1) + " Cr" : Math.abs(v) >= 1e5 ? (v / 1e5).toFixed(0) + " L" : v);
  new Chart(el, {
    data: {
      labels: weeks.map((w) => new Date(w.week).toLocaleDateString("en", { day: "numeric", month: "short", year: "2-digit" })),
      datasets: [
        { type: "bar", label: "Weekly sales", data: weeks.map((w) => w.actual), backgroundColor: c("--accent"), borderRadius: 3 },
        { type: "line", label: "Your normal level", data: weeks.map((w) => w.level), borderColor: c("--ink"), pointRadius: 0, borderWidth: 2 },
        { type: "line", label: "Calendar forecast", data: weeks.map((w) => w.forecast), borderColor: c("--bad"), borderDash: [5, 4], pointRadius: 2, borderWidth: 2 },
      ],
    },
    options: {
      maintainAspectRatio: false, interaction: { mode: "index", intersect: false },
      plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } }, tooltip: { callbacks: { label: (x) => (x.parsed.y == null ? "" : `${x.dataset.label}: ${inr(x.parsed.y)}`) } } },
      scales: { y: { ticks: { callback: short }, grid: { color: c("--line") }, beginAtZero: true }, x: { grid: { display: false }, ticks: { maxTicksLimit: 12 } } },
    },
  });
})();
