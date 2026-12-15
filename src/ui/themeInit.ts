// Runs before paint to match OS dark/light preference without requiring unsafe-inline CSP.
const dark = window.matchMedia("(prefers-color-scheme: dark)");
const setTheme = () => {
  document.documentElement.dataset.theme = dark.matches ? "dark" : "light";
};
setTheme();
dark.addEventListener("change", setTheme);
