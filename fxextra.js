/* fxextra.js – hittar pass som tillkommit i schemat i efterhand och föreslår dem som extrapass.
   Appen kommer ihåg vilka kommande pass den såg vid förra hämtningen. Vid nästa hämtning jämförs det:
   – ett pass som FÖRSVUNNIT på en dag och ett som TILLKOMMIT på en annan dag inom 3 veckor räknas som en flytt (ingen markering)
   – samma dag med ändrad tid är inget nytt pass
   – ett pass som tillkommit utan att något försvunnit får en ring i Kalender: "kanske extra"
   Appen markerar aldrig något själv. Du trycker på knappen Extrapass på dagen om det stämmer. */
(function () {
  'use strict';
  var KEY = 'sf_pass_hist', FONSTER = 21 * 86400000;
  function las() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function spara(h) { try { localStorage.setItem(KEY, JSON.stringify(h)); } catch (e) {} }
  function dt(k) { var p = String(k).split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); }
  function idag() { return (typeof realToday !== 'undefined' && realToday) ? new Date(realToday.getFullYear(), realToday.getMonth(), realToday.getDate()) : new Date(new Date().setHours(0, 0, 0, 0)); }

  function nyaPass() {
    var ut = {}, i0 = idag().getTime();
    Object.keys(db.q || {}).forEach(function (k) {
      var q = db.q[k]; if (!q || q.arkiv || !q.start) return;
      if (dt(k).getTime() < i0) return;
      ut[k] = q.start + '-' + (q.end || '');
    });
    return ut;
  }

  function jamfor() {
    if (typeof schemaTackning === 'undefined' || !schemaTackning || !schemaTackning.min || !schemaTackning.max) return;
    if (typeof scheduleSource === 'undefined' || !scheduleSource) return;
    var h = las(), nu = nyaPass(), i0 = idag().getTime();
    var tackning = { min: schemaTackning.min.getTime(), max: schemaTackning.max.getTime() };
    h.tips = h.tips || {}; h.ign = h.ign || {};
    var gammal = h.snap, samma = h.kalla === scheduleSource;
    if (gammal && samma) {
      var tillkom = [], borta = [];
      Object.keys(nu).forEach(function (k) {
        var t = dt(k).getTime();
        if (!(k in gammal) && t >= (h.tack ? h.tack.min : 0) && t <= (h.tack ? h.tack.max : 0)) tillkom.push(k);
      });
      Object.keys(gammal).forEach(function (k) { if (!(k in nu) && dt(k).getTime() >= i0) borta.push(k); });
      // par ihop varje försvunnet pass med ett nytt inom tre veckor = flytt
      borta.forEach(function (b) {
        var bt = dt(b).getTime(), basta = -1, bd = Infinity;
        tillkom.forEach(function (a, i) { var d = Math.abs(dt(a).getTime() - bt); if (d <= FONSTER && d < bd) { bd = d; basta = i; } });
        if (basta >= 0) tillkom.splice(basta, 1);
        delete h.tips[b];
      });
      tillkom.forEach(function (k) {
        if (h.ign[k] || h.tips[k]) return;
        if (typeof extraPassArDet === 'function' && extraPassArDet(k)) return;
        h.tips[k] = { pass: nu[k], sett: new Date().toISOString().slice(0, 10) };
      });
    }
    // städa: tips för dagar som passerat länge sedan, eller som inte längre har pass
    Object.keys(h.tips).forEach(function (k) { if (dt(k).getTime() < i0 - 60 * 86400000 || (dt(k).getTime() >= i0 && !(k in nu))) delete h.tips[k]; });
    h.snap = nu; h.kalla = scheduleSource; h.tack = tackning;
    spara(h);
  }

  window.extraTipAr = function (k) { var h = las(); return !!(h.tips && h.tips[k]); };
  window.extraTipInte = function (k) { var h = las(); if (h.tips) delete h.tips[k]; h.ign = h.ign || {}; h.ign[k] = 1; spara(h); };
  window.extraTipRensa = function (k) { var h = las(); if (h.tips && h.tips[k]) { delete h.tips[k]; spara(h); } };
  window.extraTipLista = function () { return Object.keys(las().tips || {}); };

  if (typeof loadAllData === 'function') {
    var las0 = loadAllData;
    loadAllData = async function () {
      var r = await las0.apply(this, arguments);
      try { jamfor(); } catch (e) { console.warn('extrapass-jämförelse', e); }
      return r;
    };
  }
})();
