/* ============================================================
   SalesFlow — LÖNEKALKYL
   Lön-fliken är facit. Kalkylen är en uppskattning: utgå från appens egen beräkning
   för månaden (månadslön, OB, frånvaro, skatt) och lägg till det du vill testa:
   en annan försäljning eller bonusnivå, extra pass, extra frånvaro, valfritt belopp.
   Skatten räknas om på mellanskillnaden med samma skattetabell som Lön-fliken.
   ============================================================ */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const ic = n => `<span class="material-symbols-rounded">${n}</span>`;
  const kr = n => Math.round(n).toLocaleString('sv-SE');
  const esc = t => String(t == null ? '' : t).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const MAN = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
  const LAGR = 'sf_kalk_v2';
  let y = 0, mo = 0, S = null, el = null;

  // ---------- sparat läge per månad ----------
  function lasAlla() { try { return JSON.parse(localStorage.getItem(LAGR) || '{}'); } catch (e) { return {}; } }
  const nyckel = () => `${y}-${mo}`;
  function nytt() { return { salj: 'prognos', saljEget: 0, bonus: 'auto', pct: 12, bonusEget: 0, pass: [], franv: 0, annat: 0, rakna: true, avdrag: null }; }
  function ladda() { const a = lasAlla()[nyckel()]; S = Object.assign(nytt(), a || {});
    if (S.annat < 0) S.minus = true;
    if (typeof S.bonus === 'number') { S.pct = S.bonus; S.bonus = 'pct'; }
    if (S.salj === 'eget' && !S.saljEget) S.salj = 'hittills'; }   // tomt eget belopp gav 0 kr i beräkningen   // äldre sparat läge: siffra = procent
  function spara() { try { const a = lasAlla(); a[nyckel()] = S; localStorage.setItem(LAGR, JSON.stringify(a)); } catch (e) {} }

  // ---------- grunddata från appen ----------
  const tal = id => { const t = ($(id) || {}).innerText || ''; const v = parseFloat(t.replace(/[^\d,.\-−]/g, '').replace('−', '-').replace(',', '.')); return isFinite(v) ? v : 0; };
  // Siffrorna läses ur Lön-flikens fält, som visar EN månad i taget. Startsidan ställer tillbaka den månaden i bakgrunden,
  // och då räknade kalkylen december ovanpå novembers lönespec. Månaden säkras därför före varje läsning.
  function sakraManad() {
    if (lonViewDate && lonViewDate.getFullYear() === y && lonViewDate.getMonth() === mo - 1) return;
    lonViewDate = new Date(y, mo - 1, 1); lonFillFields(); lonRecalc();
  }
  function bas() {
    sakraManad();
    const m = window.fxManadFor ? fxManadFor(y, mo) : { prognos: 0, salt: 0, avg: 0, rW: 0, steg: [] };
    const spec = (lonMonthly[`${y}-${mo}`] || {}).cal_lonespec, facit = !!spec;
    // specens bonus kan innehålla en rättning för månaden före; den ska ligga kvar när månadens egen bonus byts ut
    const bonus = spec && +spec.bonus_manad > 0 ? +spec.bonus_manad : Math.abs(tal('lon-bonus-out'));
    // timmar per pass i månaden, för att kunna uppskatta försäljning per timme
    let tim = 0, n = 0; const dim = new Date(y, mo, 0).getDate();
    for (let d = 1; d <= dim; d++) { const q = db.q[`${y}-${mo}-${d}`]; if (q && q.work_h > 3) { tim += q.work_h; n++; } }
    const passTim = n ? tim / n : 9;
    return { m, facit, salt: getMonthlySales(y, mo) || 0, brutto: Math.abs(tal('lon-gross')), netto: tal('lon-net'), skatt: Math.abs(tal('lon-tax')), bonus, franvKr: Math.abs(tal('lon-franvaro-out')), franv: getMonthAbsenceBreakdown(y, mo), passTim, H: lonTimpris(),
      dagsats: Math.round(lonDagsats((lonCfg && lonCfg.manadslon) || 0) * 100) / 100 * ((lonCfg && lonCfg.franvCorr) || 1) };
  }

  // ---------- OB för ett extra pass, samma fönster och helgdagar som Lön-fliken ----------
  function obFor(p) {
    const W = (lonCfg.obWindows || {}), hol = lonHolidays(+p.d.slice(0, 4));
    const pd = p.d.split('-'), dt = new Date(+pd[0], +pd[1] - 1, +pd[2]), k = `${+pd[0]}-${+pd[1]}-${+pd[2]}`;
    const ds = lonMinutes(p.s); let de = lonMinutes(p.e); if (de <= ds) de = 1440;
    const wins = hol.has(k) ? W.red : dt.getDay() === 0 ? W.sun : dt.getDay() === 6 ? W.sat : W.weekday;
    let o50 = 0, o100 = 0;
    (wins || []).forEach(w => { const h = lonOverlap(ds, de, lonMinutes(w.from), w.to === '24:00' ? 1440 : lonMinutes(w.to)) / 60; if (h > 0) { if (w.bucket === 100) o100 += h; else o50 += h; } });
    const c = lonCfg.obCorr || { ob50: 1, ob100: 1 };
    return { o50: o50 * (c.ob50 || 1), o100: o100 * (c.ob100 || 1), tim: (de - ds) / 60 };
  }

  // ---------- själva uträkningen ----------
  function rakna() {
    const B = bas(), M = B.m, ut = {};
    const tiers = lonAdjustedTiers(y, mo).tiers.filter(t => +t.min > 0).sort((a, b) => a.min - b.min);
    const avdPct = S.avdrag == null ? (lonAvdrag || 0) : S.avdrag, avdrag = avdPct / 100;
    // extra pass
    ut.pass = S.pass.map(p => { const o = obFor(p), perTim = M.avg > 0 ? M.avg / B.passTim : 0;
      const sales = p.sales != null && p.sales !== '' ? +p.sales : Math.round(o.tim * perTim / 100) * 100;
      return { p, o, tim: o.tim, obKr: (o.o50 * 0.5 + o.o100) * B.H, timKr: p.timlon ? o.tim * B.H : 0, sales }; });
    const passSales = S.rakna ? ut.pass.reduce((a, r) => a + r.sales, 0) : 0;
    const franvSales = S.franv * (M.avg || 0);
    const grund = S.salj === 'hittills' ? B.salt : S.salj === 'eget' ? (+S.saljEget || 0) : Math.round((M.prognos || B.salt) / 100) * 100;
    ut.grund = grund; ut.passSales = passSales; ut.franvSales = franvSales;
    ut.rakSales = Math.max(0, grund + passSales - franvSales);
    // Försäljning och procent väljs var för sig. Procenten läggs alltid på försäljningen i beräkningen,
    // oavsett trappan. Trappan i Lön-fliken används bara för "Enligt trappan" och som jämförelse.
    ut.sales = ut.rakSales;
    let tpct = 0; tiers.forEach(t => { if (ut.sales >= t.min) tpct = +t.pct || 0; });
    ut.trappPct = tpct; ut.trappBonus = ut.sales * tpct / 100 * (1 - avdrag);
    const pct = S.bonus === 'pct' ? Math.max(0, +S.pct || 0) : tpct;
    ut.tiers = tiers; ut.pct = pct;
    const nasta = tiers.find(t => ut.sales < t.min) || null; ut.nasta = nasta;
    ut.bonus = S.bonus === 'eget' ? (+S.bonusEget || 0) : ut.sales * pct / 100 * (1 - avdrag);
    // summor
    ut.obKr = ut.pass.reduce((a, r) => a + r.obKr, 0); ut.timKr = ut.pass.reduce((a, r) => a + r.timKr, 0);
    ut.franvKr = S.franv * B.dagsats;
    ut.annat = +S.annat || 0;
    ut.dBonus = ut.bonus - B.bonus;
    ut.dBrutto = ut.dBonus + ut.obKr + ut.timKr - ut.franvKr + ut.annat;
    ut.brutto = B.brutto + ut.dBrutto;
    ut.skatt = Math.max(0, B.skatt + lonTax(ut.brutto) - lonTax(B.brutto));
    ut.netto = ut.brutto - ut.skatt;
    ut.dNetto = ut.netto - B.netto;
    ut.B = B; ut.avdrag = avdPct;
    return ut;
  }

  // ---------- visning ----------
  const fm = n => (n >= 0 ? '+' : '−') + kr(Math.abs(n));
  const fp = n => String(Math.round(+n * 100) / 100).replace('.', ',');
  function resHtml(u) {
    const B = u.B, rader = [];
    rader.push(['Brutto', kr(u.brutto) + ' kr', '']);
    rader.push(['Bonus', kr(u.bonus) + ' kr', `<small>${S.bonus === 'eget' ? 'eget belopp' : u.pct ? (fp(u.pct) + ' % av ' + kr(u.sales) + ' kr') + (u.avdrag ? ' − ' + u.avdrag + ' %' : '') : (S.bonus === 'pct' ? '0 %' : 'under första nivån')}</small>`, 'g']);
    if (B.franvKr) { const F = B.franv, dagar = F.wholeDays, tim = F.hours; rader.push(['Frånvaro i appen', '−' + kr(B.franvKr) + ' kr', `<small>${dagar} ${dagar === 1 ? 'dag' : 'dagar'}${tim ? ' + ' + String(tim).replace('.', ',') + ' tim' : ''} · ingår i bruttot</small>`, 'b']); }
    if (u.obKr) rader.push(['OB på extra pass', '+' + kr(u.obKr) + ' kr', '', 'g']);
    if (u.timKr) rader.push(['Timlön extra pass', '+' + kr(u.timKr) + ' kr', '', 'g']);
    if (u.franvKr) rader.push(['Extra frånvaro (utöver appen)', '−' + kr(u.franvKr) + ' kr', `<small>${S.franv} ${S.franv === 1 ? 'dag' : 'dagar'}</small>`, 'b']);
    if (u.annat) rader.push(['Eget belopp', fm(u.annat) + ' kr', '', u.annat < 0 ? 'b' : 'g']);
    rader.push(['Skatt', '−' + kr(u.skatt) + ' kr', '', '']);
    return `<div class="kk-net"><span class="kk-ey">Uppskattad lön efter skatt</span><b>${kr(u.netto)}<small>kr</small></b>
      <span class="kk-d ${u.dNetto >= 0 ? 'ok' : 'bad'}">${(t => Math.abs(u.dNetto) < 3 ? 'Samma som ' + t.toLowerCase() : `${t}: ${kr(B.netto)} kr`)(B.facit ? 'Enligt lönespecen' : 'Med försäljningen hittills')}</span></div>
      <div class="kk-rows">${rader.map(r => `<div class="kk-r ${r[3] || ''}"><span>${r[0]}${r[2] || ''}</span><b>${r[1]}</b></div>`).join('')}</div>`;
  }
  function hintHtml(u) {
    const M = u.B.m, h = [];
    if (S.bonus === 'pct') {
      h.push(`Du räknar <b>${fp(u.pct)} %</b> på <b>${kr(u.sales)} kr</b>. Trappan i Lön-fliken ger på samma belopp <b>${u.trappPct} %</b>, alltså <b>${kr(u.trappBonus)} kr</b>.`);
      const t = u.tiers.find(x => +x.pct === +u.pct);
      if (t && u.sales < t.min) h.push(`För ${t.pct} % krävs normalt <b>${kr(t.min)} kr</b>, alltså <b>${kr(t.min - u.sales)} kr</b> mer.`);
    }
    else if (S.bonus === 'auto' && u.nasta) { const kvar = Math.max(0, u.nasta.min - u.sales); 
      // dagens pass är inte kvar om du redan registrerat försäljning på det
      const idagSalt = M.idagPass && ((db.d[`${y}-${mo}-${realToday.getDate()}`] || {}).s || 0) > 0, pk = M.rW - (idagSalt ? 1 : 0), perPass = pk > 0 ? kvar / pk : null;
      h.push(`<b>${kr(kvar)} kr</b> kvar till <b>${u.nasta.pct} %</b> bonus${perPass ? `, ca <b>${kr(perPass)} kr</b> per återstående pass (${pk} st)` : ''}.`);
      const tillBonus = (u.nasta.min * u.nasta.pct / 100 - u.sales * u.pct / 100) * (1 - u.avdrag / 100);
      h.push(`Skillnaden i bonus om du når dit: ca <b>+${kr(tillBonus)} kr</b> brutto.`); }
    else if (S.bonus === 'auto' && u.pct) h.push('Du är på högsta bonusnivån.');
    const utan = u.B.franv.items.filter(i => i.reason === 'Åtgärd krävs').map(i => i.d);
    if (utan.length) h.push(`Frånvaron den <b>${utan.join(', ')} ${MAN[mo - 1]}</b> saknar typ och är inte avdragen än. Välj typ i Frånvaro så räknas den med.`);
    if (u.B.facit) h.push('Månaden har lönespec. Kalkylen utgår från specens siffror.');
    return h.length ? `<div class="kk-hint">${h.map(t => `<p>${t}</p>`).join('')}</div>` : '';
  }
  function ritaRes() {
    if (!el) return; const u = rakna();
    const r = el.querySelector('#kk-res'); if (r) r.innerHTML = resHtml(u);
    const h = el.querySelector('#kk-hint'); if (h) h.innerHTML = hintHtml(u);
    const f = el.querySelector('#kk-foot'); if (f) f.innerHTML = `<span>Uppskattad lön</span><b>${kr(u.netto)} kr</b>`;
    const sv = el.querySelector('#kk-saljtot'); if (sv) sv.innerHTML = `Försäljning i beräkningen <b>${kr(u.sales)} kr</b>${u.passSales || u.franvSales ? `<small>${kr(u.grund)}${u.passSales ? ' + ' + kr(u.passSales) + ' extra pass' : ''}${u.franvSales ? ' − ' + kr(u.franvSales) + ' frånvaro' : ''}</small>` : ''}`;
    const nt = el.querySelector('#kk-nivatext'); if (nt) nt.textContent = S.bonus === 'auto' ? 'Procenten följer trappan i Lön-fliken på försäljningen ovan.' : S.bonus === 'eget' ? 'Du anger bonusen själv.' : 'Procenten läggs på försäljningen ovan, oavsett trappan.';
    el.querySelectorAll('.kk-pcts button').forEach(b => { const v = b.dataset.v;
      const on = v === 'auto' ? S.bonus === 'auto' : v === 'eget' ? S.bonus === 'eget' : v === 'annan' ? (S.bonus === 'pct' && !u.tiers.some(t => +t.pct === +S.pct)) : (S.bonus === 'pct' && +S.pct === +v);
      b.classList.toggle('on', on); });
  }
  function ritaAlt() {
    const u = rakna(), B = u.B, M = B.m;
    const dim = new Date(y, mo, 0).getDate(), mm = String(mo).padStart(2, '0');
    const forsta = (y === realToday.getFullYear() && mo === realToday.getMonth() + 1) ? Math.min(dim, realToday.getDate() + 1) : 1;
    const standard = `${y}-${mm}-${String(forsta).padStart(2, '0')}`;
    const lan = S.salj === 'eget', tecken = S.minus ? -1 : 1;
    el.innerHTML = `<div class="kk-top"><button type="button" class="kk-ib" data-a="x" aria-label="Tillbaka">${ic('chevron_left')}</button>
        <div class="kk-ttl"><small>Uppskattning · inte facit</small><b>Lönekalkyl</b></div>
        <div class="kk-mon"><button type="button" class="kk-ib" data-a="mm" data-v="-1" aria-label="Förra månaden">${ic('chevron_left')}</button><button type="button" class="kk-ib" data-a="mm" data-v="1" aria-label="Nästa månad">${ic('chevron_right')}</button></div></div>
      <div class="kk-scroll">
        <p class="kk-mlbl">Intjänat i ${MAN[mo - 1]} · utbetalas ${MAN[mo % 12]} ${mo === 12 ? y + 1 : y}</p>
        <div id="kk-res" class="kk-res"></div>
        <div id="kk-hint"></div>

        <p class="sa-lbl">Försäljning i månaden</p>
        <div class="sa-grp utan-ic kk-grp">
          <div class="kk-chips" id="kk-saljchips">
            <button type="button" class="${S.salj === 'hittills' ? 'on' : ''}" data-a="salj" data-v="hittills">Hittills · ${kr(B.salt)}</button>
            <button type="button" class="${S.salj === 'prognos' ? 'on' : ''}" data-a="salj" data-v="prognos">Prognos · ${kr((M.prognos || 0) / 100 * 100)}</button>
            <button type="button" class="${S.salj === 'eget' ? 'on' : ''}" data-a="salj" data-v="eget">Eget</button>
          </div>
          <div class="kk-fall ${lan ? '' : 'dold'}" id="kk-saljfalt"><label>Total försäljning<input id="kk-saljinp" type="text" inputmode="numeric" value="${S.saljEget ? kr(S.saljEget) : ''}"><em>kr</em></label></div>
          <div class="kk-nivaer"><span class="kk-mini">Sätt försäljningen till</span>${u.tiers.map(t => `<button type="button" data-a="grans" data-v="${t.min}">${kr(t.min)} <small>gräns ${t.pct} %</small></button>`).join('')}</div>
          <p class="kk-sum" id="kk-saljtot"></p>
        </div>

        <p class="sa-lbl">Bonusnivå</p>
        <div class="sa-grp utan-ic kk-grp">
          <div class="kk-chips kk-pcts">
            <button type="button" data-a="bonus" data-v="auto">Enligt trappan</button>
            ${u.tiers.map(t => `<button type="button" data-a="bonus" data-v="${t.pct}">${t.pct} %</button>`).join('')}
            <button type="button" data-a="bonus" data-v="annan">Annan %</button>
            <button type="button" data-a="bonus" data-v="eget">Eget belopp</button>
          </div>
          <div class="kk-fall ${S.bonus === 'pct' ? '' : 'dold'}" id="kk-pctfalt"><label>Procent på försäljningen<input id="kk-pctinp" type="text" inputmode="decimal" value="${fp(S.pct)}"><em>%</em></label></div>
          <p class="kk-not" id="kk-nivatext"></p>
          <div class="kk-fall ${S.bonus === 'eget' ? '' : 'dold'}" id="kk-bonusfalt"><label>Bonus brutto<input id="kk-bonusinp" type="text" inputmode="numeric" value="${S.bonusEget ? kr(S.bonusEget) : ''}" placeholder="21 000"><em>kr</em></label></div>
          <span class="kk-mini kk-avd">Avdrag på bonusen</span>
          <div class="kk-chips">${[0, 10, 20, 30].map(v => `<button type="button" class="${u.avdrag === v ? 'on' : ''}" data-a="avdrag" data-v="${v}">${v ? '−' + v + ' %' : 'Inget'}</button>`).join('')}</div>
          <p class="kk-not">I Lön-fliken står avdraget för ${MAN[mo - 1]} på ${lonAvdrag ? lonAvdrag + ' %' : '0 %'}. Valet här ändrar bara kalkylen.</p>
        </div>

        <p class="sa-lbl">Extra pass</p>
        <div class="sa-grp utan-ic kk-grp">
          ${S.pass.map((p, i) => { const r = u.pass[i]; return `<div class="kk-pass"><div class="l"><b>${esc(fmtDatum(p.d))} ${esc(p.s)}–${esc(p.e)}</b><small>${r.tim.toFixed(1).replace('.', ',')} tim · OB ${kr(r.obKr)} kr${r.timKr ? ' · timlön ' + kr(r.timKr) + ' kr' : ''}</small>
              <label class="kk-sel">Förväntad försäljning<input type="text" inputmode="numeric" data-a="passsal" data-i="${i}" value="${kr(r.sales)}"><em>kr</em></label>
              <label class="kk-tg"><input type="checkbox" data-a="timlon" data-i="${i}" ${p.timlon ? 'checked' : ''}><span>Betalas med timlön (${kr(B.H)} kr/tim)</span></label></div>
            <button type="button" class="kk-x" data-a="tabort" data-i="${i}" aria-label="Ta bort passet">${ic('close')}</button></div>`; }).join('')}
          <div class="kk-ny"><div class="kk-nyrad">
            <label class="kk-f d"><span>Datum</span><input type="date" id="kk-d" value="${standard}" min="${y}-${mm}-01" max="${y}-${mm}-${String(dim).padStart(2, '0')}"></label>
            <label class="kk-f"><span>Start</span><input type="time" id="kk-s" value="09:45"></label>
            <label class="kk-f"><span>Slut</span><input type="time" id="kk-e" value="19:30"></label></div>
            <button type="button" class="kk-add" data-a="laggtill">${ic('add')}Lägg till pass</button></div>
          ${S.pass.length ? `<label class="kk-tg kk-rad"><input type="checkbox" data-a="rakna" ${S.rakna ? 'checked' : ''}><span>Räkna med försäljning på extra pass i bonusen</span></label>` : ''}
        </div>

        <p class="sa-lbl">Extra frånvaro och annat</p>
        <div class="sa-grp utan-ic kk-grp">
          <div class="kk-steg"><span>Extra frånvarodagar<small>Utöver frånvaron som redan finns i appen. Dagsavdrag ${kr(B.dagsats)} kr, och försäljning ${kr(M.avg || 0)} kr per dag uteblir</small></span>
            <div class="st"><button type="button" data-a="franv" data-v="-1" aria-label="Färre">−</button><b>${S.franv}</b><button type="button" data-a="franv" data-v="1" aria-label="Fler">+</button></div></div>
          <span class="kk-mini kk-avd">Eget belopp (brutto)</span>
          <div class="kk-chips"><button type="button" class="${tecken > 0 ? 'on' : ''}" data-a="tecken" data-v="1">+ Tillägg</button><button type="button" class="${tecken < 0 ? 'on' : ''}" data-a="tecken" data-v="-1">− Avdrag</button></div>
          <div class="kk-fall"><label>${tecken < 0 ? 'Dras av' : 'Läggs till'}<input id="kk-annat" type="text" inputmode="numeric" value="${S.annat ? kr(Math.abs(S.annat)) : ''}" placeholder="2 000"><em>kr</em></label></div>
        </div>
        <button type="button" class="kk-reset" data-a="nollstall">Nollställ kalkylen</button>
        <p class="kk-not kk-slut">Grundlön, OB på ordinarie pass och frånvaro i schemat kommer från appens beräkning av månaden. Skatten räknas om på mellanskillnaden. Allt du lägger in här sparas bara i kalkylen och ändrar inte Lön-fliken.</p>
      </div>
      <div class="kk-foot" id="kk-foot"></div>`;
    ritaRes();
  }
  const fmtDatum = d => { const p = d.split('-'); return `${['sön', 'mån', 'tis', 'ons', 'tor', 'fre', 'lör'][new Date(+p[0], +p[1] - 1, +p[2]).getDay()]} ${+p[2]} ${MAN[+p[1] - 1].slice(0, 3)}`; };
  const siffra = v => { const n = parseFloat(String(v).replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : 0; };

  // ---------- händelser ----------
  function klick(e) {
    const b = e.target.closest('[data-a]'); if (!b) return; const a = b.dataset.a, v = b.dataset.v;
    if (b.tagName === 'INPUT') return;
    if (a === 'x') return stang();
    if (a === 'mm') { const d = new Date(y, mo - 1 + (+v), 1), max = new Date(realToday.getFullYear(), realToday.getMonth(), 1), min = new Date(realToday.getFullYear(), realToday.getMonth() - 11, 1);
      if (d > max || d < min) return; if (typeof lonNavMonth === 'function') lonNavMonth(+v); y = d.getFullYear(); mo = d.getMonth() + 1; ladda(); return ritaAlt(); }
    if (a === 'salj') { if (v === 'eget' && !S.saljEget) S.saljEget = Math.round(rakna().grund); S.salj = v; }
    else if (a === 'grans') { const r0 = rakna(); S.salj = 'eget'; S.saljEget = Math.max(0, +v - (r0.passSales - r0.franvSales)); }
    else if (a === 'bonus') { if (v === 'auto' || v === 'eget') S.bonus = v; else { S.bonus = 'pct'; if (v !== 'annan') S.pct = +v; else if (rakna().tiers.some(t => +t.pct === +S.pct)) S.pct = 11; } }
    else if (a === 'laggtill') { const d = $('kk-d').value, s = $('kk-s').value, e2 = $('kk-e').value; if (!d || !s || !e2) return; S.pass.push({ d, s, e: e2, timlon: true, sales: null }); }
    else if (a === 'tabort') { S.pass.splice(+b.dataset.i, 1); }
    else if (a === 'franv') { S.franv = Math.max(0, Math.min(15, S.franv + (+v))); }
    else if (a === 'avdrag') { S.avdrag = +v; }
    else if (a === 'tecken') { S.minus = +v < 0; S.annat = Math.abs(S.annat) * (S.minus ? -1 : 1); }
    else if (a === 'nollstall') { S = nytt(); }
    else return;
    spara(); ritaAlt();
  }
  function andra(e) {
    const t = e.target, a = t.dataset && t.dataset.a;
    if (t.id === 'kk-saljinp') { S.saljEget = siffra(t.value); }
    else if (t.id === 'kk-bonusinp') { S.bonusEget = siffra(t.value); }
    else if (t.id === 'kk-pctinp') { S.pct = siffra(t.value); }
    else if (t.id === 'kk-annat') { S.annat = Math.abs(siffra(t.value)) * (S.minus ? -1 : 1); }
    else if (a === 'passsal') { S.pass[+t.dataset.i].sales = siffra(t.value); }
    else if (a === 'timlon') { S.pass[+t.dataset.i].timlon = t.checked; spara(); return ritaAlt(); }
    else if (a === 'rakna') { S.rakna = t.checked; spara(); return ritaAlt(); }
    else return;
    spara(); ritaRes();
  }
  function oppna() {
    if (!el) { el = document.createElement('div'); el.id = 'fx-kalk'; document.body.appendChild(el); el.addEventListener('click', klick); el.addEventListener('input', andra); el.addEventListener('change', andra); }
    if (!lonViewDate) { try { const n = document.querySelector('#fx-nav [data-n=lon]'); n && n.click(); } catch (e) {} }
    // Kalkylen öppnas alltid på månaden som ännu inte är betald: innevarande månad, eller förra månaden
    // tills dess lönespec är inläst. Lön-fliken följer med så att grunddatan hör till samma månad.
    const nu = new Date(realToday.getFullYear(), realToday.getMonth(), 1), fg = new Date(nu.getFullYear(), nu.getMonth() - 1, 1);
    const harSpec = !!((lonMonthly[`${fg.getFullYear()}-${fg.getMonth() + 1}`] || {}).cal_lonespec);
    const mal = harSpec ? nu : fg, v = lonViewDate || fg;
    const diff = (mal.getFullYear() - v.getFullYear()) * 12 + (mal.getMonth() - v.getMonth());
    if (diff && typeof lonNavMonth === 'function') lonNavMonth(diff);
    const d = lonViewDate || mal;
    y = d.getFullYear(); mo = d.getMonth() + 1; ladda(); ritaAlt();
    el.classList.add('open'); document.body.classList.add('kk-oppen');
    try { sfPushHist && sfPushHist(); } catch (e) {}
  }
  function stang() { if (el) el.classList.remove('open'); document.body.classList.remove('kk-oppen'); }
  window.addEventListener('popstate', () => { if (el && el.classList.contains('open')) stang(); });
  window.fxKalk = oppna; window.fxKalkStang = stang;
})();
