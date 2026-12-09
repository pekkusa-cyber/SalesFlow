/* ============================================================
   SalesFlow — UTBETALNINGAR FRÅN FÖRSÄKRINGSKASSAN
   Belopp du får från FK är redan skattade. Du skriver in dem för månaden i Lön-fliken, och de
   läggs till som egen inkomst bredvid lönen så att du ser vad som betalas ut totalt.
   Sparas per månad i lonMonthly[månad].fkUtb (molnet) och påverkar inga lönesiffror.
   ============================================================ */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const ic = n => `<span class="material-symbols-rounded">${n}</span>`;
  const kr = n => Math.round(n).toLocaleString('sv-SE');
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAN = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  const siffra = v => { const n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : 0; };
  let el = null, sparaTimer = null;

  const nyckel = () => (typeof lonViewDate !== 'undefined' && lonViewDate) ? `${lonViewDate.getFullYear()}-${lonViewDate.getMonth() + 1}` : null;
  const lista = k => { const m = lonMonthly[k] || {}; return Array.isArray(m.fkUtb) ? m.fkUtb : []; };
  const summa = k => lista(k).reduce((a, x) => a + (+x.b || 0), 0);
  const nettoNu = () => { const t = ($('lon-net') || {}).innerText || ''; return parseInt(t.replace(/[^\d]/g, ''), 10) || 0; };
  function spara(k, L) {
    lonMonthly[k] = lonMonthly[k] || {}; lonMonthly[k].fkUtb = L;
    clearTimeout(sparaTimer); sparaTimer = setTimeout(() => { try { lonSaveMonthly(); } catch (e) {} }, 400);
  }

  // Lön-sidan ska rymmas utan scroll: tätare steg för steg tills allt får plats ovanför menyn
  function passa() {
    const sh = $('sheet-lon'), c = sh && sh.querySelector('.lon-sheet-content'); if (!c || !c.clientHeight) return;
    sh.classList.remove('kompakt', 'kompakt2');
    const over = () => c.scrollHeight > c.clientHeight + 1;
    if (over()) sh.classList.add('kompakt');
    if (over()) sh.classList.add('kompakt2');
  }
  window.lonPassa = passa;
  // Vakt: Lön-sidan mäts om vid alla tillfällen då måtten kan ha ändrats (flikbyte, appen kommer tillbaka, typsnitt laddas klart,
  // skärmen ändrar storlek). Annars kan en mätning från ett ofärdigt läge ligga kvar och klippa tilarna längst ner.
  const vakt = () => { clearTimeout(vakt.t); vakt.t = setTimeout(passa, 120); };
  document.addEventListener('visibilitychange', vakt); window.addEventListener('pageshow', vakt); window.addEventListener('focus', vakt);
  try { document.fonts && document.fonts.ready.then(vakt); document.fonts && document.fonts.addEventListener && document.fonts.addEventListener('loadingdone', vakt); } catch (e) {}
  window.addEventListener('load', () => {
    const sh = $('sheet-lon'); if (!sh) return;
    try { if (window.ResizeObserver) { const ro = new ResizeObserver(vakt); ['.lon-result-card', '.lon-under', '.lon-sheet-content'].forEach(q => { const e = sh.querySelector(q); e && ro.observe(e); }); ro.observe(sh); } } catch (e) {}
    try { new MutationObserver(vakt).observe(sh, { attributes: true, attributeFilter: ['class'] }); } catch (e) {}
    try { const nav = $('fx-nav'); nav && new MutationObserver(vakt).observe(nav, { attributes: true, attributeFilter: ['class'], subtree: true }); } catch (e) {}
  });
  setInterval(() => {   // sista skyddsnätet: klipps innehållet trots allt mäts det om
    const sh = $('sheet-lon'), c = sh && sh.querySelector('.lon-sheet-content'); if (!c || !sh.offsetParent || document.hidden) return;
    if (c.scrollHeight > c.clientHeight + 1 && !sh.classList.contains('kompakt2')) passa();
    else if (c.scrollHeight > c.clientHeight + 1) { const t = sh.querySelector('.lon-under'); if (t && t.getBoundingClientRect().bottom > c.getBoundingClientRect().bottom + 1) passa(); }
  }, 1500);
  window.addEventListener('resize', () => { clearTimeout(passa.t); passa.t = setTimeout(passa, 150); });

  // ---------- raden i Lön-fliken ----------
  window.fkUtbRita = function (netto) {
    const k = nyckel(); if (!k || !$('lon-fk-row')) return;
    const L = lista(k).filter(x => +x.b > 0), s = summa(k), tot = $('lon-tot-row');
    $('lon-fk-row').classList.toggle('har', s > 0);
    $('lon-fk-out').textContent = s > 0 ? '+' + kr(s) + ' kr' : 'Lägg in';
    $('lon-fk-sub').textContent = s > 0 ? (L.length === 1 ? (L[0].t || 'redan skattat') : `${L.length} utbetalningar, redan skattade`) : 'belopp du får, redan skattade';
    if (tot) { tot.hidden = !(s > 0); if (s > 0) $('lon-tot-out').textContent = kr((netto == null ? nettoNu() : netto) + s) + ' kr'; }
    passa(); requestAnimationFrame(passa); setTimeout(passa, 400);
  };

  // ---------- editorn ----------
  function radHtml(x, i) {
    return `<div class="fu-r" data-i="${i}"><label class="fu-b"><input type="text" inputmode="numeric" data-f="b" value="${+x.b ? kr(x.b) : ''}" placeholder="11 130" aria-label="Belopp efter skatt"><em>kr</em></label>
      <input class="fu-t" type="text" data-f="t" value="${esc(x.t || '')}" placeholder="Vad? t.ex. VAB Belma" aria-label="Beskrivning"><button type="button" class="fu-x" data-a="del" aria-label="Ta bort">${ic('close')}</button></div>`;
  }
  function summering() {
    const k = nyckel(), s = summa(k), n = nettoNu(), e = $('fu-sum'); if (!e) return;
    e.innerHTML = `<div><span>Från FK</span><b>${kr(s)} kr</b></div><div><span>Lön efter skatt</span><b>${kr(n)} kr</b></div><div class="t"><span>Totalt utbetalt</span><b>${kr(n + s)} kr</b></div>`;
    window.fkUtbRita(n);
  }
  function ritaEd() {
    const k = nyckel(), L = lista(k), mo = lonViewDate.getMonth() + 1, y = lonViewDate.getFullYear();
    if (!L.length) { L.push({ b: 0, t: '' }); spara(k, L); }
    el.innerHTML = `<div class="fx-panel fu-panel"><div class="fx-grab"></div>
      <div class="fx-ph"><b>Från Försäkringskassan</b></div>
      <p class="fu-s">Utbetalas i ${MAN[mo % 12]} ${mo === 12 ? y + 1 : y}. Skriv beloppet efter skatt. Det läggs till som egen inkomst och ändrar inte lönen.</p>
      <div class="fu-lista">${L.map(radHtml).join('')}</div>
      <button type="button" class="fu-add" data-a="add">${ic('add')}Lägg till utbetalning</button>
      <div class="fu-sum" id="fu-sum"></div>
      <div class="fu-kn"><button type="button" class="pri" data-a="klar">Klar</button></div></div>`;
    summering();
  }
  function stang() {
    if (!el) return; const k = nyckel();
    if (k) { const L = lista(k).filter(x => (+x.b || 0) !== 0 || (x.t || '').trim()); spara(k, L); }
    el.classList.remove('open'); window.fkUtbRita();
  }
  window.fkUtbOppna = function () {
    if (!nyckel()) return;
    if (!el) {
      el = document.createElement('div'); el.id = 'fk-utb'; el.className = 'fx-sheet'; document.body.appendChild(el);
      el.addEventListener('click', e => {
        if (e.target === el) return stang();
        const b = e.target.closest('[data-a]'); if (!b) return; const k = nyckel(), L = lista(k), a = b.dataset.a;
        if (a === 'klar') return stang();
        if (a === 'add') { L.push({ b: 0, t: '' }); spara(k, L); ritaEd(); const r = el.querySelectorAll('.fu-r'); const f = r[r.length - 1].querySelector('input'); f && f.focus(); }
        else if (a === 'del') { const i = +b.closest('.fu-r').dataset.i; L.splice(i, 1); spara(k, L); ritaEd(); }
      });
      el.addEventListener('input', e => {
        const t = e.target, r = t.closest && t.closest('.fu-r'); if (!r) return; const k = nyckel(), L = lista(k), x = L[+r.dataset.i]; if (!x) return;
        if (t.dataset.f === 'b') x.b = siffra(t.value); else x.t = t.value;
        spara(k, L); summering();
      });
      el.addEventListener('focusout', e => { const t = e.target; if (t.dataset && t.dataset.f === 'b') { const v = siffra(t.value); t.value = v ? kr(v) : ''; } });
    }
    ritaEd(); requestAnimationFrame(() => el.classList.add('open'));
  };
})();
