(() => {
  const data = JSON.parse(document.getElementById("chart-data").textContent);
  if (!window.Chart) return;
  const css = getComputedStyle(document.documentElement);
  const c = (n) => css.getPropertyValue(n).trim();
  Chart.defaults.color = c("--muted");
  Chart.defaults.font.family = getComputedStyle(document.body).fontFamily;
  const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");

  const s = data.byStatus;
  new Chart(document.getElementById("statusChart"), {
    type: "doughnut",
    data: {
      labels: ["Healthy", "Needs reorder", "Overstocked", "Dead"],
      datasets: [{
        data: [s.healthy, s.reorder, s.overstocked, s.dead],
        backgroundColor: [c("--ok"), c("--warn"), c("--over"), c("--bad")],
        borderColor: c("--card"), borderWidth: 2,
      }],
    },
    options: {
      maintainAspectRatio: false, cutout: "62%",
      plugins: { legend: { position: "right" }, tooltip: { callbacks: { label: (x) => `${x.label}: ${inr(x.parsed)}` } } },
    },
  });

  new Chart(document.getElementById("weeklyChart"), {
    type: "bar",
    data: {
      labels: data.weekly.map((_, i) => `W${i + 1}`),
      datasets: [{ data: data.weekly.map((w) => w.rev), backgroundColor: c("--accent"), borderRadius: 4 }],
    },
    options: {
      maintainAspectRatio: false,
      plugins: { legend: { display: false }, tooltip: { callbacks: { label: (x) => inr(x.parsed.y) } } },
      scales: { y: { ticks: { callback: (v) => "₹" + (v / 1000) + "k" }, grid: { color: c("--line") } }, x: { grid: { display: false } } },
    },
  });
})();
