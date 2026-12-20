// Respects an explicit site theme (benchwork.ca BaseLayout / localStorage) and falls back to OS preference.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const setTheme = () => {
  const stored = typeof localStorage !== "undefined" ? localStorage.getItem("theme") : null;
  if (stored === "dark" || stored === "light") {
    document.documentElement.dataset.theme = stored;
    return;
  }
  document.documentElement.dataset.theme = dark.matches ? "dark" : "light";
};
if (!document.documentElement.dataset.theme) setTheme();
dark.addEventListener("change", setTheme);
