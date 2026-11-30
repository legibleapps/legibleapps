// The app's own file: the one source of script that should run.
(window.ran = window.ran || []).push("own file");
try {
  eval('(window.ran = window.ran || []).push("eval")');
} catch {
  // refused, as it should be
}
