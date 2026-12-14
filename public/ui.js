// Confirmation prompts for risky buttons. Lives here (not in inline onsubmit="" attributes) so the page can forbid inline scripts.
document.addEventListener("submit", (e) => {
  const f = e.target;
  if (f instanceof HTMLFormElement && f.dataset.confirm && !confirm(f.dataset.confirm)) e.preventDefault();
});
// The page menu closes when you click outside it or press Escape.
document.addEventListener("click", (e) => {
  for (const m of document.querySelectorAll("details[data-menu][open]")) if (!m.contains(e.target)) m.removeAttribute("open");
});
document.addEventListener("keydown", (e) => {
  if (e.key !== "Escape") return;
  for (const m of document.querySelectorAll("details[data-menu][open]")) { m.removeAttribute("open"); m.querySelector("summary")?.focus(); }
});
