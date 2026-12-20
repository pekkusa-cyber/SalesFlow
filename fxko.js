/* fxko.js – skrivkö mot molnet.
   Allt som sparas i sales_data och monthly_budgets går via en kö på telefonen. Svarar inte
   molnet (inget nät, kvoten full, serverfel) ligger ändringen kvar och skickas om automatiskt
   när det går igen. Den senaste ändringen per dag/månad vinner. Vid start töms kön FÖRE
   hämtningen, och väntande ändringar läggs ovanpå det som hämtas, så inget skrivs över. */
(function () {
  'use strict';
  if (typeof sb === 'undefined' || !sb || sb.__ko) return;
  sb.__ko = true;
  var KEY = 'sf_utko', NYCKEL = { sales_data: 'date_key', monthly_budgets: 'month_key' };
  var orig = sb.from.bind(sb), tomning = null;

  function las() { try { return JSON.parse(localStorage.getItem(KEY)) || []; } catch (e) { return []; } }
  function spara(k) { try { localStorage.setItem(KEY, JSON.stringify(k)); } catch (e) {} chip(); }
  function kanOmforsokas(r) {
    if (!r || !r.error) return false;
    var s = r.status;
    return !s || s === 402 || s === 408 || s === 429 || s >= 500;
  }
  function laggTill(post) {
    var k = las().filter(function (p) { return !(p.t === post.t && p.k === post.k); });
    post.ts = Date.now(); k.push(post); spara(k);
  }

  var hamtOk = null;   // senaste hämtningen av sales_data: true = lyckades, false = molnet svarade inte
  sb.from = function (tabell) {
    var b = orig(tabell), kol = NYCKEL[tabell];
    if (tabell === 'sales_data') {
      var sel = b.select.bind(b);
      b.select = function () {
        var q = sel.apply(b, arguments), t0 = q.then.bind(q);
        q.then = function (ok, fel) { return t0(function (r) { hamtOk = !!(r && !r.error && Array.isArray(r.data)); return ok ? ok(r) : r; }, function (e) { hamtOk = false; return fel ? fel(e) : Promise.reject(e); }); };
        return q;
      };
    }
    if (!kol) return b;
    var up = b.upsert.bind(b), del = b.delete.bind(b);
    b.upsert = function (rader, opt) {
      var lista = Array.isArray(rader) ? rader : [rader];
      return Promise.resolve(up(rader, opt)).then(function (r) {
        if (kanOmforsokas(r)) lista.forEach(function (x) { if (x && x[kol] != null) laggTill({ t: tabell, o: 'upp', k: String(x[kol]), rad: x }); });
        else if (r && !r.error) lista.forEach(function (x) { if (x && x[kol] != null) tabort(tabell, String(x[kol])); });
        return r;
      }, function (e) {
        lista.forEach(function (x) { if (x && x[kol] != null) laggTill({ t: tabell, o: 'upp', k: String(x[kol]), rad: x }); });
        return { data: null, error: { message: String(e && e.message || e) }, status: 0 };
      });
    };
    b.delete = function () {
      var q = del.apply(b, arguments), eqNyckel = null;
      var eq0 = q.eq.bind(q);
      q.eq = function (c, v) {
        if (c === kol) eqNyckel = String(v);
        var q2 = eq0(c, v), then0 = q2.then.bind(q2);
        q2.then = function (ok, fel) {
          return then0(function (r) {
            if (eqNyckel != null) {
              if (kanOmforsokas(r)) laggTill({ t: tabell, o: 'bort', k: eqNyckel });
              else if (r && !r.error) tabort(tabell, eqNyckel);
            }
            return ok ? ok(r) : r;
          }, function (e) {
            if (eqNyckel != null) laggTill({ t: tabell, o: 'bort', k: eqNyckel });
            return fel ? fel(e) : Promise.reject(e);
          });
        };
        return q2;
      };
      return q;
    };
    return b;
  };
  function tabort(t, k) { var a = las(), n = a.filter(function (p) { return !(p.t === t && p.k === k); }); if (n.length !== a.length) spara(n); }

  // Tömmer kön i ordning. Stannar vid första fel som kan försökas igen.
  function tom() {
    if (tomning) return tomning;
    if (!las().length) return Promise.resolve(true);
    tomning = (async function () {
      var ok = true;
      for (var p of las()) {
        var kol = NYCKEL[p.t], r;
        // En automatisk "Åtgärd krävs" får aldrig skriva över en frånvarotyp du själv satt i molnet.
        if (p.t === 'sales_data' && p.o === 'upp' && p.rad && p.rad.is_absent === 'Åtgärd krävs') {
          try {
            var nu0 = await orig('sales_data').select('is_absent').eq('date_key', p.k).maybeSingle();
            if (nu0 && nu0.error) { ok = false; break; }
            if (nu0 && nu0.data && nu0.data.is_absent && nu0.data.is_absent !== 'Åtgärd krävs') { var q0 = las().find(function (x) { return x.t === p.t && x.k === p.k; }); if (q0 && q0.ts === p.ts) tabort(p.t, p.k); continue; }
          } catch (e) { ok = false; break; }
        }
        try {
          r = p.o === 'bort' ? await orig(p.t).delete().eq(kol, p.k) : await orig(p.t).upsert(p.rad);
        } catch (e) { ok = false; break; }
        if (kanOmforsokas(r)) { ok = false; break; }
        // Sparat, eller ett fel som aldrig blir bättre av att försöka igen – släpp posten,
        // men bara om ingen nyare ändring hunnit ersätta den under tiden.
        var nu = las().find(function (x) { return x.t === p.t && x.k === p.k; });
        if (nu && nu.ts === p.ts) tabort(p.t, p.k);
        if (r && r.error) console.warn('Kön släppte en post som molnet nekade:', p.t, p.k, r.error);
      }
      return ok;
    })().finally(function () { tomning = null; chip(); });
    return tomning;
  }
  window.sfKoTom = tom;

  // Väntande ändringar läggs ovanpå det som hämtades, så att inget skrivs över.
  function lagg() {
    las().forEach(function (p) {
      if (p.t === 'sales_data' && typeof db !== 'undefined' && db.d) {
        if (p.o === 'bort') return;
        var x = p.rad, d = db.d[p.k] || (db.d[p.k] = {});
        d.st = x.status; d.s = x.sales; d.abs = x.is_absent; d.raw = x.raw_reason || '';
        d.fk_perc = x.fk_perc; d.abs_hours = x.abs_hours;
        if (x.eval_data) { d.eval = x.eval_data; d.has_eval_saved = true; }
      } else if (p.t === 'monthly_budgets' && typeof savedBudgets !== 'undefined') {
        if (p.o === 'bort') delete savedBudgets[p.k]; else savedBudgets[p.k] = Number(p.rad.budget) || 0;
      }
    });
  }
  if (typeof loadAllData === 'function') {
    var las0 = loadAllData;
    loadAllData = async function () {
      try { await Promise.race([tom(), new Promise(function (r) { setTimeout(r, 4000); })]); } catch (e) {}
      hamtOk = null;
      var res = await las0.apply(this, arguments);
      // Hämtades historiken sparas en kopia. Svarade molnet inte används kopian i stället för
      // att historiken försvinner ur appen tills molnet är tillbaka.
      try {
        if (hamtOk === true) localStorage.setItem('sf_dagcache', JSON.stringify(db.d));
        else if (hamtOk === false) {
          var kopia = JSON.parse(localStorage.getItem('sf_dagcache') || 'null');
          if (kopia) { Object.keys(kopia).forEach(function (k) { if (!db.d[k] || Object.keys(db.d).length < 30) db.d[k] = Object.assign({}, kopia[k], db.d[k] || {}); }); window.sfOffline = true; }
        } else window.sfOffline = false;
        if (hamtOk === true) window.sfOffline = false;
      } catch (e) {}
      try { lagg(); } catch (e) {}
      return res;
    };
  }

  // Liten diskret markering när något väntar. Tryck för att försöka direkt.
  var el = null;
  function chip() {
    var n = las().length;
    if (!n) { if (el) el.style.display = 'none'; return; }
    if (!el) {
      el = document.createElement('button'); el.id = 'sf-ko-chip'; el.type = 'button';
      el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(var(--nav-h,64px) + 10px + env(safe-area-inset-bottom,0px));z-index:60;padding:6px 12px;border-radius:999px;border:1px solid rgba(168,130,58,.5);background:rgba(20,18,14,.88);color:#e8d9b0;font:600 11px/1 system-ui,sans-serif;letter-spacing:.02em;backdrop-filter:blur(8px);';
      el.onclick = function () { tom().then(function (ok) { if (ok && typeof showToast === 'function') showToast('✅', 'Allt är sparat i molnet', 2500); }); };
      document.body.appendChild(el);
    }
    el.textContent = n + (n === 1 ? ' ändring väntar på molnet' : ' ändringar väntar på molnet');
    el.style.display = '';
  }

  window.addEventListener('online', tom);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tom(); });
  setInterval(tom, 30000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', chip); else chip();
  tom();
})();
