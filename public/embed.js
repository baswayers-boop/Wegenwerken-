/* Wegenwerken-widget voor gemeentewebsites.
 * Plaats op de website van de gemeente:
 *   <script src="https://JOUW-SERVER/embed.js" data-gemeente="jouw-slug" async></script>
 * Optioneel: data-hoogte="600" (minimale hoogte in px) en data-onderdelen="status,kaart,lijst,planning,adres,nieuwsbrief,link". */
(function () {
  var s = document.currentScript;
  if (!s) return;
  var slug = s.getAttribute('data-gemeente');
  if (!slug) { console.error('Wegenwerken: data-gemeente ontbreekt'); return; }
  var origin = new URL(s.src, location.href).origin;
  var f = document.createElement('iframe');
  var onderdelen = s.getAttribute('data-onderdelen'); // bv. "status,kaart,planning"
  f.src = origin + '/embed/' + encodeURIComponent(slug) + (onderdelen ? '?onderdelen=' + encodeURIComponent(onderdelen) : '');
  f.title = 'Wegenwerken in de gemeente';
  f.loading = 'lazy';
  f.style.cssText = 'width:100%;border:0;display:block;min-height:' + (parseInt(s.getAttribute('data-hoogte'), 10) || 560) + 'px';
  s.parentNode.insertBefore(f, s.nextSibling);
  window.addEventListener('message', function (e) {
    if (e.origin !== origin || e.source !== f.contentWindow) return;
    var d = e.data;
    if (d && d.type === 'wegenwerken:height' && typeof d.height === 'number') f.style.height = Math.ceil(d.height) + 'px';
  });
})();
