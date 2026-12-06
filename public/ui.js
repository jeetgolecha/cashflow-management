// Confirmation prompts for risky buttons. Lives here (not in inline onsubmit="" attributes) so the page can forbid inline scripts.
document.addEventListener("submit", (e) => {
  const f = e.target;
  if (f instanceof HTMLFormElement && f.dataset.confirm && !confirm(f.dataset.confirm)) e.preventDefault();
});
