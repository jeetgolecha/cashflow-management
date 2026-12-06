// The stock-report label, the date it will carry and the two status chips follow the month chosen in the list.
(() => {
  const sel = document.getElementById("target"), raw = document.getElementById("month-info");
  if (!sel || !raw) return;
  let info = {}; try { info = JSON.parse(raw.textContent || "{}"); } catch { return; }
  const initial = {
    ends: [...document.querySelectorAll(".js-mend")].map((e) => e.textContent),
    sales: document.getElementById("chip-sales"), stock: document.getElementById("chip-stock"),
  };
  const set = (chip, ok, yes, no) => { if (!chip) return; chip.className = "chip " + (ok ? "ok" : "todo"); chip.textContent = ok ? yes : no; };
  function update() {
    const m = sel.value.replace("!r", ""), i = info[m];
    document.querySelectorAll(".js-mend").forEach((e, k) => { e.textContent = i ? i.end : m === "" ? "the last day of that month" : initial.ends[k]; });
    if (!i) { set(initial.sales, false, "", "needed"); set(initial.stock, false, "", "needed for cash flow"); return; }
    set(initial.sales, i.sales, "✓ uploaded", "needed"); set(initial.stock, i.stock, "✓ uploaded", "needed for cash flow");
  }
  sel.addEventListener("change", update); update();
})();
