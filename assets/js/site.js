/* Valley Gap Services – nav, mobile menu, pop-in on scroll, active link */
(function () {
  'use strict';
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var nav = document.getElementById('nav');
  var toggle = document.getElementById('navToggle');
  var menu = document.getElementById('mobileMenu');

  function onScroll() { nav.classList.toggle('scrolled', window.scrollY > 30); }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  function closeMenu() { menu.hidden = true; toggle.setAttribute('aria-expanded', 'false'); toggle.setAttribute('aria-label', 'Open menu'); }
  toggle.addEventListener('click', function () {
    var open = menu.hidden;
    menu.hidden = !open;
    toggle.setAttribute('aria-expanded', String(open));
    toggle.setAttribute('aria-label', open ? 'Close menu' : 'Open menu');
  });
  menu.addEventListener('click', function (e) { if (e.target.closest('a')) closeMenu(); });

  // Pop-in: trigger slightly AFTER the element scrolls into view (negative bottom rootMargin)
  var pops = Array.prototype.slice.call(document.querySelectorAll('.pop'));
  if (reduceMotion || !('IntersectionObserver' in window)) {
    pops.forEach(function (el) { el.classList.add('in'); });
  } else {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        var el = en.target;
        // stagger siblings in the same group
        var sibs = Array.prototype.filter.call(el.parentElement.children, function (c) { return c.classList.contains('pop'); });
        var idx = sibs.indexOf(el);
        var delay = Math.max(0, idx) * 110 + 120; // +120ms = "slightly after" it comes into view
        el.style.animationDelay = delay + 'ms';
        el.classList.add('in');
        io.unobserve(el);
      });
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.12 });
    pops.forEach(function (el) { io.observe(el); });
    // hero items: pop in on load with a stagger
    var heroPops = Array.prototype.slice.call(document.querySelectorAll('.hero .pop'));
    heroPops.forEach(function (el, i) {
      el.style.animationDelay = (250 + i * 160) + 'ms';
      el.classList.add('in');
      io.unobserve(el);
    });
  }

  // Active nav link
  var links = Array.prototype.slice.call(document.querySelectorAll('.nav-links a'));
  var sections = links.map(function (a) { return document.querySelector(a.getAttribute('href')); }).filter(Boolean);
  if ('IntersectionObserver' in window && sections.length) {
    var so = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        links.forEach(function (a) { a.classList.toggle('active', a.getAttribute('href') === '#' + en.target.id); });
      });
    }, { rootMargin: '-40% 0px -55% 0px' });
    sections.forEach(function (s) { so.observe(s); });
  }

  var y = document.getElementById('year'); if (y) y.textContent = new Date().getFullYear();
})();

/* Before/After comparison sliders */
(function () {
  var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  document.querySelectorAll('.ba').forEach(function (ba) {
    var range = ba.querySelector('.ba-range');
    if (!range) return;
    function set(v) { ba.style.setProperty('--pos', v + '%'); }
    range.addEventListener('input', function () { set(range.value); });
    set(range.value);
    // gentle hint animation the first time it scrolls into view: nudge the handle
    if (!reduceMotion && 'IntersectionObserver' in window) {
      var hinted = false;
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (en) {
          if (!en.isIntersecting || hinted) return;
          hinted = true; io.disconnect();
          var t0 = performance.now(), dur = 1600;
          function step(now) {
            var p = Math.min(1, (now - t0) / dur);
            var v = 50 + Math.sin(p * Math.PI * 2) * 18 * (1 - p);
            range.value = v; set(v);
            if (p < 1) requestAnimationFrame(step); else { range.value = 50; set(50); }
          }
          setTimeout(function () { requestAnimationFrame(step); }, 700);
        });
      }, { threshold: 0.5 });
      io.observe(ba);
    }
  });
})();
