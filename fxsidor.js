// ============================================================
// SalesFlow — FOKUS, undersidorna
// 1. Emojis byts mot riktiga ikoner överallt (kalender, lön, anteckningar …)
// 2. Ny frånvarosida och ett nytt inläggningsflöde på en skärm
// Logiken (fvPerioder, fvTyp, pushMatrixSync …) kommer från script.js.
// ============================================================
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const ic = (n, cls) => `<span class="material-symbols-rounded${cls ? ' ' + cls : ''}">${n}</span>`;

  // ---------- 1. emojis → ikoner ----------
  const EMO = [
    ['⚠️', 'error', 'atg'], ['⚠', 'error', 'atg'], ['👶', 'child_care', 'vab'], ['👧', 'child_care', 'vab'], ['🍼', 'stroller', 'fl'], ['🤒', 'sick', 'sjuk'],
    ['✈️', 'beach_access', 'sem'], ['✈', 'beach_access', 'sem'], ['🏠', 'weekend', 'ledig'], ['🏢', 'work_off', 'tl'], ['💼', 'work', ''],
    ['🔑', 'key', 'key'], ['🔀', 'swap_horiz', 'key'], ['📞', 'call', ''], ['📦', 'inventory_2', ''], ['⏳', 'schedule', ''], ['⌛', 'schedule', ''],
    ['🔴', 'priority_high', 'bad'], ['🧾', 'receipt_long', ''], ['🟡', '', ''], ['☀️', 'light_mode', ''], ['🌙', 'dark_mode', ''], ['📱', 'smartphone', ''],
    ['🎯', 'my_location', ''], ['📲', 'notifications_active', ''], ['✅', 'check_circle', 'ok'], ['🗑️', 'delete', ''], ['🔥', 'local_fire_department', 'am'],
    ['📷', 'photo_camera', ''], ['📅', 'event', ''], ['💡', 'lightbulb', ''], ['🤝', 'handshake', ''], ['👥', 'groups', ''], ['⭐', 'star', 'am'], ['🏆', 'emoji_events', 'am']
  ];
  const RX = new RegExp('(' + EMO.map(e => e[0].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')\\uFE0F?', 'g');
  const SKIP = new Set(['TEXTAREA', 'INPUT', 'SCRIPT', 'STYLE', 'OPTION', 'SELECT']);
  function byt(rot) {
    if (!rot) return;
    const w = document.createTreeWalker(rot, NodeFilter.SHOW_TEXT, {
      acceptNode: n => {
        const p = n.parentNode;
        if (!p || SKIP.has(p.nodeName) || p.isContentEditable || (p.classList && (p.classList.contains('material-symbols-rounded') || p.classList.contains('fx-emo')))) return NodeFilter.FILTER_REJECT;
        RX.lastIndex = 0; return RX.test(n.nodeValue) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
      }
    });
    const lista = []; while (w.nextNode()) lista.push(w.currentNode);
    lista.forEach(n => {
      const f = document.createDocumentFragment(); let last = 0; const s = n.nodeValue; RX.lastIndex = 0; let m;
      while ((m = RX.exec(s))) {
        if (m.index > last) f.appendChild(document.createTextNode(s.slice(last, m.index)));
        const e = EMO.find(x => x[0] === m[1]);
        if (e && e[1]) { const sp = document.createElement('span'); sp.className = 'material-symbols-rounded fx-emo' + (e[2] ? ' e-' + e[2] : ''); sp.textContent = e[1]; f.appendChild(sp); }
        last = m.index + m[0].length;
      }
      if (last < s.length) f.appendChild(document.createTextNode(s.slice(last).replace(/^\s+/, last ? ' ' : '')));
      n.parentNode.replaceChild(f, n);
    });
  }
  let ko = new Set(), tick = 0;
  function bevaka(id) {
    const el = $(id); if (!el) return;
    byt(el);
    new MutationObserver(() => { ko.add(el); if (!tick) tick = requestAnimationFrame(() => { tick = 0; ko.forEach(byt); ko.clear(); }); })
      .observe(el, { childList: true, subtree: true, characterData: true });
  }
  window.fxByt = byt;

  // ---------- 2. frånvaron ----------
  const TYP = {
    sem: { n: 'Semester', i: 'beach_access' }, sjuk: { n: 'Sjuk', i: 'sick' }, vab: { n: 'VAB', i: 'child_care' },
    fl: { n: 'Föräldraledig', i: 'stroller' }, tl: { n: 'Tjänstledig', i: 'work_off' }, sen: { n: 'Sen/tidig', i: 'schedule' }, atg: { n: 'Åtgärd krävs', i: 'error' }
  };
  try { FV_TYPER.forEach(x => { x.i = ic(TYP[x.c].i); }); } catch (e) {}
  const typAv = abs => { const t = fvTyp(abs); return t ? (TYP[t.c] ? Object.assign({ c: t.c }, TYP[t.c], { t: t.t }) : { c: 'tl', n: t.t, i: 'event_busy', t: t.t }) : null; };
  const KORT = d => `${d.getDate()} ${UI_MAN[d.getMonth()].slice(0, 3)}`;
  const intervall = (a, b) => KORT(a) + (a.getTime() !== b.getTime() ? ' – ' + KORT(b) : '');

  renderAbsence = function () {
    const pane = $('pane-absence'); if (!pane) return;
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1, dim = new Date(cy, cm, 0).getDate();
    const per = fvPerioder(cy, cm);
    const bl = bonusLattnad(cy, cm), mal0 = getBudgetForMonth(cy, cm);
    const egen = window.lonEgenNiva ? window.lonEgenNiva(cy, cm) : null, egenMal = egen && egen.min === mal0;
    const mal = bl.ratio > 0 && !egenMal ? Math.round(mal0 * (1 - bl.ratio)) : mal0;
    const sum = {}; let atgN = 0, atgDagar = [];
    per.forEach(p => { const t = typAv(p.abs); if (t.c === 'atg') { atgN += p.dagar.length; atgDagar = atgDagar.concat(p.dagar); } else p.dagar.forEach(k => { const x = sum[t.c] = sum[t.c] || { d: 0, h: 0 }; if (isWholeDayAbsence(k)) x.d++; else x.h += +(db.d[k] || {}).abs_hours || 0; }); });
    const tot = Object.values(sum).reduce((a, b) => a + b.d, 0), totH = Object.values(sum).reduce((a, b) => a + b.h, 0);
    const korth = h => (Math.round(h * 10) / 10).toLocaleString('sv-SE') + ' h', dagH = x => x.d && x.h ? `${x.d}<i> d + ${korth(x.h)}</i>` : x.h ? korth(x.h) : `${x.d}<i> ${x.d === 1 ? 'dag' : 'dagar'}</i>`;
    // månadskalender
    const forsta = (new Date(cy, cm - 1, 1).getDay() + 6) % 7;
    let cal = 'MTOTFLS'.split('').map(x => `<span>${x}</span>`).join('') + '<i></i>'.repeat(forsta);
    for (let d = 1; d <= dim; d++) {
      const k = `${cy}-${cm}-${d}`, o = db.d[k] || {}, t = o.abs && o.abs !== 'Ledig' ? typAv(o.abs) : null;
      const idag = new Date(cy, cm - 1, d).getTime() === realToday.getTime();
      cal += `<button class="${t ? 'f-' + t.c + (isWholeDayAbsence(k) ? '' : ' del') : ''}${idag ? ' idag' : ''}${o.abs === 'Ledig' ? ' ledig' : ''}" style="animation-delay:${d * 12}ms" onclick="fkDag('${k}')">${t ? ic(t.i) : ''}<b>${d}</b></button>`;
    }
    const tiles = Object.keys(sum).map(c => `<div class="fp-tile f-${c}">${ic(TYP[c].i)}<span>${TYP[c].n}</span><b>${dagH(sum[c])}</b></div>`).join('')
      + (fkDagar(cy, cm).length ? `<button class="fp-tile f-fk" onclick="fkVisa(${cy},${cm})">${ic('description')}<span>FK-underlag</span><b>${fkDagar(cy, cm).length}</b><small>Tryck för timmar och %</small></button>` : '')
      + (atgN ? `<button class="fp-tile f-atg" onclick="fvTypa(${JSON.stringify(atgDagar).replace(/"/g, '&quot;')})">${ic('error')}<span>Saknar typ</span><b>${atgN}</b><small>Tryck för att välja</small></button>` : '');
    pane.innerHTML = `<div class="fp">
      <section class="fp-hero"><div><span>Borta i ${UI_MAN[cm - 1]}</span><b>${tot} ${tot === 1 ? 'dag' : 'dagar'}${totH ? ' + ' + korth(totH) : ''}</b><small>${egenMal ? `överenskommen nivå: ${egen.pct} % från ${mal.toLocaleString('sv-SE')} kr` : bl.ratio > 0 ? `bonusmålet sänks ${Math.round(bl.ratio * 100)} %${bl.manuell ? ' (eget val)' : ''} till ${mal.toLocaleString('sv-SE')} kr` : 'påverkar inte bonusmålet'}</small></div>
        <div class="r"><span>Lättnad</span><b>${bl.manuell ? Math.round(bl.ratio * 100) + ' %' : bl.regel === 'vecka' ? `${bl.veckor} ${bl.veckor === 1 ? 'vecka' : 'veckor'}` : `${bl.dagar} ${bl.dagar === 1 ? 'dag' : 'dagar'}`}</b></div></section>
      <section class="fp-cal">${cal}</section>
      ${tiles ? `<section class="fp-tiles">${tiles}</section>` : `<p class="fp-tom">Ingen frånvaro i ${UI_MAN[cm - 1]}. Tryck på en dag för att lägga in.</p>`}
      <button class="fp-add" onclick="fvStart()">${ic('add')}Lägg in frånvaro</button>
    </div>`;
    fpPassa(); requestAnimationFrame(fpPassa); setTimeout(fpPassa, 400);
  };
  // Frånvaro ska rymmas utan scroll: tätare steg för steg tills allt får plats
  function fpPassa() {
    const pane = $('pane-absence'); if (!pane || !pane.clientHeight) return;
    pane.classList.remove('kompakt', 'kompakt2');
    const fp = pane.querySelector('.fp');
    const over = () => pane.scrollHeight > pane.clientHeight + 1 || (fp && fp.scrollHeight > fp.clientHeight + 1);
    if (over()) pane.classList.add('kompakt');
    if (over()) pane.classList.add('kompakt2');
  }
  window.addEventListener('resize', () => { clearTimeout(fpPassa.t); fpPassa.t = setTimeout(fpPassa, 150); });

  // ---------- underlag till Försäkringskassan ----------
  function fkDagar(cy, cm) {
    const ut = [], dim = new Date(cy, cm, 0).getDate();
    for (let d = 1; d <= dim; d++) { const u = window.fkUnderlag ? fkUnderlag(`${cy}-${cm}-${d}`) : null; if (u && u.fkTyp) ut.push(Object.assign(u, { d })); }
    return ut;
  }
  const fkF = { typ: 'alla', barn: 'alla' };
  window.fkVisa = function (cy, cm) {
    const alla = fkDagar(cy, cm);
    const typAv = u => /^VAB/.test(u.typ) ? 'VAB' : 'Föräldraledig', barnAv = u => (u.typ.match(/(Belma|Wilma)\s*$/) || [])[1] || '';
    const typer = [...new Set(alla.map(typAv))], barn = [...new Set(alla.map(barnAv).filter(Boolean))];
    if (fkF.typ !== 'alla' && !typer.includes(fkF.typ)) fkF.typ = 'alla';
    if (fkF.barn !== 'alla' && !barn.includes(fkF.barn)) fkF.barn = 'alla';
    const DG = ['sön', 'mån', 'tis', 'ons', 'tor', 'fre', 'lör'];
    const datum = u => `${DG[new Date(cy, cm - 1, u.d).getDay()]} ${u.d} ${UI_MAN[cm - 1].slice(0, 3)}`;
    const valda = () => alla.filter(u => (fkF.typ === 'alla' || typAv(u) === fkF.typ) && (fkF.barn === 'alla' || barnAv(u) === fkF.barn));
    const grupper = rader => { const g = {}; rader.forEach(u => { (g[u.typ] = g[u.typ] || []).push(u); }); return g; };
    const textAv = rader => { const g = grupper(rader); const filt = [fkF.typ !== 'alla' ? fkF.typ : '', fkF.barn !== 'alla' ? fkF.barn : ''].filter(Boolean).join(', ');
      return [`Underlag Försäkringskassan, ${UI_MAN[cm - 1]} ${cy}${filt ? ' (' + filt + ')' : ''}`, ''].concat(...Object.keys(g).map(t => [t + ':'].concat(g[t].map(u =>
        `  ${datum(u)}: skulle jobba ${u.uppskattad ? 'ca ' : ''}${fkTid(u.plan)}, borta ${fkTid(u.borta)}, sök ${u.fk ? u.fk + ' %' : 'ingen ersättning (under 25 %)'}`), ['']))).join('\n').trim(); };
    const chips = (lista, nu, nyckel) => `<div class="fku-chips">${['alla'].concat(lista).map(v => `<button type="button" class="${nu === v ? 'on' : ''}" data-f="${nyckel}" data-v="${uiEsc(v)}">${v === 'alla' ? 'Alla' : uiEsc(v)}</button>`).join('')}</div>`;
    let el = $('fk-underlag');
    if (!el) { el = document.createElement('div'); el.id = 'fk-underlag'; el.className = 'fx-sheet'; document.body.appendChild(el); }
    const rita = () => {
      const rader = valda(), g = grupper(rader), sum = rader.reduce((a, u) => a + u.borta, 0);
      el.innerHTML = `<div class="fx-panel fku"><div class="fx-grab"></div>
        <div class="fku-hd"><div><b>Försäkringskassan</b><small>${UI_MAN[cm - 1]} ${cy} · andel av arbetsdagen, avrundat nedåt</small></div><button class="fku-x" data-a="x" aria-label="Stäng">${ic('close')}</button></div>
        ${typer.length > 1 ? `<p class="fku-fl">Typ</p>${chips(typer, fkF.typ, 'typ')}` : ''}
        ${barn.length > 1 ? `<p class="fku-fl">Barn</p>${chips(barn, fkF.barn, 'barn')}` : ''}
        <p class="fku-sum"><b>${rader.length}</b> ${rader.length === 1 ? 'dag' : 'dagar'} · <b>${fkTid(sum)}</b> borta</p>
        <div class="fku-lista">${rader.length ? Object.keys(g).map(t => `<p class="fku-t">${uiEsc(t)} · ${g[t].length} ${g[t].length === 1 ? 'dag' : 'dagar'}</p><div class="fku-grp">${g[t].map(u =>
          `<div class="fku-r"><span class="d">${datum(u)}</span><span class="h"><b>${u.hel ? 'Heldag' : 'Borta ' + fkTid(u.borta)}</b><small>${u.hel ? fkTid(u.plan) : 'av ' + (u.uppskattad ? 'ca ' : '') + fkTid(u.plan)}${u.uppskattad ? ' *' : ''}</small></span><b class="p${u.fk ? '' : ' noll'}">${u.fk ? u.fk + ' %' : '—'}</b></div>`).join('')}</div>`).join('') : '<p class="fku-not">Inga dagar matchar filtret.</p>'}
        ${rader.some(u => u.uppskattad) ? '<p class="fku-not">* Schemat finns inte kvar för dagen. Arbetstiden är snittet för veckodagen, men nivån är den appen räknade ut när schemat fanns.</p>' : ''}
        </div>
        <button class="fku-kopiera" data-a="kopiera">${ic('content_copy')}Kopiera ${rader.length === alla.length ? 'allt' : 'urvalet'} som text</button></div>`;
    };
    rita();
    el.onclick = e => {
      if (e.target === el) return el.classList.remove('open');
      const b = e.target.closest('[data-a],[data-f]'); if (!b) return;
      if (b.dataset.f) { fkF[b.dataset.f] = b.dataset.v; rita(); return; }
      if (b.dataset.a === 'x') el.classList.remove('open');
      if (b.dataset.a === 'kopiera') { const text = textAv(valda()); const klar = () => { try { showToast('✓', 'Kopierat', 1600); } catch (x) {} };
        if (navigator.clipboard) navigator.clipboard.writeText(text).then(klar, () => {}); else { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); klar(); } catch (x) {} t.remove(); } }
    };
    requestAnimationFrame(() => el.classList.add('open'));
  };

  // flödet: allt på en skärm
  const BARN = ['Belma', 'Wilma'];
  fvStart = function (forval, sjalv) {
    // dagar från Quinyx som bara saknar typ: tiderna är kända, så hoppa över kalendern
    if (!sjalv && Array.isArray(forval) && forval.length && forval.every(k => ((db.d[k] || {}).abs || '').includes('Åtgärd'))) return fvTypa(forval);
    fv = { lista: null, typ: null, barn: null, a: null, b: null, hel: true, tim: '', man: new Date(viewDate.getFullYear(), viewDate.getMonth(), 1) };
    if (Array.isArray(forval) && forval.length) {
      const s = forval.slice().sort((x, y) => uiDatum(x) - uiDatum(y));
      fv.a = s[0]; fv.b = s[s.length - 1];
      if (s.length > 1 && Math.round((uiDatum(fv.b) - uiDatum(fv.a)) / 864e5) + 1 !== s.length) fv.lista = s;   // bara de valda dagarna, inte allt emellan
      const o = db.d[s[0]] || {}, t = fvTyp(o.abs);
      if (t && t.c !== 'atg') { fv.typ = t.t; if (o.abs.includes(' ')) fv.barn = o.abs.split(' ').slice(1).join(' '); }
      if (s.length === 1 && o.abs_hours && !isWholeDayAbsence(s[0])) { fv.hel = false; fv.tim = String(Math.round(o.abs_hours * 100) / 100); }
      fv.man = new Date(uiDatum(s[0]).getFullYear(), uiDatum(s[0]).getMonth(), 1);
    }
    let el = $('fv-sheet');
    if (!el) { el = document.createElement('div'); el.id = 'fv-sheet'; el.className = 'ui-sheet'; document.body.appendChild(el); el.addEventListener('click', e => { if (e.target === el) fvStang(); }); }
    el.classList.add('open'); fvRita();
  };
  fvValjTyp = function (t) { fv.typ = t; if (t === 'Sen/tidig') fv.hel = false; const x = FV_TYPER.find(y => y.t === t); if (!x.barn) fv.barn = null; else if (!fv.barn) fv.barn = null; fvRita(); };
  fvValjBarn = function (b) { fv.barn = b; fvRita(); };
  window.fvSnabb = function (v) {
    const d = new Date(realToday), k = x => getK(x); fv.lista = null;
    if (v === 'idag') { fv.a = fv.b = k(d); }
    else if (v === 'imorgon') { d.setDate(d.getDate() + 1); fv.a = fv.b = k(d); }
    else if (v === 'veckan') { fv.a = k(d); const s = new Date(d); s.setDate(s.getDate() + (7 - (s.getDay() || 7))); fv.b = k(s); }
    else if (v === 'nasta') { const m = new Date(d); m.setDate(m.getDate() + (8 - (m.getDay() || 7))); const s = new Date(m); s.setDate(s.getDate() + 6); fv.a = k(m); fv.b = k(s); }
    fv.man = new Date(uiDatum(fv.a).getFullYear(), uiDatum(fv.a).getMonth(), 1);
    fvRita();
  };
  fvRita = function () {
    const el = $('fv-sheet'); if (!el || !fv) return;
    const t = fv.typ ? FV_TYPER.find(x => x.t === fv.typ) : null;
    const y = fv.man.getFullYear(), m = fv.man.getMonth() + 1, dim = new Date(y, m, 0).getDate();
    const forsta = (new Date(y, m - 1, 1).getDay() || 7) - 1;
    const valda = new Set(fvDagar());
    let cal = ['M', 'T', 'O', 'T', 'F', 'L', 'S'].map(x => `<span>${x}</span>`).join('') + '<i></i>'.repeat(forsta);
    for (let d = 1; d <= dim; d++) {
      const k = `${y}-${m}-${d}`, o = db.d[k] || {}, tt = o.abs && o.abs !== 'Ledig' ? typAv(o.abs) : null;
      const cls = [valda.has(k) ? 'val' : '', k === fv.a ? 'start' : '', k === fv.b ? 'slut' : '', tt ? 'har f-' + tt.c : '', (db.q[k] || {}).start ? 'pass' : '', new Date(y, m - 1, d).getTime() === realToday.getTime() ? 'idag' : ''].join(' ');
      cal += `<button class="${cls}" onclick="fvDag('${k}')">${d}</button>`;
    }
    const n = valda.size, behBarn = t && t.barn;
    const enDag = n === 1 ? quinyxDel([...valda][0]) : null;   // Quinyx vet tiderna
    const klar = t && n && (!behBarn || fv.barn) && (enDag || fv.hel || +String(fv.tim).replace(',', '.') > 0);
    const absStr = fv.typ ? fv.typ + (fv.barn ? ' ' + fv.barn : '') : '';
    el.innerHTML = `<div class="ui-panel fq">
      <div class="fq-top"><b>Lägg in frånvaro</b><button class="fq-x" onclick="fvStang()" aria-label="Stäng">${ic('close')}</button></div>
      <div class="fq-typer">${FV_TYPER.map(x => `<button class="f-${x.c}${fv.typ === x.t ? ' on' : ''}" onclick="fvValjTyp('${x.t}')">${ic(TYP[x.c].i)}<span>${x.c === 'fl' ? 'Föräldral.' : x.t}</span></button>`).join('')}</div>
      ${behBarn ? `<div class="fq-seg">${BARN.map(b => `<button class="${fv.barn === b ? 'on' : ''}" onclick="fvValjBarn('${b}')">${ic('child_care')}${b}</button>`).join('')}</div>` : ''}
      <div class="fq-snabb"><button onclick="fvSnabb('idag')">Idag</button><button onclick="fvSnabb('imorgon')">Imorgon</button><button onclick="fvSnabb('veckan')">Veckan ut</button><button onclick="fvSnabb('nasta')">Nästa vecka</button></div>
      <div class="fq-cal">
        <div class="fq-ch"><button onclick="fvMan(-1)" aria-label="Förra månaden">${ic('chevron_left')}</button><b>${UI_MAN[m - 1]} ${y}</b><button onclick="fvMan(1)" aria-label="Nästa månad">${ic('chevron_right')}</button></div>
        <div class="fq-grid">${cal}</div>
      </div>
      ${enDag ? `<p class="fq-qx">${ic('schedule')}<span>Borta <b>${enDag.perioder.map(x => x.start + '–' + x.end).join(' och ')}</b>, ${fkTid(enDag.borta)}. Tiden kommer från Quinyx.</span></p>` : `<div class="fq-hel">${fv.typ === 'Sen/tidig' ? '' : `<button class="${fv.hel ? 'on' : ''}" onclick="fv.hel=true;fvRita()">Hel dag</button>`}<button class="${!fv.hel ? 'on' : ''}" onclick="fv.hel=false;fvRita()">Del av dag</button>
        ${fv.hel ? '' : `<input id="fv-tim" type="number" inputmode="decimal" min="0.25" max="12" step="0.25" placeholder="timmar" value="${uiEsc(fv.tim)}" oninput="fv.tim=this.value;document.querySelector('.fq-save').disabled=!(this.value>0&&${!!(t && n && (!behBarn || fv.barn))})">`}</div>`}
      <button class="fq-save" ${klar ? '' : 'disabled'} onclick="fvSpara()">${!t ? 'Välj typ av frånvaro' : behBarn && !fv.barn ? 'Välj barn' : !n ? 'Välj dag eller dagar' : `Spara ${uiEsc(absStr)} · ${n} ${n === 1 ? 'dag' : 'dagar'}`}</button>
    </div>`;
  };
  // ---------- "Vad var det?" – dagar från Quinyx som saknar typ, en i taget ----------
  let typa = null;
  window.fvTypa = function (dagar) {
    typa = { d: dagar.slice().sort((x, y) => uiDatum(x) - uiDatum(y)), i: 0, n: 0 };
    let el = $('fv-typa');
    if (!el) { el = document.createElement('div'); el.id = 'fv-typa'; el.className = 'fx-sheet'; document.body.appendChild(el);
      el.addEventListener('click', e => { if (e.target === el) return stangTypa(); const b = e.target.closest('[data-v]'); if (b) valjTypa(b.dataset.v); }); }
    ritaTypa(); requestAnimationFrame(() => el.classList.add('open'));
  };
  function stangTypa() { const el = $('fv-typa'); if (el) el.classList.remove('open'); if (viewMode === 'absence') renderAbsence(); }
  function ritaTypa() {
    const k = typa.d[typa.i], d = uiDatum(k), del = quinyxDel(k), DG = ['Söndag', 'Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lördag'];
    const val = [['Sjuk', 'Sjuk', 'sjuk'], ['VAB Belma', 'VAB Belma', 'vab'], ['VAB Wilma', 'VAB Wilma', 'vab'], ['Föräldraledig Belma', 'FL Belma', 'fl'], ['Föräldraledig Wilma', 'FL Wilma', 'fl'], ['Tjänstledig', 'Tjänstledig', 'tl']]
      .concat([del ? ['Sen/tidig', 'Sen eller gick tidigt', 'sen'] : ['Semester', 'Semester', 'sem']]);
    $('fv-typa').innerHTML = `<div class="fx-panel ft"><div class="fx-grab"></div>
      <div class="ft-hd"><b>Vad var det?</b>${typa.d.length > 1 ? `<span>${typa.i + 1} av ${typa.d.length}</span>` : ''}</div>
      <div class="ft-dag"><b>${DG[d.getDay()]} ${d.getDate()} ${UI_MAN[d.getMonth()]}</b>
        ${del ? `<div class="ft-rad"><span>Borta</span><b>${fkTid(del.borta)}</b><small>${del.perioder.map(x => x.start + '–' + x.end).join(' och ')}</small></div><div class="ft-rad"><span>Jobbat</span><b>${fkTid(del.jobbat)}</b><small>${del.start}–${del.end}</small></div>`
          : `<div class="ft-rad"><span>Borta</span><b>Hela dagen</b></div>`}</div>
      <div class="ft-val">${val.map(v => `<button type="button" class="f-${v[2]}" data-v="${v[0]}">${ic(TYP[v[2]].i)}<span>${v[1]}</span></button>`).join('')}</div>
      <div class="ft-fot"><button type="button" data-v="_sjalv">Ange tid själv</button><button type="button" data-v="_hoppa">${typa.i < typa.d.length - 1 ? 'Hoppa över' : 'Stäng'}</button></div></div>`;
  }
  function valjTypa(v) {
    const k = typa.d[typa.i];
    if (v === '_sjalv') { stangTypa(); setTimeout(() => fvStart([k], true), 200); return; }
    if (v !== '_hoppa') { const bas = v.split(' ')[0]; pushMatrixSync(k, { abs: v, st: bas === 'Sjuk' || bas === 'Semester' ? bas : 'Arbete', abs_hours: null, raw: '' }); typa.n++; try { navigator.vibrate && navigator.vibrate(10); } catch (e) {} }
    if (++typa.i < typa.d.length) return ritaTypa();
    if (typa.n) showToast('✓', typa.n === 1 ? 'Sparat' : `${typa.n} dagar sparade`, 1800);
    stangTypa(); try { if ($('fk') && $('sheet-month').classList.contains('is-open')) renderCal(viewDate.getFullYear(), viewDate.getMonth() + 1); } catch (e) {}
  }
  Object.assign(window, { fvStart, fvValjTyp, fvValjBarn, fvRita });

  // ---------- modaler som inte ska scrolla: anpassa tills allt får plats ----------
  function anpassa(id) {
    const m = $(id); if (!m) return;
    const kor = () => {
      const d = m.querySelector('.md-dialog'); if (!d || m.classList.contains('hidden')) return;
      d.classList.remove('fm1', 'fm2', 'fm3'); d.scrollTop = 0;
      for (const f of ['fm1', 'fm2', 'fm3']) { if (d.scrollHeight <= d.clientHeight + 1) break; d.classList.add(f); }
    };
    new MutationObserver(() => { setTimeout(kor, 80); setTimeout(kor, 450); }).observe(m, { attributes: true, attributeFilter: ['class'] });
  }
  window.fxAnpassa = anpassa;

  // ---------- starta ----------
  function start() {
    ['sheet-month', 'sheet-lon', 'notes-modal', 'budget-modal', 'summary-modal', 'lon-settings-modal', 'coach-main-modal', 'focus-mode', 'nt-form', 'lon-confirm-modal', 'child-select-modal', 'eval-modal']
      .forEach(bevaka);
    ['summary-modal', 'budget-modal'].forEach(anpassa);
    try { if (typeof viewMode !== 'undefined' && viewMode === 'absence') renderAbsence(); } catch (e) {}
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
