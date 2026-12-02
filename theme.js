/* Apply saved appearance before first paint so dark mode does not flash light. */
(function () {
  try {
    var s = JSON.parse(localStorage.getItem('basscastSettings') || '{}') || {};
    var t = s.theme === 'light' || s.theme === 'dark' ? s.theme : 'auto';
    var dark = t === 'dark' || (t === 'auto' && window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches);
    if (dark) document.documentElement.classList.add('dark');
    // Status bar colour: index.html has one theme-color tag per system scheme; the app's own choice wins.
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute('content', dark ? '#0E2229' : '#EDF1EF');
    if (s.motion === true) document.documentElement.classList.add('reduce-motion');
  } catch (e) {}
})();

/* Fonts: index.html loads the Google Fonts sheet as media="print" so it never holds up the first
   paint. Switch it on for the screen once it has loaded (an inline onload would break the CSP). */
(function () {
  var f = document.getElementById('fontCss');
  if (!f) return;
  var on = function () { f.media = 'all'; };
  if (f.sheet) on(); else { f.addEventListener('load', on); f.addEventListener('error', on); }
})();
