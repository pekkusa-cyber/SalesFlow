let sb = null;
let db = { b: 240000, d: {}, q: {} };
// ---- SCHEMAMINNE ----
// db.q nollställs vid varje ICS-import (schemafilen innehåller bara en period framåt).
// schedMemory kommer ihåg VARJE dag som någon gång haft ett arbetspass, permanent.
// Behövs för semesteravdrag: när semester ersätter ett pass i Quinyx försvinner passet ur filen,
// men löneavdrag ska ändå göras eftersom dagen var schemalagd.
let schedMemory = {};
try { schedMemory = JSON.parse(localStorage.getItem('sf_sched_memory') || '{}'); } catch(e){ schedMemory = {}; }
function saveSchedMemory(){ try { localStorage.setItem('sf_sched_memory', JSON.stringify(schedMemory)); } catch(e){} }
// ============================================================
//  SCHEMAARKIV
//  Quinyx släpper dagar efter några veckor. Arkivet sparar de senaste 95 dagarna
//  (start, slut, arbetade timmar, ledig tid och typ) i telefonen och i molnet
//  (lon_store, raden 'schemaarkiv'), och lägger tillbaka dem i schemat när
//  Quinyx inte har dem kvar. Då blir frånvaroavdrag, FK-underlag och veckor
//  korrekta även för dagar som försvunnit ur flödet.
// ============================================================
const ARKIV_DAGAR = 95, DAG_MS = 86400000;
let schemaArkiv = { dagar: {}, tackMin: null, tackMax: null };
try { const x = JSON.parse(localStorage.getItem('sf_schema_arkiv') || 'null'); if (x && x.dagar) schemaArkiv = x; } catch(e){}
function arkivMs(k){ const p = String(k).split('-'); return new Date(+p[0], +p[1]-1, +p[2]).getTime(); }
function arkivGrans(){ return realToday.getTime() - ARKIV_DAGAR * DAG_MS; }
function arkivRensa(){
    const g = arkivGrans();
    Object.keys(schemaArkiv.dagar).forEach(k => { if (arkivMs(k) < g) delete schemaArkiv.dagar[k]; });
    if (schemaArkiv.tackMin != null && schemaArkiv.tackMin < g) schemaArkiv.tackMin = g;
    if (schemaArkiv.tackMax != null && schemaArkiv.tackMax < g) { schemaArkiv.tackMin = schemaArkiv.tackMax = null; }
}
function arkivPacka(q){
    const o = {};
    if (q.start) o.s = q.start; if (q.end) o.e = q.end;
    if (q.work_h) o.w = Math.round(q.work_h * 1000) / 1000;
    if (q.ledig_h) o.l = Math.round(q.ledig_h * 1000) / 1000;
    if (q.ledigHeldag) o.h = 1; if (q.ledigTyp) o.t = q.ledigTyp;
    return o;
}
// Efter varje inläsning: spara det Quinyx har nu, och fyll i det som försvunnit
function arkivSammanfoga(){
    try {
        arkivRensa();
        const g = arkivGrans(), idag = realToday.getTime();
        // 1. det färska schemat vinner och uppdaterar arkivet
        Object.keys(db.q).forEach(k => { const q = db.q[k]; if (!q || q.arkiv) return; const t = arkivMs(k); if (t < g || t > idag) return;
            const p = arkivPacka(q); if (Object.keys(p).length) schemaArkiv.dagar[k] = p; });
        // täckning: den period som schemat har kunnat visa utan avbrott
        if (schemaTackning) {
            const nyMin = Math.max(schemaTackning.min.getTime(), g), nyMax = Math.min(schemaTackning.max.getTime(), idag);
            if (nyMax >= nyMin) {
                if (schemaArkiv.tackMin != null && schemaArkiv.tackMax != null && schemaArkiv.tackMax >= nyMin - DAG_MS) schemaArkiv.tackMin = Math.min(schemaArkiv.tackMin, nyMin);
                else schemaArkiv.tackMin = nyMin;
                schemaArkiv.tackMax = Math.max(schemaArkiv.tackMax || 0, nyMax);
            }
        }
        arkivLaggTillbaka();
        arkivSpara();
    } catch(e){ console.warn('schemaarkiv', e); }
}
// 2. dagar som Quinyx tappat läggs tillbaka i schemat
function arkivLaggTillbaka(){
    let n = 0;
    Object.keys(schemaArkiv.dagar).forEach(k => {
        if (db.q[k] && !db.q[k].arkiv) return;
        const a = schemaArkiv.dagar[k];
        db.q[k] = { work_h: a.w || 0, ledig_h: a.l || 0, ledigPeriods: [], exists: true, arkiv: true };
        if (a.s) db.q[k].start = a.s; if (a.e) db.q[k].end = a.e; if (a.h) db.q[k].ledigHeldag = true; if (a.t) db.q[k].ledigTyp = a.t;
        if (a.w || a.s) schedMemory[k] = 1;
        n++;
    });
    // täckningen sträcks bakåt så att dagar utan pass i arkivets period räknas som lediga, inte som okända
    if (schemaTackning && schemaArkiv.tackMin != null && schemaArkiv.tackMin < schemaTackning.min.getTime()) schemaTackning.min = new Date(schemaArkiv.tackMin);
    if (n) { try { invalidateScheduleCache(); } catch(e){} }
    return n;
}
function arkivSpara(){
    try { localStorage.setItem('sf_schema_arkiv', JSON.stringify(schemaArkiv)); } catch(e){}
    try { lonPushRemote('schemaarkiv', schemaArkiv); } catch(e){}
}
// Från molnet: slå ihop med det lokala (lokalt vinner per dag) så en ny telefon får historiken
function arkivFranMolnet(data){
    if (!data || typeof data !== 'object' || !data.dagar) return false;
    let ny = false;
    Object.keys(data.dagar).forEach(k => { if (!schemaArkiv.dagar[k]) { schemaArkiv.dagar[k] = data.dagar[k]; ny = true; } });
    if (data.tackMin != null && (schemaArkiv.tackMin == null || (data.tackMin < schemaArkiv.tackMin && data.tackMax >= schemaArkiv.tackMin - DAG_MS))) { schemaArkiv.tackMin = data.tackMin; schemaArkiv.tackMax = Math.max(schemaArkiv.tackMax || 0, data.tackMax || 0); ny = true; }
    arkivRensa();
    return ny;
}

function wasScheduled(k){
    const q = db.q[k];
    if (q && (q.exists || q.start || q.work_h || q.ledig_h)) return true;
    return !!schedMemory[k];
}


let timeline = {};
let viewDate = new Date();
let realToday = new Date(); realToday.setHours(0,0,0,0);
let activeK = null;
let viewMode = 'dash';
let currentWeekStart = new Date(realToday);
const startDayOffset = currentWeekStart.getDay() || 7; 
currentWeekStart.setDate(currentWeekStart.getDate() - startDayOffset + 1);
currentWeekStart.setHours(0,0,0,0);
let multiSelectKeys = new Set();
let currentFocusReason = null;
let focusKeySet = null;
let summaryFocus = null;
let pendingAbsenceType = null;
let pendingAbsenceSource = null;

let savedNotes = [];
let savedBudgets = {};
let savedCalls = [];

let touchStartX = 0, touchStartY = 0;
let inlineNumpadValue = "";
let numpadTarget = null; let numpadValue = "";
let inlineNumpadJustOpened = false;
let mainNumpadJustOpened = false;

const evalMetrics = [
    { id: 'flow', label: 'Kundflöde' },
    { id: 'energy', label: 'Energi' },
    { id: 'engagement', label: 'Engagemang' },
    { id: 'closing', label: 'Avslut' },
    { id: 'upsell', label: 'Merförsäljning' }
];
let evalState = {};
let currentSummaryView = 'stats';

const SB_URL = 'https://xnrclzkzzthlesaftpvs.supabase.co';
const SB_KEY = 'sb_publishable_EhCyGN_p4TH-rtOEuDLXOA_9hIxS7pW';
try { if (typeof supabase !== 'undefined') { sb = supabase.createClient(SB_URL, SB_KEY); } } catch(e) { console.error(e); }

// ==========================================
//  HELPER FUNCTIONS
// ==========================================
function getK(d) { return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
// Kanonisk dagsnyckel. Appen skriver alltid opaddat (2026-5-10) via getK(), men
// databasen innehåller även paddade nycklar (2026-05-10) från en äldre version.
// De raderna blev osynliga eftersom uppslagen sker med opaddat format.
function normK(k) {
    if (!k) return k;
    const p = String(k).split('-');
    if (p.length !== 3) return k;
    const y = +p[0], m = +p[1], d = +p[2];
    if (!y || !m || !d) return k;
    return y + '-' + m + '-' + d;
}
// Slår ihop två rader som visade sig vara samma dag i olika nyckelformat.
// Den rad som faktiskt bär data vinner – en tom spökrad får aldrig skriva
// över riktiga siffror, oavsett vilken ordning de kom i från databasen.
function mergeDayRow(a, b) {
    // Riktig frånvarotyp > eget val 'Ledig' > ingenting. Med en platt abs-poäng blev
    // 'Föräldraledig Wilma' mot en spökrads 'Ledig' oavgjort, och då avgjorde
    // radordningen från databasen vilken som vann.
    const absRang = a => !a ? 0 : (ABS_TYPES.some(t => a.includes(t)) ? 3 : 1);
    const score = r => (r.s > 0 ? 8 : 0) + absRang(r.abs) * 2 + (r.eval ? 1 : 0);
    const hi = score(b) > score(a) ? b : a;
    const lo = hi === b ? a : b;
    const pick = (x, y) => (x !== null && x !== undefined && x !== '' ? x : y);
    // Beskriver vinnaren dagen på riktigt (försäljning eller egen frånvaro)? Då gäller
    // dess besked om status/frånvaro även när fältet är tomt – annars kunde en spökrad
    // lägga 'Ledig' på en dag med försäljning. Bara en helt tom vinnare fyller på från förloraren.
    const hiDescribes = hi.s > 0 || !!hi.abs;
    return {
        st:        hiDescribes ? hi.st : pick(hi.st, lo.st),
        s:         hi.s || lo.s || 0,
        abs:       hiDescribes ? hi.abs : lo.abs,
        src:       hi.src,
        raw:       pick(hi.raw, lo.raw),
        fk_perc:   pick(hi.fk_perc, lo.fk_perc),
        abs_hours: pick(hi.abs_hours, lo.abs_hours),
        eval:      hi.eval || lo.eval || null,
        eval_text: '',
        has_eval_saved: !!(hi.eval || lo.eval)
    };
}
function parseNum(val) { if (val === undefined || val === null || val === '') return 0; if (typeof val === 'number') return val; let str = String(val).replace(/\s/g, '').replace(',', '.'); let num = parseFloat(str); return isNaN(num) ? 0 : num; }

// En budget du satt själv vinner alltid. Annars följer målet månadens
// bonustrappa: golvet för 12 %, som du själv satte juni–september (240 000).
// Förut stod det 240 000 för ALLA månader, och i november – där 12 % börjar
// på 340 000 och ens 10 % kräver 260 000 – hade "mål nått" betytt ingen bonus.
function getBudgetForMonth(y, m) {
    const satt = savedBudgets[`${y}-${m}`];
    if (satt) return satt;
    try {
        if (lonCfg){
            const steg = lonTiersForMonth(m, y).find(t => Number(t.pct) === 12);
            if (steg && Number(steg.min) > 0) return Number(steg.min);
        }
    } catch(e){}
    return 240000;
}

// amount = null: ingen egen budget – målet följer månadens bonustrappa (12 %-nivån).
function setGlobalBudget(amount) { 
    let cy = viewDate.getFullYear(); let cm = viewDate.getMonth() + 1;
    let mKey = `${cy}-${cm}`;
    if (amount) savedBudgets[mKey] = amount; else delete savedBudgets[mKey];
    
    try { localStorage.setItem('sf_budgets', JSON.stringify(savedBudgets)); } catch(e){} 
    db.b = getBudgetForMonth(cy, cm); 
    
    if (sb) {
        const q = amount ? sb.from('monthly_budgets').upsert({ month_key: mKey, budget: amount })
                         : sb.from('monthly_budgets').delete().eq('month_key', mKey);
        q.then(({error}) => { if(error) console.warn("Supabase budget fel:", error); });
    }
    
    calculateTimeline(); updateDash(); closeBudgetModal(); 
}
// Månadens val: trappans tre nivåer + "följ trappan". Förut fanns bara fasta
// 180/240/350 000 – i november, där 12 % börjar på 340 000, fanns inget rätt val,
// och ett tryck på 240 000 låste målet under bonusgränsen.
function renderBudgetChoices(){
    const box = document.getElementById('budget-choices'); if (!box) return;
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1;
    const lbl = document.getElementById('budget-month-lbl');
    const MAN = ['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'];
    if (lbl) lbl.innerText = MAN[cm-1].charAt(0).toUpperCase() + MAN[cm-1].slice(1);
    let steg = [];
    try { if (!lonCfg) lonLoad(); steg = lonTiersForMonth(cm, cy).filter(t => Number(t.min) > 0); } catch(e){}
    const satt = savedBudgets[`${cy}-${cm}`] || null;
    const kr = n => Number(n).toLocaleString('sv-SE') + ' kr';
    const auto = Number((steg.find(t => Number(t.pct) === 12) || {}).min) || 240000;
    let html = `<button onclick="setGlobalBudget(null)" class="md-budget-btn${!satt ? ' is-active' : ''}">Trappan · ${kr(auto)}</button>`;
    steg.forEach(t => {
        html += `<button onclick="setGlobalBudget(${Number(t.min)})" class="md-budget-btn${satt === Number(t.min) ? ' is-active' : ''}">${t.pct} % · ${kr(t.min)}${t.egen ? ' · egen' : ''}</button>`;
    });
    box.innerHTML = html;
    // sammanfattning på huvudsidan i Inställningar
    try {
        const vald = satt ? steg.find(t => Number(t.min) === satt) : null;
        const ns = document.getElementById('st-niva-sub');
        if (ns) ns.innerText = vald ? `${vald.pct} % från ${kr(vald.min)}${vald.egen ? ' · egen nivå' : ''}` : `följer trappan · 12 % från ${kr(auto)}`;
        const bl = bonusLattnad(cy, cm), egenL = lonCfg.lattnadPct ? lonCfg.lattnadPct[`${cy}-${cm}`] : undefined;
        const ls = document.getElementById('st-lat-sub'), lv = document.getElementById('st-lat-v');
        if (ls) ls.innerText = typeof egenL === 'number' ? 'eget val' : (bl.regel === 'dag' ? 'räknas per dag' : '25 % per frånvarovecka');
        if (lv) lv.innerText = typeof egenL === 'number' ? egenL + ' %' : 'Auto ' + Math.round((bl.autoRatio || 0) * 100) + ' %';
    } catch(e){}
    try { renderBonusEgen(); } catch(e){ console.warn(e); }
}

// Inställningar → "Bonus för <månad>": egen lättnad i procent och egen överenskommen nivå.
function renderBonusEgen(){
    const box = document.getElementById('bonus-egen'); if (!box) return;
    if (!lonCfg) lonLoad();
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1, nyckel = `${cy}-${cm}`;
    const MAN = ['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'];
    const bl = bonusLattnad(cy, cm), autoPct = Math.round((bl.autoRatio || 0) * 100);
    const egenL = lonCfg.lattnadPct ? lonCfg.lattnadPct[nyckel] : undefined, harL = typeof egenL === 'number';
    const niva = lonEgenNiva(cy, cm);
    box.innerHTML = `
      <p class="md-section-lbl be-rubrik">Bonus för ${MAN[cm-1]}</p>
      <div class="be-kort">
        <div class="be-rad tva">
          <div class="be-t"><b>Lättat mål</b><small>${harL ? `Eget val ${egenL} % · appen räknar ${autoPct} %` : `Auto ${autoPct} % av din frånvaro`}</small></div>
          <div class="be-in">
            <div class="be-regel"><button class="${bl.regel === 'vecka' ? 'on' : ''}" onclick="setLattnadRegel('vecka')">Per vecka</button><button class="${bl.regel === 'dag' ? 'on' : ''}" onclick="setLattnadRegel('dag')">Per dag</button></div>
            <input id="be-lpct" type="number" inputmode="decimal" min="0" max="90" step="1" placeholder="${autoPct}" value="${harL ? egenL : ''}" aria-label="Lättat mål i procent"><span>%</span>
            <button class="pri" onclick="setLattnadPct(document.getElementById('be-lpct').value)" aria-label="Spara lättat mål">✓</button>
            ${harL ? `<button onclick="setLattnadPct(null)" aria-label="Tillbaka till auto">✕</button>` : ''}
          </div>
        </div>
        <div class="be-rad tva">
          <div class="be-t"><b>Egen nivå</b><small>${niva ? `${niva.pct} % från ${niva.min.toLocaleString('sv-SE')} kr` : 'Överenskommen med chefen för just den här månaden'}</small></div>
          <div class="be-in">
            <input id="be-nmin" class="bred" type="number" inputmode="numeric" step="1000" placeholder="Belopp kr" value="${niva ? niva.min : ''}" aria-label="Belopp i kronor">
            <input id="be-npct" type="number" inputmode="decimal" step="0.5" placeholder="%" value="${niva ? niva.pct : ''}" aria-label="Procent"><span>%</span>
            <button class="pri" onclick="setEgenNiva(document.getElementById('be-nmin').value, document.getElementById('be-npct').value)" aria-label="Spara nivå">✓</button>
            ${niva ? `<button onclick="setEgenNiva(null)" aria-label="Ta bort nivå">✕</button>` : ''}
          </div>
        </div>
      </div>`;
}
function bonusEgenUppdatera(){
    lonSaveCfg();
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1;
    db.b = getBudgetForMonth(cy, cm);
    try { calculateTimeline(); } catch(e){}
    try { updateDash(); } catch(e){}
    try { if (typeof renderAbsence === 'function' && viewMode === 'absence') renderAbsence(); } catch(e){}
    try { if (typeof lonRender === 'function') lonRender(); } catch(e){}
    renderBudgetChoices();
}
function setLattnadPct(v){
    if (!lonCfg) lonLoad();
    const nyckel = `${viewDate.getFullYear()}-${viewDate.getMonth() + 1}`;
    lonCfg.lattnadPct = lonCfg.lattnadPct || {};
    const n = v === null || v === '' ? NaN : parseFloat(String(v).replace(',', '.'));
    if (isNaN(n)) { delete lonCfg.lattnadPct[nyckel]; showToast('🔄', 'Lättnaden räknas automatiskt igen'); }
    else { lonCfg.lattnadPct[nyckel] = Math.max(0, Math.min(90, Math.round(n * 10) / 10)); showToast('✅', `Lättat mål: ${lonCfg.lattnadPct[nyckel]} %`); }
    bonusEgenUppdatera();
}
function setLattnadRegel(r){
    if (!lonCfg) lonLoad();
    lonCfg.lattnadRegel = r === 'dag' ? 'dag' : 'vecka';
    showToast('✅', r === 'dag' ? 'Lättnad räknas per dag av månaden' : 'Lättnad räknas 25 % per veckas ledighet');
    bonusEgenUppdatera();
}
window.setLattnadRegel = setLattnadRegel;
function setEgenNiva(min, pct){
    if (!lonCfg) lonLoad();
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1, nyckel = `${cy}-${cm}`;
    lonCfg.egenNiva = lonCfg.egenNiva || {};
    const a = parseNum(min), p = parseNum(pct);
    if (min === null || !(a > 0) || !(p > 0)) {
        if (min !== null) { showToast('⚠️', 'Fyll i både belopp och procent'); return; }
        const gammal = lonCfg.egenNiva[nyckel]; delete lonCfg.egenNiva[nyckel];
        if (gammal && savedBudgets[nyckel] === +gammal.min) { delete savedBudgets[nyckel]; try { localStorage.setItem('sf_budgets', JSON.stringify(savedBudgets)); } catch(e){} if (sb) sb.from('monthly_budgets').delete().eq('month_key', nyckel).then(()=>{}); }
        showToast('🗑️', 'Egna nivån borttagen'); bonusEgenUppdatera(); return;
    }
    lonCfg.egenNiva[nyckel] = { min: Math.round(a), pct: p };
    // den överenskomna nivån blir månadens mål
    savedBudgets[nyckel] = Math.round(a);
    try { localStorage.setItem('sf_budgets', JSON.stringify(savedBudgets)); } catch(e){}
    if (sb) sb.from('monthly_budgets').upsert({ month_key: nyckel, budget: Math.round(a) }).then(({error}) => { if (error) console.warn('Supabase budget fel:', error); });
    showToast('🤝', `${p} % från ${Math.round(a).toLocaleString('sv-SE')} kr gäller i månaden`);
    bonusEgenUppdatera();
}
window.setLattnadPct = setLattnadPct; window.setEgenNiva = setEgenNiva; window.renderBonusEgen = renderBonusEgen;

function setTheme(themeName) { document.body.setAttribute('data-theme', themeName); localStorage.setItem('sf_theme', themeName); }

// ==========================================
//  TOAST NOTIFICATIONS
// ==========================================
function showToast(icon, msg, duration = 4000) {
    const toast = document.getElementById('sf-toast');
    if(!toast) return;
    document.getElementById('sf-toast-icon').innerText = icon;
    document.getElementById('sf-toast-msg').innerText = msg;
    toast.classList.remove('opacity-0', 'pointer-events-none', '-translate-y-8');
    
    if(window.toastTimer) clearTimeout(window.toastTimer);
    
    window.toastTimer = setTimeout(() => {
        toast.classList.add('opacity-0', 'pointer-events-none', '-translate-y-8');
    }, duration);
}

// ==========================================
//  COACH LOGIK (SÄLJ-JOURNAL MED UI)
// ==========================================
let activeCoachCallId = null;

function coachTyp(t){
    const sel = document.getElementById('call-input-type'); if (sel) sel.value = t === 'utv' ? 'utv' : 'bra';
    document.querySelectorAll('#call-typ-seg button').forEach((b, i) => b.classList.toggle('on', (i === 1) === (t === 'utv')));
}
window.coachTyp = coachTyp;
const coachEsc = t => String(t || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function coachRad(c){
    const utv = (c.title || '').includes('[UTV]');
    const namn = (c.title || 'Samtal').replace('[BRA] ', '').replace('[UTV] ', '');
    const init = namn.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
    const dat = c.created_at ? new Date(c.created_at).toLocaleDateString('sv-SE', { day: 'numeric', month: 'short' }) : '';
    return `<button type="button" class="sa-li" onclick="openCoachCall('${coachEsc(c.id)}')"><span class="sa-av">${coachEsc(init)}</span><span class="sa-t">${coachEsc(namn)}<small>${dat}</small></span><span class="sa-chip ${utv ? 'am' : 'ok'}">${utv ? 'Utveckla' : 'Avslut'}</span></button>`;
}
function renderCoachSenaste(){
    const box = document.getElementById('coach-senaste'); if (!box) return;
    const n = (typeof savedCalls !== 'undefined' && savedCalls) ? savedCalls.length : 0;
    box.innerHTML = n
        ? savedCalls.slice(0, 3).map(coachRad).join('') + `<button type="button" class="sa-li" onclick="openCoachHistoryModal()"><span class="sa-ic"><span class="material-symbols-rounded">history</span></span><span class="sa-t">Hela historiken</span><span class="sa-v">${n}</span><span class="sa-chev material-symbols-rounded">chevron_right</span></button>`
        : `<div class="sa-li"><span class="sa-ic"><span class="material-symbols-rounded">history</span></span><span class="sa-t">Inga samtal än<small>Analyserade samtal sparas här</small></span></div>`;
}
function openCoachModalMain() {
    renderCoachSenaste();
    const m = document.getElementById('coach-main-modal');
    if(m) { 
        m.classList.remove('hidden'); 
        setTimeout(() => m.classList.remove('opacity-0'), 10); 
    }
}

function closeCoachModalMain() {
    const m = document.getElementById('coach-main-modal');
    if(m) { 
        m.classList.add('opacity-0'); 
        setTimeout(() => m.classList.add('hidden'), 300); 
    }
}

function openCoachHistoryModal() {
    renderCoachingLibrary();
    const m = document.getElementById('coach-history-modal');
    if(m) { 
        m.classList.remove('hidden'); 
        setTimeout(() => m.classList.remove('opacity-0'), 10); 
    }
}

function closeCoachHistoryModal() {
    const m = document.getElementById('coach-history-modal');
    if(m) { 
        m.classList.add('opacity-0'); 
        setTimeout(() => m.classList.add('hidden'), 300); 
    }
}

async function submitNewCall() {
    const textInput = document.getElementById('call-input-text');
    const titleInput = document.getElementById('call-input-title');
    const typeInput = document.getElementById('call-input-type');
    const statusText = document.getElementById('coach-status-text');
    const btn = document.getElementById('btn-analyze-call');

    if (!textInput) return;
    const transcription = textInput.value.trim();
    if (!transcription) { alert("Du måste klistra in text att analysera!"); return; }

    const tag = typeInput && typeInput.value === 'utv' ? '[UTV] ' : '[BRA] ';
    const rawTitle = titleInput && titleInput.value ? titleInput.value : 'Okänt Samtal';
    const finalTitle = tag + rawTitle;

    if (btn) btn.disabled = true;
    if (statusText) { statusText.classList.remove('hidden'); }

    try {
        const response = await fetch("https://xnrclzkzzthlesaftpvs.supabase.co/functions/v1/transcribe-and-save", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: 'analyze_single', text: transcription })
        });

        const result = await response.json();
        if (response.ok && sb) {
            const { data } = await sb.from('sales_calls').insert({
                title: finalTitle,
                transcription: transcription,
                analysis: result.analysis
            }).select().single();

            if (data) {
                savedCalls.unshift(data);
                textInput.value = '';
                if(titleInput) titleInput.value = '';
                
                if(btn) {
                    let oldText = btn.innerHTML;
                    btn.innerHTML = '<span class="material-symbols-rounded">check</span> Sparat i historiken';
                    btn.classList.add('klar');
                    setTimeout(() => { btn.innerHTML = oldText; btn.classList.remove('klar'); }, 2500);
                }

                const callCount = savedCalls.length;
                if (callCount >= 2 && (callCount === 2 || callCount % 3 === 0)) {
                    setTimeout(autoAnalyzeRedThread, 1500);
                }

                renderCoachingLibrary();
            }
        }
    } catch (e) { console.error("Kunde inte analysera", e); }

    if (btn) btn.disabled = false;
    if (statusText) statusText.classList.add('hidden');
}

async function autoAnalyzeRedThread() {
    showToast("🤖", "Hjärnan analyserar mönster i dina samtal...", 3000);
    try {
        const response = await fetch("https://xnrclzkzzthlesaftpvs.supabase.co/functions/v1/transcribe-and-save", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ action: 'analyze_thread' })
        });
        const result = await response.json();
        
        if (response.ok && result.analysis) {
            localStorage.setItem('sf_latest_red_thread', result.analysis);
            showToast("🧠", "Röd tråd hittad i dina sälj! (Både bra & utveckling)", 6000);
            renderCoachingLibrary(); 
        } else {
            showToast("⚠️", "Behöver fler samtal för att hitta en tydlig röd tråd.", 4000);
        }
    } catch (e) { 
        showToast("❌", "Kunde inte leta efter röd tråd just nu (serverfel).", 4000);
    }
}

function openSavedRedThread() {
    const text = localStorage.getItem('sf_latest_red_thread');
    if(!text) return;
    document.getElementById('rt-content').innerHTML = formatCoachText(text);
    const m = document.getElementById('red-thread-modal');
    if(m) { m.classList.remove('hidden'); setTimeout(() => m.classList.remove('opacity-0'), 10); }
}

function renderCoachingLibrary() {
    const list = document.getElementById('coach-history-list');
    if (!list) return;
    renderCoachSenaste();
    const bra = savedCalls.filter(c => (c.title || '').includes('[BRA]'));
    const utv = savedCalls.filter(c => !(c.title || '').includes('[BRA]'));
    let html = '';
    if (localStorage.getItem('sf_latest_red_thread')) {
        html += `<div class="sa-grp"><button type="button" class="sa-li" onclick="openSavedRedThread()"><span class="sa-ic"><span class="material-symbols-rounded">psychology</span></span><span class="sa-t">Din röda tråd<small>Mönster i dina samtal</small></span><span class="sa-chev material-symbols-rounded">chevron_right</span></button></div>`;
    }
    if (bra.length) html += `<p class="sa-lbl">Lyckade avslut · ${bra.length}</p><div class="sa-grp">${bra.map(coachRad).join('')}</div>`;
    if (utv.length) html += `<p class="sa-lbl">Kunde gått bättre · ${utv.length}</p><div class="sa-grp">${utv.map(coachRad).join('')}</div>`;
    list.innerHTML = html || `<div class="sa-grp"><div class="sa-li"><span class="sa-ic"><span class="material-symbols-rounded">history</span></span><span class="sa-t">Historiken är tom<small>Analyserade samtal sparas här</small></span></div></div>`;
}

function createCallCard(call, color) {
    const cleanTitle = (call.title || 'Samtal').replace('[BRA] ', '').replace('[UTV] ', '');
    const dateStr = new Date(call.created_at).toLocaleDateString('sv-SE', {day: 'numeric', month: 'short'});
    return `
        <div onclick="openCoachCall('${call.id}')" class="bg-white p-3.5 rounded-2xl shadow-sm border border-slate-100 hover:border-${color}-300 cursor-pointer active:scale-95 transition-all flex justify-between items-center relative overflow-hidden group">
            <div class="absolute left-0 top-0 bottom-0 w-1.5 bg-${color}-400 opacity-80 group-hover:opacity-100 transition-opacity"></div>
            <div class="pl-3 flex flex-col">
                <span class="text-[11px] font-black uppercase text-slate-800 tracking-wider">${cleanTitle}</span>
                <span class="text-[9px] font-bold text-slate-400 mt-1">${dateStr}</span>
            </div>
            <span class="text-[14px] opacity-40 group-hover:opacity-100 transition-opacity">👉</span>
        </div>`;
}

function formatCoachText(rawText) {
    let t = rawText || '';
    t = t.replace(/### (.*)/g, '<h3 class="text-[11px] font-black text-[#0ea5e9] uppercase tracking-widest mt-5 mb-2 border-b border-slate-100 pb-1">$1</h3>');
    t = t.replace(/## (.*)/g, '<h2 class="text-[12px] font-black text-slate-800 uppercase tracking-widest mt-5 mb-2">$1</h2>');
    t = t.replace(/\*\*(.*?)\*\*/g, '<span class="font-black text-slate-800">$1</span>');
    t = t.replace(/^- (.*)/gm, '<li class="ml-4 mb-1.5 list-disc text-slate-600 pl-1">$1</li>');
    t = t.replace(/\*/g, ''); 
    t = t.replace(/\n\n/g, '<div class="h-2"></div>');
    return t;
}

function openCoachCall(id) {
    const call = savedCalls.find(c => c.id === id || c.id === parseInt(id));
    if(!call) return;
    activeCoachCallId = call.id;

    const cleanTitle = (call.title || 'Samtal').replace('[BRA] ', '').replace('[UTV] ', '');
    document.getElementById('crm-title').innerText = cleanTitle;
    document.getElementById('crm-date').innerText = new Date(call.created_at).toLocaleString('sv-SE').substring(0,16);
    
    document.getElementById('crm-read-view').innerHTML = formatCoachText(call.analysis);
    
    document.getElementById('crm-edit-title').value = call.title; 
    document.getElementById('crm-edit-text').value = call.analysis;

    document.getElementById('crm-read-view').classList.remove('hidden');
    document.getElementById('crm-read-buttons').classList.remove('hidden');
    document.getElementById('crm-edit-view').classList.add('hidden');
    document.getElementById('crm-edit-buttons').classList.add('hidden');

    const m = document.getElementById('coach-read-modal');
    if(m) { m.classList.remove('hidden'); setTimeout(() => m.classList.remove('opacity-0'), 10); }
}

function closeCoachCall() {
    const m = document.getElementById('coach-read-modal');
    if(m) { m.classList.add('opacity-0'); setTimeout(() => m.classList.add('hidden'), 300); }
    activeCoachCallId = null;
}

function toggleCoachEdit() {
    const rView = document.getElementById('crm-read-view');
    const eView = document.getElementById('crm-edit-view');
    const rBtn = document.getElementById('crm-read-buttons');
    const eBtn = document.getElementById('crm-edit-buttons');
    
    if(rView.classList.contains('hidden')) {
        rView.classList.remove('hidden'); rBtn.classList.remove('hidden');
        eView.classList.add('hidden'); eBtn.classList.add('hidden');
    } else {
        rView.classList.add('hidden'); rBtn.classList.add('hidden');
        eView.classList.remove('hidden'); eView.classList.add('flex'); eBtn.classList.remove('hidden');
    }
}

async function saveCoachCall() {
    if(!activeCoachCallId || !sb) return;
    const nTitle = document.getElementById('crm-edit-title').value;
    const nText = document.getElementById('crm-edit-text').value;

    const { error } = await sb.from('sales_calls').update({ title: nTitle, analysis: nText }).eq('id', activeCoachCallId);
    if(!error) {
        const idx = savedCalls.findIndex(c => c.id === activeCoachCallId);
        if(idx !== -1) {
            savedCalls[idx].title = nTitle;
            savedCalls[idx].analysis = nText;
        }
        renderCoachingLibrary();
        
        document.getElementById('crm-title').innerText = nTitle.replace('[BRA] ', '').replace('[UTV] ', '');
        document.getElementById('crm-read-view').innerHTML = formatCoachText(nText);
        toggleCoachEdit();
    } else { alert("Kunde inte spara uppdateringen."); }
}

async function deleteCoachCall() {
    if(!activeCoachCallId || !sb) return;
    if(!confirm("Vill du verkligen radera denna insikt? Det går inte att ångra.")) return;

    const { error } = await sb.from('sales_calls').delete().eq('id', activeCoachCallId);
    if(!error) {
        savedCalls = savedCalls.filter(c => c.id !== activeCoachCallId);
        renderCoachingLibrary();
        closeCoachCall();
    } else { alert("Kunde inte radera."); }
}

function closeRedThreadModal() {
    const m = document.getElementById('red-thread-modal');
    if(m) { m.classList.add('opacity-0'); setTimeout(() => m.classList.add('hidden'), 300); }
}

// ==========================================
//  INITIALIZATION & DATA LOADING
// ==========================================
function extractDateTime(line) {
    const match = line.match(/:(\d{8})(T\d{6})?/);
    if (match) {
        const dateStr = match[1]; const timeStr = match[2]; const y = dateStr.substring(0, 4); const m = dateStr.substring(4, 6); const d = dateStr.substring(6, 8);
        let hh = "00"; let mm = "00"; let hasTime = false;
        if (timeStr) { hh = timeStr.substring(1, 3); mm = timeStr.substring(3, 5); hasTime = true; }
        return { dateKey: `${parseInt(y, 10)}-${parseInt(m, 10)}-${parseInt(d, 10)}`, time: `${hh}:${mm}`, hasTime: hasTime };
    } return null;
}

// ============================================================
//  SCHEMATS TÄCKNING
//  Quinyx-feeden är ett RULLANDE fönster – den innehåller bara en period framåt.
//  Utan att veta vilken period den täcker gick det inte att skilja "ingen pass
//  den dagen" från "ingen data om den dagen". Lönekalibreringen jämförde då en
//  hel månads lönespec mot en uppskattning byggd på en halv månad, och lärde sig
//  en korrigeringsfaktor på 1,851 som gjorde OB-prognosen 85 % för hög.
// ============================================================
let schemaTackning = null;          // { min: 'ÅÅÅÅ-M-D', max: ... } ur den inlästa filen
function noteraTackning(rad){
    const m = String(rad).match(/:(\d{4})(\d{2})(\d{2})/);
    if (!m) return;
    const d = new Date(+m[1], +m[2]-1, +m[3]);
    if (!schemaTackning) schemaTackning = { min: d, max: d };
    else { if (d < schemaTackning.min) schemaTackning.min = d; if (d > schemaTackning.max) schemaTackning.max = d; }
}
// Går månadens OB-timmar att lita på? Feeden behöver inte spänna hela
// kalendermånaden – det räcker att den täcker alla dagar du FAKTISKT jobbade.
// September 2026 är fallet: feeden börjar 3 september, men 1 september var VAB
// och 2 september ledig, så uppskattningen är ändå komplett.
// Signalen för en arbetad dag är registrerad försäljning. En arbetad dag helt
// utan försäljning skulle slinka igenom, men alternativet – att aldrig kunna
// kalibrera för att fönstret börjar en dag in i månaden – är sämre.
function schemaTackerManad(y, m){
    if (!schemaTackning) return false;
    const forsta = new Date(y, m-1, 1), sista = new Date(y, m, 0);
    if (schemaTackning.min <= forsta && schemaTackning.max >= sista) return true;
    if (schemaTackning.min > sista || schemaTackning.max < forsta) return false;
    const dim = sista.getDate();
    for (let d = 1; d <= dim; d++){
        const dt = new Date(y, m-1, d);
        if (dt >= schemaTackning.min && dt <= schemaTackning.max) continue;
        const o = db.d[`${y}-${m}-${d}`];
        if (o && o.s > 0) return false;        // en arbetad dag ligger utanför fönstret
    }
    return true;
}
window.schemaTackerManad = schemaTackerManad;

function processParsedEvent(ev, desc) {
    if (!ev.start) return;
    const fullText = desc.toLowerCase(); let isWork = false; let isLedig = false;
    // OBS: Quinyx döper frånvaropass till t.ex. "q: 07 Semester mer än 5 dagar", "q: 12 VAB",
    // "q: 20 Föräldraledig". Alla börjar med "q:" och skulle annars fastna i arbetspass-regeln
    // nedan → semester räknades som arbetad tid. Frånvaroorden måste därför testas FÖRST.
    const ledigOrd = ['ledighet','semester','föräldraled','foraldraled','vab','vård av barn',
                      'sjuk','tjänstled','tjanstled','permission','komp','frånvaro','franvaro'];
    if (fullText.includes("sen ankomst") || fullText.includes("tidig hemgång")) { isWork = true; }
    else if (ledigOrd.some(w => fullText.includes(w))) { isLedig = true; }
    // Quinyx NAMNGER vissa frånvarotyper ("q: 07 Semester mer än 5 dagar") men skickar
    // andra som helt generisk "q: ledighet". De namngivna kan vi sätta direkt; resten
    // måste du tagga själv, och flaggas som "Åtgärd krävs".
    let ledigTyp = null;
    if (isLedig) {
        if (fullText.includes('semester')) ledigTyp = 'Semester';
        else if (fullText.includes('vab') || fullText.includes('vård av barn')) ledigTyp = 'VAB';
        else if (fullText.includes('föräldraled') || fullText.includes('foraldraled')) ledigTyp = 'Föräldraledig';
        else if (fullText.includes('sjuk')) ledigTyp = 'Sjuk';
        else if (fullText.includes('tjänstled') || fullText.includes('tjanstled')) ledigTyp = 'Tjänstledig';
    }
    else if (fullText.includes("sales") || fullText.includes("cross tech") || fullText.includes("arbetspass") || fullText.includes("q:")) { isWork = true; }

    let sdParts = ev.start.dateKey.split('-'); let sd = new Date(parseInt(sdParts[0]), parseInt(sdParts[1])-1, parseInt(sdParts[2]));
    let duration = 0; let endStr = ev.end && ev.end.hasTime ? ev.end.time : null;
    
    if (ev.start.hasTime && ev.end && ev.end.hasTime) {
        let edParts = ev.end.dateKey.split('-'); let ed = new Date(parseInt(edParts[0]), parseInt(edParts[1])-1, parseInt(edParts[2]));
        let [h1, m1] = ev.start.time.split(':').map(Number); let [h2, m2] = ev.end.time.split(':').map(Number);
        let d1 = new Date(sd.getFullYear(), sd.getMonth(), sd.getDate(), h1, m1); let d2 = new Date(ed.getFullYear(), ed.getMonth(), ed.getDate(), h2, m2);
        duration = (d2.getTime() - d1.getTime()) / 3600000; if(duration < 0) duration = 0;
    }

    // Heldagsevent i Quinyx är flerdagarsblock och DTEND är EXKLUSIVT: 27/7 → 10/8
    // betyder t.o.m. 9/8. Tidigare registrerades bara startdagen, så 13 av 14
    // semesterdagar i det blocket försvann helt ur appen.
    const dagar = [];
    if (!ev.start.hasTime && ev.end && ev.end.dateKey) {
        const ep = ev.end.dateKey.split('-');
        const slut = new Date(parseInt(ep[0]), parseInt(ep[1])-1, parseInt(ep[2]));
        for (let cur = new Date(sd); cur < slut; cur.setDate(cur.getDate() + 1)) {
            dagar.push(`${cur.getFullYear()}-${cur.getMonth() + 1}-${cur.getDate()}`);
        }
    }
    if (!dagar.length) dagar.push(`${sd.getFullYear()}-${sd.getMonth() + 1}-${sd.getDate()}`);

    for (const k of dagar) {
    if (!db.q[k]) db.q[k] = { work_h: 0, ledig_h: 0, ledigPeriods: [] };
    if (!db.q[k].ledigPeriods) db.q[k].ledigPeriods = [];
    if (isWork) {
        db.q[k].exists = true; schedMemory[k] = 1;   // permanent minne: dagen var schemalagd
        if(!db.q[k].start || ev.start.time < db.q[k].start) db.q[k].start = ev.start.time;
        if(endStr) { let currentEnd = db.q[k].end || "00:00"; if(currentEnd === "00:00" && endStr !== "00:00" && !db.q[k].end) { db.q[k].end = endStr; } else if (endStr === "00:00") { db.q[k].end = "00:00"; } else if (endStr > currentEnd && currentEnd !== "00:00") { db.q[k].end = endStr; } }
        db.q[k].work_h += duration;
    }
    if (isLedig) { 
        db.q[k].exists = true; 
        // Ledighet MED tid = ett schemalagt pass som ersatts av frånvaro (semester/VAB/FL).
        // Måste också in i schemaminnet, annars tappas semesteravdraget vid nästa import.
        if (duration > 0) schedMemory[k] = 1;
        db.q[k].ledig_h += duration; 
        if (!ev.start.hasTime) db.q[k].ledigHeldag = true;   // heldag: inga timmar, hela dagen borta
        if (ledigTyp) db.q[k].ledigTyp = db.q[k].ledigTyp || ledigTyp;
        if (ev.start.hasTime && endStr) {
            db.q[k].ledigPeriods.push({ start: ev.start.time, end: endStr });
        }
    }
    }
}

// Vilken källa schemat kom från senast: 'live' (Quinyx via edge-funktionen)
// eller 'backup' (schema.ics i repot). Visas i Synkronisera-knappens kvittens.
let scheduleSource = null;

// Sant bara när säljdagarna faktiskt hämtades. Utan det vet appen inte vilka frånvarotyper du redan satt,
// och den automatiska "Åtgärd krävs"-flaggningen skulle skriva över dem i molnet (hände 14 dec 2026 efter avbrottet).
let molnHamtadOk = false;
async function loadAllData() {
    molnHamtadOk = false;
    try {
        if (sb) {
            const [salesRes, budgetRes, notesRes, callsRes] = await Promise.all([
                sb.from('sales_data').select('*'),
                sb.from('monthly_budgets').select('*'),
                sb.from('notes').select('*').order('id', { ascending: false }),
                sb.from('sales_calls').select('*').order('created_at', { ascending: false })
            ]);

            molnHamtadOk = !!(salesRes.data && !salesRes.error);
            if (salesRes.data) {
                db.d = {};
                salesRes.data.forEach(r => {
                    const k = normK(r.date_key);
                    // 'Arbete' i is_absent är alltid gammalt skräp – appen skriver null för
                    // arbetsdagar (se handleDashAction). Samtliga förekomster ligger i
                    // spökrader med paddad nyckel, och utan den här raden vinner spöket
                    // över den riktiga dagen och passet försvinner ur kalendern.
                    const absVarde = (r.is_absent === 'Arbete') ? null : r.is_absent;
                    const row = {
                        st: r.status, s: parseNum(r.sales), abs: absVarde, src: absVarde === 'Åtgärd krävs' ? 'Auto' : 'Manual', raw: r.raw_reason || absVarde || '', fk_perc: r.fk_perc, abs_hours: r.abs_hours,
                        eval: r.eval_data || null, eval_text: '', has_eval_saved: !!r.eval_data
                    };
                    db.d[k] = db.d[k] ? mergeDayRow(db.d[k], row) : row;
                });
            }

            if (budgetRes.data) {
                savedBudgets = {};
                budgetRes.data.forEach(r => savedBudgets[r.month_key] = parseNum(r.budget));
                try { localStorage.setItem('sf_budgets', JSON.stringify(savedBudgets)); } catch(e){} 
            }

            if (notesRes.data) synkaNotes(notesRes.data);

            if (callsRes && callsRes.data) {
                savedCalls = callsRes.data;
            }
        }

        // Schemat hämtas i två steg. Först LIVE från Quinyx via edge-funktionen
        // refresh-schedule – webbläsaren kan inte gå dit direkt, Quinyx skickar
        // ingen Access-Control-Allow-Origin. Svarar den inte faller vi tillbaka på
        // schema.ics i repot, som GitHub-actionen uppdaterar 19:00 varje kväll.
        let text = null;
        try {
            const live = await fetch(SB_URL + "/functions/v1/refresh-schedule", { cache: 'no-store' });
            if (live.ok) {
                const t = await live.text();
                if (t.includes('BEGIN:VCALENDAR')) { text = t; scheduleSource = 'live'; }
            }
        } catch(e) { /* nätverksfel – reserven nedan tar över */ }
        if (text === null) {
            const response = await fetch("https://raw.githubusercontent.com/pekkusa-cyber/SalesFlow/main/schema.ics?t=" + Date.now());
            if(!response.ok) throw new Error("Kunde inte hämta ICS");
            text = await response.text();
            scheduleSource = 'backup';
        }
        
        db.q = {}; invalidateScheduleCache(); schemaTackning = null;
        const lines = text.split(/\r?\n/); let inEvent = false; let event = {}; let fullDesc = "";
        for (let i = 0; i < lines.length; i++) {
            let line = lines[i];
            if (line === "BEGIN:VEVENT") { inEvent = true; event = {}; fullDesc = ""; } 
            else if (line === "END:VEVENT") { inEvent = false; processParsedEvent(event, fullDesc); } 
            else if (inEvent) {
                if (line.startsWith("DTSTART")) { event.start = extractDateTime(line); noteraTackning(line); } 
                else if (line.startsWith("DTEND")) { event.end = extractDateTime(line); } 
                else if (line.startsWith("SUMMARY:") || line.startsWith("DESCRIPTION:")) { fullDesc += " " + line; } 
                else if (!line.includes(":")) { fullDesc += " " + line; }
            }
        }
        arkivSammanfoga();   // fyll i dagar som Quinyx släppt, spara de senaste 95
        saveSchedMemory();   // spara permanenta schemaminnet efter varje import
        try { paminnelseSen(); } catch(e){}

        let upserts = [];
        for (let k in db.q) {
            let qd = db.q[k];
            if (qd.arkiv) continue;
            // Deldagsledighet under en halvtimme är rast-/avrundningsbrus, inte frånvaro.
            const MIN_LEDIG_H = 0.5;
            const heldag = !!qd.ledigHeldag && !(qd.ledig_h > 0);
            if (qd.ledig_h >= MIN_LEDIG_H || heldag) {
                let fk_perc, absH;
                if (heldag) {
                    // Hela dagen borta. abs_hours null = heldag enligt isWholeDayAbsence().
                    fk_perc = 100; absH = null; qd.actual_perc = 100;
                } else {
                    let total = qd.work_h + qd.ledig_h; let actual_perc = total > 0 ? (qd.ledig_h / total) * 100 : 100;
                    fk_perc = 0; if (actual_perc >= 100) fk_perc = 100; else if (actual_perc >= 75) fk_perc = 75; else if (actual_perc >= 50) fk_perc = 50; else if (actual_perc >= 25) fk_perc = 25; else fk_perc = 0;
                    qd.actual_perc = actual_perc; absH = qd.ledig_h;
                }
                qd.fk_perc = fk_perc; qd.abs_hours = absH;

                // Quinyx namngav typen? Sätt den direkt. Annars "Åtgärd krävs" så du
                // taggar den själv med ett tryck – flödet kan inte gissa VAB, det ordet
                // finns helt enkelt inte i webcal-flödet.
                const typ = qd.ledigTyp || 'Åtgärd krävs';
                const raw = heldag ? (qd.ledigTyp ? qd.ledigTyp : 'Frånvaro heldag')
                                   : `Frånvaro ${qd.ledig_h.toFixed(2)}h`;

                let existing = db.d[k]; let needsFlag = false;
                if (!existing) { needsFlag = true; } 
                else {
                    const validAbsences = ['Sjuk', 'VAB', 'VAB Belma', 'VAB Wilma', 'Föräldraledig', 'Föräldraledig Belma', 'Föräldraledig Wilma', 'Semester', 'Tjänstledig', 'Sen/tidig'];
                    const hasValidAbsence = existing.abs && validAbsences.some(a => existing.abs.includes(a));
                    // Har du själv markerat dagen som Ledig är det ditt svar – rör den inte.
                    const egetValLedig = existing.src === 'Manual' && existing.abs === 'Ledig';
                    // Dagar där du sålt flaggas numera också: man kan gå hem för VAB mitt
                    // i ett pass och ändå ha sålt före det (31 aug var precis så).
                    if (!hasValidAbsence && !egetValLedig && existing.abs !== 'Åtgärd krävs') needsFlag = true;
                }

                if (needsFlag) {
                    db.d[k] = { st: 'Arbete', s: existing?.s || 0, abs: typ, src: 'Auto', raw: raw, fk_perc: fk_perc, abs_hours: absH, eval: existing?.eval || null, eval_text: '', has_eval_saved: !!existing?.eval };
                    upserts.push({ date_key: k, status: 'Arbete', sales: existing?.s || 0, is_absent: typ, raw_reason: raw, fk_perc: fk_perc, abs_hours: absH, eval_data: existing?.eval || null });
                } else if (existing && existing.src === 'Manual') {
                    // Fyll bara i det som SAKNAS – en dag du själv justerat ska schemat inte
                    // skriva över. abs_hours är null för heldagar, och då är null rätt
                    // värde, inte ett som saknas: förut skrevs varje heldag om vid varje start.
                    const fkSaknas  = existing.fk_perc == null && fk_perc != null;
                    const absSaknas = existing.abs_hours == null && absH != null;
                    if (fkSaknas || absSaknas) {
                         if (fkSaknas) existing.fk_perc = fk_perc;
                         if (absSaknas) existing.abs_hours = absH;
                         upserts.push({ date_key: k, status: existing.st, sales: existing.s, is_absent: existing.abs, raw_reason: existing.raw, fk_perc: existing.fk_perc, abs_hours: existing.abs_hours, eval_data: existing.eval || null });
                    }
                }
            }
        }

        try { Object.keys(db.d).forEach(k => { if (db.q[k]) fkUnderlag(k); }); } catch(e){}
        try { if(!savedBudgets || Object.keys(savedBudgets).length === 0) savedBudgets = JSON.parse(localStorage.getItem('sf_budgets')) || {}; } catch(e){}
        try { if(!savedNotes || savedNotes.length === 0) savedNotes = JSON.parse(localStorage.getItem('sf_notes')) || []; } catch(e){}
        for (let k in db.d) {
            if (!db.d[k].has_eval_saved) {
                const savedEv = localStorage.getItem(`sf_eval_obj_${k}`);
                if (savedEv) { db.d[k].eval = JSON.parse(savedEv); db.d[k].has_eval_saved = true; }
            }
        }
        
        if(sb && upserts.length > 0 && molnHamtadOk) { sb.from('sales_data').upsert(upserts).then(({error}) => { if(error) console.warn("Supabase fel", error); }); }
    } catch(e) { console.warn("Kunde inte hämta data", e); }
}

async function syncData() {
    const btn = document.getElementById('sync-btn'); if(!btn) return;
    const oldTxt = btn.innerHTML; btn.innerHTML = '<span class="material-symbols-rounded">sync</span> Synkar…'; btn.classList.add('synkar');
    scheduleSource = null;
    await loadAllData(); calculateTimeline(); updateDash(); 
    if (viewMode === 'dash') updateDashboardView();
    else if (viewMode === 'absence') renderAbsence();
    setTimeout(() => { btn.innerHTML = oldTxt; btn.classList.remove('synkar'); }, 800);
    if (scheduleSource === 'live') showToast('✅', 'Schemat hämtat direkt från Quinyx', 2200);
    else if (scheduleSource === 'backup') showToast('⚠️', 'Quinyx svarade inte – använde gårdagens schema', 3000);
}

// ==========================================
//  VIEW & STATE LOGIC
// ==========================================
function setMode(mode) {
    if (currentFocusReason && mode !== 'month') { closeFocusMode(true); }
    
    if (!viewDate) viewDate = new Date(realToday); 
    if (!currentWeekStart) currentWeekStart = new Date(realToday);
    
    multiSelectKeys.clear(); 
    closeMonthEdit(); 
    if(numpadTarget) closeNumpad();
    
    viewMode = mode; 
    document.body.classList.remove('mode-dash', 'mode-month', 'mode-absence');
    document.body.classList.add(`mode-${mode}`);
    document.body.classList.toggle('focus-mode-active', !!currentFocusReason);

    ['dash', 'month', 'absence'].forEach(m => {
        const b = document.getElementById(`tab-${m}`);
        if(b) { 
            if(m === mode) b.className = "flex-1 text-[6.5px] font-black uppercase tracking-wider py-1.5 rounded-md transition-all bg-[#0ea5e9] text-white shadow-sm"; 
            else b.className = "flex-1 text-[6.5px] font-black uppercase tracking-wider py-1.5 rounded-md text-slate-500 transition-all hover:bg-slate-200/50"; 
        }
    });

    // Dagens dag visas som ring (ej förvald) – väljs först vid tryck
    
    calculateTimeline(); 
    updateDash();
    
    if (mode === 'dash') { 
        renderWeekSlides(); 
        updateDashboardView(); 
    } else if (mode === 'month') { 
        renderCal(viewDate.getFullYear(), viewDate.getMonth() + 1); 
        updateCalToolbar();
    } else if (mode === 'absence') { 
        renderAbsence(); 
    }
    updateTopTitle();
}

function toggleDashMode() {
    const todayK = getK(realToday);
    const alreadyToday = (viewMode === 'dash' && activeK === todayK);
    activeK = alreadyToday ? null : todayK;   // toggle: markera/avmarkera idag
    currentWeekStart = new Date(realToday);
    const sdo = currentWeekStart.getDay() || 7; 
    currentWeekStart.setDate(currentWeekStart.getDate() - sdo + 1); 
    currentWeekStart.setHours(0,0,0,0);
    viewDate = new Date(realToday); 
    db.b = getBudgetForMonth(viewDate.getFullYear(), viewDate.getMonth() + 1);
    
    if (viewMode !== 'dash') { 
        setMode('dash'); 
    } else {
        calculateTimeline(); 
        renderWeekSlides(); 
        updateDashboardView(); 
        updateTopTitle(); 
        updateTopInfoBar();
        document.querySelectorAll('.vp-cell, .day-cell').forEach(c => { 
            if(activeK && c.dataset.key === activeK) c.classList.add('active-focus'); 
            else c.classList.remove('active-focus'); 
        });
    }
}

function navArrow(dir) {
    if (viewMode === 'month' || viewMode === 'absence') {
        navCal(dir);
    } else if (viewMode === 'dash') {
        navDay(dir);
    }
}

function navDay(offset) {
    multiSelectKeys.clear(); closeMonthEdit(); if(numpadTarget) closeNumpad();
    let baseDate = activeK ? new Date(activeK.split('-')[0], activeK.split('-')[1]-1, activeK.split('-')[2]) : new Date(realToday);
    baseDate.setDate(baseDate.getDate() + offset);
    activeK = getK(baseDate);
    
    let start = new Date(currentWeekStart);
    let end = new Date(currentWeekStart); end.setDate(end.getDate() + 6); end.setHours(23,59,59,999);
    
    if (baseDate < start || baseDate > end) {
        currentWeekStart = new Date(baseDate);
        const sdo = currentWeekStart.getDay() || 7; 
        currentWeekStart.setDate(currentWeekStart.getDate() - sdo + 1); currentWeekStart.setHours(0,0,0,0);
        
        let thursday = new Date(currentWeekStart); thursday.setDate(thursday.getDate() + 3);
        if (thursday.getMonth() !== viewDate.getMonth()) {
            viewDate = new Date(thursday.getFullYear(), thursday.getMonth(), 1);
            db.b = getBudgetForMonth(viewDate.getFullYear(), viewDate.getMonth() + 1);
            calculateTimeline(); updateDash();
        }
        renderWeekSlides();
    } else {
        document.querySelectorAll('.vp-cell').forEach(c => {
            if (c.dataset.key === activeK) c.classList.add('active-focus');
            else c.classList.remove('active-focus');
        });
    }
    updateDashboardView(); updateTopTitle(); updateTopInfoBar();
}

function navCal(offset) {
    multiSelectKeys.clear(); closeMonthEdit(); if(numpadTarget) closeNumpad();
    if (viewMode === 'month' || viewMode === 'absence') { 
        viewDate.setMonth(viewDate.getMonth() + offset); 
        currentWeekStart = new Date(viewDate.getFullYear(), viewDate.getMonth(), 1);
        const sdo = currentWeekStart.getDay() || 7; currentWeekStart.setDate(currentWeekStart.getDate() - sdo + 1); currentWeekStart.setHours(0,0,0,0);
        calculateTimeline(); updateDash(); 
        if (viewMode === 'absence') renderAbsence(); 
    } else if (viewMode === 'dash') { 
        currentWeekStart.setDate(currentWeekStart.getDate() + (offset * 7)); activeK = null; 
        let thursday = new Date(currentWeekStart); thursday.setDate(thursday.getDate() + 3); const majorityMonth = thursday.getMonth();
        if (majorityMonth !== viewDate.getMonth()) {
            viewDate = new Date(thursday.getFullYear(), thursday.getMonth(), 1);
            db.b = getBudgetForMonth(viewDate.getFullYear(), viewDate.getMonth() + 1);
            calculateTimeline(); updateDash();
        }
        renderWeekSlides(); updateDashboardView(); 
    } 
    updateTopTitle();
}

function goToDayFromMonth(k) {
    activeK = k; const parts = k.split('-'); const d = new Date(parts[0], parts[1]-1, parts[2]);
    viewDate = new Date(d.getFullYear(), d.getMonth(), 1); currentWeekStart = new Date(d);
    const sdo = currentWeekStart.getDay() || 7; currentWeekStart.setDate(currentWeekStart.getDate() - sdo + 1); currentWeekStart.setHours(0,0,0,0);
    multiSelectKeys.clear(); closeMonthEdit(); if(numpadTarget) closeNumpad();
    setMode('dash');
}

function syncTodayBlue() {
    const todayK = getK(realToday);
    document.querySelectorAll('.vp-cell').forEach(c => {
        if (c.dataset.key === todayK) c.classList.add('status-today'); // ringen finns alltid
    });
}
function selectDay(k, el, e) {
    e.stopPropagation();
    if (document.body.classList.contains('focus-mode-active')) { focusShowDay(k, el); return; }
    if (viewMode === 'month') {
        if (multiSelectKeys.has(k)) { multiSelectKeys.delete(k); el.classList.remove('active-focus'); } else { multiSelectKeys.add(k); el.classList.add('active-focus'); }
        updateCalToolbar();
    } else {
        const isSameDay = (activeK === k);
        if (isSameDay) { activeK = null; document.querySelectorAll('.vp-cell').forEach(c => c.classList.remove('active-focus')); syncTodayBlue(); if (viewMode === 'dash') { updateDashboardView(); } updateTopInfoBar(); return; }
        activeK = k; document.querySelectorAll('.vp-cell').forEach(c => c.classList.remove('active-focus')); el.classList.add('active-focus'); syncTodayBlue(); if (viewMode === 'dash') { updateDashboardView(); }
    }
    if(numpadTarget) closeNumpad(); updateTopTitle(); updateTopInfoBar();
}

// ==========================================
//  CORE LOGIC (TIMELINE & SYNCS)
// ==========================================
function getCellState(k) { 
    const o = db.d[k] || {}, qData = db.q[k] || {}; 
    if (o.abs && o.abs.includes('Semester')) return 'semester';
    if (o.abs) return 'absent'; 
    if (o.st === 'Ledig') return 'ledig'; 
    if (o.s > 0) return 'worked'; 
    if (qData.start) return 'planned'; 
    return 'unplanned'; 
}

function calculateTimeline() {
    timeline = {};
    for (let offset = -1; offset <= 1; offset++) {
        let tempD = new Date(viewDate.getFullYear(), viewDate.getMonth() + offset, 1);
        let cy = tempD.getFullYear(); let cm = tempD.getMonth() + 1; let daysM = new Date(cy, cm, 0).getDate();
        // Summan av månadens SÄLJTIMMAR (möten och lediga dagar ger 0)
        let tW = 0;
        for(let d=1; d<=daysM; d++) tW += salesHours(`${cy}-${cm}-${d}`);
        if (tW === 0) tW = 21 * 8;   // reserv: ~21 pass á 8 h
        // DAGSMÅLET ÄR EN STEGE, inte ett gemensamt tal. Varje pass svarar på:
        // "vad krävs den här dagen om allt före den går som det står just nu?"
        //   krav(dag) = (budget − sålt före dagen) / (säljtimmar kvar) × dagens timmar
        // Enheten är TIMMAR, inte pass, så en lördag på 6,5 h bär mindre än en
        // måndag på 9,6 h, och ett möte (≤3 h) bär ingenting alls.
        // Säljer du inget stiger kravet framåt, och når du sista passet utan att ha sålt
        // något ligger hela budgeten där. Slår du in en siffra räknas alla senare dagar
        // om direkt, eftersom db.d läses live.
        //
        // VECKOMÅLET får INTE vara summan av stegen – då blir en sen 4-passvecka större
        // än en tidig 6-passvecka. Veckan använder monthPace() i stället, som fördelar
        // månaden jämnt per pass. Två frågor, två formler.
        const rRatio = (typeof getMonthlyBonusReliefRatio === 'function') ? getMonthlyBonusReliefRatio(cy, cm) : 0;
        const budget = getBudgetForMonth(cy, cm);
        let rB = budget, rP = tW;
        let rBr = Math.round(budget * (1 - (rRatio || 0))), rPr = tW;
        let kvarPass = 0;

        // Steg 1 – avslutade dagar: historiskt krav, och räkna av vad som faktiskt såldes.
        for(let d=1; d<=daysM; d++) {
            const k = `${cy}-${cm}-${d}`; const o = db.d[k] || {s:0}; const h = salesHours(k);
            if (new Date(cy, cm-1, d) >= realToday) { if (h > 0) kvarPass++; continue; }
            if (h > 0) {
                const target = rP > 0 ? (rB / rP) * h : 0;
                const targetRelief = rPr > 0 ? (rBr / rPr) * h : 0;
                timeline[k] = { target: Math.max(0, target), targetRelief: Math.max(0, targetRelief) };
                rB -= o.s; rP -= h; rBr -= o.s; rPr -= h;
            } else {
                timeline[k] = { target: 0, targetRelief: 0 };
                rB -= o.s; rBr -= o.s;
            }
        }

        // Steg 2 – idag och framåt: stegen fortsätter. Varje pass visar vad som krävs
        // DEN dagen om allt före går som det står just nu. Har inget sålts stiger kravet
        // framåt, och sista passet bär hela resten. Slår du in en siffra räknas alla
        // senare dagar om direkt, eftersom db.d läses live här.
        for(let d=1; d<=daysM; d++) {
            if (new Date(cy, cm-1, d) < realToday) continue;
            const k = `${cy}-${cm}-${d}`; const o = db.d[k] || {s:0}; const h = salesHours(k);
            if (h > 0) {
                timeline[k] = { target: Math.max(0, rP > 0 ? (rB / rP) * h : 0), targetRelief: Math.max(0, rPr > 0 ? (rBr / rPr) * h : 0) };
                rB -= o.s; rP -= h; rBr -= o.s; rPr -= h;
            } else {
                timeline[k] = { target: 0, targetRelief: 0 };
                rB -= o.s; rBr -= o.s;
            }
        }
    }
}

// Quinyx delar ett pass i en jobbad och en ledig del när du varit borta en del av dagen. Då är tiderna redan kända
// och du behöver bara välja typ. null = heldag, eller inget delat pass i schemat.
function quinyxDel(k){
    const q = db.q[k];
    if (!q || q.ledigHeldag || !(q.ledig_h > 0) || !(q.work_h > 0)) return null;
    return { borta: Math.round(q.ledig_h * 100) / 100, jobbat: Math.round(q.work_h * 100) / 100, plan: q.work_h + q.ledig_h,
             perioder: (q.ledigPeriods || []).slice().sort((a, b) => a.start < b.start ? -1 : 1), start: q.start, end: q.end };
}
window.quinyxDel = quinyxDel;
function pushMatrixSync(k, o) {
    try { if (typeof paminnelseSen === 'function') paminnelseSen(); } catch(e){}
    const old = db.d[k] || {}; const qd = db.q[k] || {};
    const merged = { 
        st: o.st !== undefined ? o.st : (old.st || 'Arbete'), 
        s: o.s !== undefined ? o.s : (old.s || 0), 
        abs: o.abs !== undefined ? o.abs : (old.abs || null), 
        src: o.src !== undefined ? o.src : 'Manual', 
        raw: o.raw !== undefined ? o.raw : (old.raw || ''), 
        fk_perc: o.fk_perc !== undefined ? o.fk_perc : (old.fk_perc || qd.fk_perc || null), 
        abs_hours: o.abs_hours !== undefined ? o.abs_hours : (old.abs_hours || qd.abs_hours || null), 
        eval: old.eval || null, 
        eval_text: old.eval_text || '', 
        has_eval_saved: old.has_eval_saved || false
    };
    // Ny frånvarotyp på en dag som Quinyx delat: timmarna från Quinyx gäller, oavsett var i appen du valde typen.
    // Förut blev dagen heldag så fort typen valdes i kalendern eller i frånvaroarket.
    if (o.abs && o.abs !== 'Ledig' && o.abs !== 'Åtgärd krävs') {
        const del = quinyxDel(k);
        if (!(merged.abs_hours > 0) && del && del.borta >= 0.25) merged.abs_hours = del.borta;
        if (o.fk_perc === undefined) {
            const plan = del ? del.plan : dayHours(k);
            merged.fk_perc = merged.abs_hours > 0 ? fkNiva(Math.min(100, merged.abs_hours / Math.max(plan, merged.abs_hours) * 100)) : 100;
        }
    }
    db.d[k] = merged; calculateTimeline(); updateDash(); 
    if (viewMode === 'dash') updateDashboardView();
    if (k === getK(realToday) && typeof sparaDagSnapshot === 'function') sparaDagSnapshot();
    if (sb) { 
        sb.from('sales_data').upsert({ 
            date_key: k, status: merged.st, sales: merged.s, is_absent: merged.abs, 
            raw_reason: merged.raw, fk_perc: merged.fk_perc, abs_hours: merged.abs_hours, 
            eval_data: merged.eval 
        }).then(({error}) => { if(error) console.warn("Supabase fel", error); }); 
    }
}

// ==========================================
//  RENDERING FUNCTIONS
// ==========================================
// Växla mellan ordinarie och lättat (semester/föräldraledig) mål på dashboarden
let dashRelief = false;
function toggleReliefMode(){ dashRelief = !dashRelief; try{ localStorage.setItem('sf_dash_relief', dashRelief?'1':'0'); }catch(e){} updateDash(); }
window.toggleReliefMode = toggleReliefMode;
try { dashRelief = localStorage.getItem('sf_dash_relief') === '1'; } catch(e){}

// Ett enda dagsmål i hela appen. Lättat läge byter BARA vilket fält vi läser –
// framrullning, "mål nått", grön/röd och streak har exakt samma villkor som normalt.
// I månader utan lättnad är targetRelief === target, så anropet är alltid säkert.
function dayTarget(k){
    const t = timeline[k];
    if (!t) return 0;
    return (dashRelief && t.targetRelief !== undefined) ? t.targetRelief : (t.target || 0);
}

// ============================================================
//  DAGENS LÄGE — mätaren ska svara på EN fråga i taget
//  Att rita basmål och boost i samma båge gjorde att bågen mätte en sak och
//  siffran i mitten en annan. I stället byter mätaren betydelse när du
//  passerar dagsmålet:
//    'jagar'  basmålet inte nått        -> mätaren mäter 0 → dagsmålet
//    'klart'  nått, ingen boost satt    -> full grön ring
//    'boost'  nått och en boost satt    -> mätaren mäter 0 → boosten
//  Båda ytorna (dagskortet och fokusläget) läser härifrån, annars glider de isär.
// ============================================================
function malVy(k){
    const bas = dayTarget(k), boost = boostFor(k), salt = (db.d[k] || {s:0}).s || 0;
    const lage = !(bas > 0) || salt < bas ? 'jagar' : (boost > 0 ? 'boost' : 'klart');
    const paBoost = Math.max(0, salt - bas);              // hur mycket av stretchen som är gjord
    const andel = lage === 'jagar' ? (bas > 0 ? salt/bas : 0)
                : lage === 'klart' ? 1
                : Math.min(1, paBoost / boost);
    return { bas, boost, salt, lage, paBoost, andel };
}

// Firandet spelas bara upp i själva ÖVERGÅNGEN från 'jagar'. Bläddrar du till
// en gammal klarad dag har den aldrig setts som 'jagar', och då händer inget.
let malForra = {}, firarTill = 0, firarTimer = null;
function kollaFirande(k, lage){
    const forra = malForra[k];
    malForra[k] = lage;
    if (forra === 'jagar' && lage !== 'jagar'){
        firarTill = Date.now() + 1600;   // det gröna fasta skenet ska hinna registreras
        if (typeof sfFest === 'function') { const v = malVy(k); sfFest('Dagsmålet klart', v.salt > 0 ? uiKr(v.salt) + ' idag' : ''); }
        if (firarTimer) clearTimeout(firarTimer);
        // Rita om när firandet är över, annars står vyn kvar i festläge.
        firarTimer = setTimeout(() => {
            firarTimer = null;
            updateDashboardView();
            if (document.getElementById('focus-mode')?.classList.contains('is-open')) fmRender();
        }, 1650);
    }
    return Date.now() < firarTill;
}

// Bonusnivåerna som streck på månadsmätaren, och som rad under den. Mätaren
// går till målet (100 %), så nivåer ovanför målet syns bara i raden.
function ritaBonusnivaer(y, m, mal, lattat){
    const g = document.getElementById('g-tiers'), rad = document.getElementById('g-tier-lbl');
    if (!g && !rad) return;
    let steg = [];
    try {
        if (!lonCfg) lonLoad();
        steg = (lattat && typeof lonAdjustedTiers === 'function') ? lonAdjustedTiers(y, m).tiers : lonTiersForMonth(m, y);
        steg = steg.filter(t => Number(t.min) > 0).sort((a, b) => a.min - b.min);
    } catch(e){ steg = []; }
    const k = n => Math.round(n / 1000) + 'k';
    let streck = '';
    steg.forEach(t => {
        const f = mal > 0 ? t.min / mal : 2;
        if (f > 1.001 || f <= 0) return;
        const a = (135 + 270 * f) * Math.PI / 180, c = Math.cos(a), s2 = Math.sin(a);
        streck += `<line x1="${(65 + 47 * c).toFixed(2)}" y1="${(65 + 47 * s2).toFixed(2)}" x2="${(65 + 57 * c).toFixed(2)}" y2="${(65 + 57 * s2).toFixed(2)}" class="g-tier"/>`;
    });
    if (g) g.innerHTML = streck;
    if (rad) rad.innerHTML = steg.map(t => `<span${t.min <= mal * 1.001 ? ' class="in"' : ''}>${t.pct} % <b>${k(t.min)}</b></span>`).join('');
}

// Snitt per dag med försäljning, för en hel månad.
// Dag som räknas i snittet per pass: du sålde något, eller jobbade ett säljpass utan att sälja. En nolla är också ett
// resultat – utan den blev snittet och prognosen för höga. Möten, lediga dagar och hel frånvaro räknas inte.
function raknasISnitt(k){
    const o = db.d[k] || {}, q = db.q[k] || {};
    if (o.s > 0) return true;
    if (!q.start || o.st === 'Ledig' || o.abs === 'Ledig' || isMeetingDay(k)) return false;
    return !(o.abs && isWholeDayAbsence(k));
}
function snittPerPass(y, m){
    const dim = new Date(y, m, 0).getDate(); let sum = 0, n = 0;
    for (let d = 1; d <= dim; d++){ const k = `${y}-${m}-${d}`; if (new Date(y, m - 1, d) < realToday && raknasISnitt(k)){ sum += (db.d[k] || {}).s || 0; n++; } }
    return n ? sum / n : 0;
}

function updateDash() { 
    db.b = getBudgetForMonth(viewDate.getFullYear(), viewDate.getMonth() + 1);
    const cm = viewDate.getMonth() + 1, cy = viewDate.getFullYear(); let tS = 0, dP = 0, tP = 0, rW = 0; const daysM = new Date(cy, cm, 0).getDate();
    // Prognosen bygger på AVSLUTADE dagar. Förut räknades dagens försäljning in
    // i snittet som om dagen vore slut: första dagen i månaden blev prognosen
    // bara "det du sålt hittills × antal pass", och den svängde hela dagen.
    let sAvsl = 0, dAvsl = 0, sIdag = 0, idagPass = false;
    for(let d=1; d<=daysM; d++) { const k = `${cy}-${cm}-${d}`; const o = db.d[k] || {s:0}; const qData = db.q[k] || {}; const dObj = new Date(cy, cm-1, d);
        tS += o.s; if (o.s > 0) dP++;
        const arIdag = dObj.getTime() === realToday.getTime();
        if (dObj < realToday) { sAvsl += o.s; if (raknasISnitt(k)) dAvsl++; } else if (arIdag) sIdag = o.s;
        if ((qData.start || o.s > 0) && !isMeetingDay(k)) { tP++; if (dObj >= realToday) rW++; if (arIdag) idagPass = true; } }
    const monthlyPerc = db.b > 0 ? Math.round((tS/db.b)*100) : 0;
    // Snittet per pass: månadens avslutade dagar. Har månaden inga än (första
    // säljdagen) lånas förra månadens snitt – annars blev 500 kr vid tio på
    // morgonen en prognos på 8 000 kr för hela månaden.
    let avg = dAvsl ? (sAvsl / dAvsl) : 0;
    if (!avg) { const f = new Date(cy, cm-2, 1); avg = snittPerPass(f.getFullYear(), f.getMonth()+1); }
    if (!avg) avg = dP ? (tS / dP) : 0;
    // Dagen räknas som det högsta av vad du sålt hittills och snittet – en
    // halv dag ska inte dra ner prognosen, en stark dag ska få synas.
    const prognos = sAvsl + (idagPass ? Math.max(sIdag, avg) : sIdag) + avg * Math.max(0, rW - (idagPass ? 1 : 0));

    // Lättnad (semester/föräldraledig) – växla mellan ordinarie och lättat mål
    const reliefRatio = (typeof getMonthlyBonusReliefRatio === 'function') ? getMonthlyBonusReliefRatio(cy, cm) : 0;
    const useRelief = dashRelief && reliefRatio > 0;
    const effBudget = useRelief ? Math.round(db.b * (1 - reliefRatio)) : db.b;
    // Samma källa som dagskortet: den progressiva framrullningen i calculateTimeline().
    // Lediga dagar ger 0 i båda lägena.
    const effTarget = dayTarget(getK(realToday));
    const rPill = document.getElementById('d-relief-toggle');
    const topSectionEl = document.querySelector('.top-section');
    if (rPill) {
        if (reliefRatio > 0) {
            rPill.classList.remove('hidden');
            rPill.classList.toggle('is-on', useRelief);
            rPill.innerText = useRelief
                ? `Lättat −${Math.round(reliefRatio*100)} %`
                : `Visa lättat −${Math.round(reliefRatio*100)} %`;
            if (topSectionEl) topSectionEl.classList.add('has-relief');
        } else { rPill.classList.add('hidden'); if (topSectionEl) topSectionEl.classList.remove('has-relief'); }
    }

    const bValEl = document.getElementById('d-budget-val'); if(bValEl) bValEl.innerText = effBudget.toLocaleString('sv-SE') + " kr";
    const maxK = Math.round(effBudget / 1000); const maxLbl = document.getElementById('g-max-lbl'); if (maxLbl) maxLbl.innerText = maxK;
    // En decimal, som dagskortet – annars stod samma mål som "12 k" här och "11.7 k" där.
    const tgtEl = document.getElementById('d-today-target'); if(tgtEl) tgtEl.innerText = effTarget > 0 ? (effTarget/1000).toFixed(1) + " k" : "0 k";
    const avgEl = document.getElementById('d-avg-val'); if(avgEl) avgEl.innerText = (avg/1000).toFixed(1) + " k"; 
    // Snitt/pass som KRÄVS: det som återstår av målet delat på passen som är kvar
    // (dagens pass räknas med). Dagens krav syns redan i dagkortets mätare.
    const kravEl = document.getElementById('d-krav-pass');
    if (kravEl) kravEl.innerText = tS >= effBudget && effBudget > 0 ? "✓" : (rW > 0 ? ((effBudget - tS) / rW / 1000).toFixed(1) + " k" : "—");
    ritaBonusnivaer(cy, cm, effBudget, useRelief);
    const mainValEl = document.getElementById('h-main-val'); if(mainValEl) mainValEl.innerText = (tS/1000).toFixed(1) + " k";
    const leftEl = document.getElementById('d-work-left'); if(leftEl) leftEl.innerText = `${rW}`;
    const totEl = document.getElementById('d-work-total'); if(totEl) totEl.innerText = `${tP}`; 
    const kvarEl = document.getElementById('d-kvar'); if(kvarEl) kvarEl.innerText = Math.max(0, Math.round((effBudget - tS)/1000)) + " k";
    
    const hCirc = document.getElementById('h-circle-prog'); 
    const effPerc = effBudget > 0 ? Math.round((tS/effBudget)*100) : 0;
    const percEl2 = document.getElementById('h-perc-val'); if(percEl2) percEl2.innerText = effPerc + "%";
    if(hCirc) {
        const isTopReached = tS >= effBudget && effBudget > 0;
        hCirc.style.strokeDashoffset = 326.7 - ((Math.min(effPerc, 100) / 100) * (326.7 * 0.75));
        hCirc.style.stroke = isTopReached ? 'var(--pos)' : 'var(--ck-cy, var(--neg))';
        hCirc.style.filter = isTopReached ? 'drop-shadow(0 0 8px rgba(61,220,151,0.6))' : 'drop-shadow(0 0 7px rgba(70,208,239,0.55))';
    }
    
    const progStr = Math.round(prognos/1000); 
    const progEl = document.getElementById('d-prog'); if(progEl) { progEl.innerText = progStr + " k"; progEl.style.color = progStr >= (effBudget/1000) ? 'var(--pos)' : 'var(--neg)'; }
    const statEl = document.getElementById('d-status'); if(statEl) { statEl.innerText = progStr >= (effBudget/1000) ? "I FAS" : "EFTER"; statEl.style.color = progStr >= (effBudget/1000) ? 'var(--pos)' : 'var(--neg)'; }
    
    if(viewMode === 'month') renderCal(cy, cm); else if(viewMode === 'dash') { renderWeekSlides(); updateDashboardView(); } else if(viewMode === 'absence') renderAbsence();
    updateTopTitle(); updateTopInfoBar();
}

function updateTopTitle() {
    const titleEl = document.getElementById('dynamic-view-title'); const months = ['Januari', 'Februari', 'Mars', 'April', 'Maj', 'Juni', 'Juli', 'Augusti', 'September', 'Oktober', 'November', 'December'];
    if (titleEl) {
        if (viewMode === 'dash') {
            if (activeK) { const p = activeK.split('-'); const d = new Date(p[0], p[1]-1, p[2]); titleEl.innerText = `${d.getDate()} ${months[d.getMonth()].toUpperCase()} ${d.getFullYear()}`; } else { titleEl.innerText = `VECKA ${getWeekNumber(currentWeekStart)} - ${currentWeekStart.getFullYear()}`; }
        } else { titleEl.innerText = `${months[viewDate.getMonth()].toUpperCase()} ${viewDate.getFullYear()}`; }
    }
    const topMonthLbl = document.getElementById('top-month-lbl'); if (topMonthLbl) { topMonthLbl.innerText = `${months[viewDate.getMonth()].toUpperCase()} ${viewDate.getFullYear()}`; }
}

function updateTopInfoBar() {
    const infoTextEl = document.getElementById('top-info-text'); const infoBarEl = document.getElementById('top-info-bar'); if(!infoTextEl || !infoBarEl) return;
    let forceNextShift = (viewMode === 'dash' || viewMode === 'absence'); let displayDay = null;
    if (!forceNextShift && viewMode === 'month' && multiSelectKeys.size === 1) { displayDay = Array.from(multiSelectKeys)[0]; }
    
    const daysShort = ['Sön', 'Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör']; 
    const emObj = { 'Sjuk': '🤒', 'VAB': '👶', 'Föräldraledig': '🍼', 'Semester': '✈️', 'Tjänstledig': '🏢', 'Åtgärd krävs': '⚠️' };
    let newHTML = ""; let isActiveShiftNow = false;
    let now = new Date();

    if (displayDay) {
        const o = db.d[displayDay] || {s:0}; const qData = db.q[displayDay] || {}; const state = getCellState(displayDay);
        const dObj = new Date(displayDay.split('-')[0], displayDay.split('-')[1]-1, displayDay.split('-')[2]); const dayName = daysShort[dObj.getDay()].toUpperCase(); const dDate = `${dObj.getDate()}/${dObj.getMonth()+1}`;
        const isToday = dObj.getTime() === realToday.getTime(); 
        
        let startH = qData.start ? parseInt(qData.start.split(':')[0]) : 10;
        let startM = qData.start ? parseInt(qData.start.split(':')[1]) : 0;
        let endH = qData.end ? parseInt(qData.end.split(':')[0]) : 19;
        let endM = qData.end ? parseInt(qData.end.split(':')[1]) : 0;
        
        let shiftStart = new Date(dObj.getFullYear(), dObj.getMonth(), dObj.getDate(), startH, startM);
        let shiftEnd = new Date(dObj.getFullYear(), dObj.getMonth(), dObj.getDate(), endH, endM);

        if (isToday && qData.start && !o.abs && state !== 'ledig' && state !== 'semester' && state !== 'unplanned' && now >= shiftStart && now < shiftEnd) { 
            isActiveShiftNow = true; 
        }

        if (o.abs) { 
            let bKey = o.abs.split(' ')[0]; 
            let emoji = emObj[bKey] || '⚠️';
            let txt = `${emoji} ${o.abs.toUpperCase()}`;
            if (o.abs_hours && o.abs !== 'Åtgärd krävs') { 
                let totalH = qData.work_h ? (qData.work_h + o.abs_hours) : o.abs_hours; let actualP = totalH > 0 ? Math.round((o.abs_hours / totalH) * 100) : 100; txt += ` • ${o.abs_hours.toFixed(2).replace('.00','')}h • ${actualP}% FK`; 
            } 
            newHTML = `<span class="text-rose-400 font-bold">${dayName} ${dDate}</span> <span class="text-white/20">|</span> <span class="text-white">${txt}</span>`; 
        } else if (qData.start && !o.abs) { newHTML = `<span class="text-[#38bdf8] font-bold">${dayName} ${dDate}</span> <span class="text-white/20">|</span> <span class="text-white">PASS ${qData.start.substring(0,5)}-${qData.end.substring(0,5)}</span>`; } else if (state === 'ledig' || state === 'unplanned') { newHTML = `<span class="text-slate-400 font-bold">${dayName} ${dDate}</span> <span class="text-white/20">|</span> <span class="text-slate-300">🏠 LEDIG</span>`; } else { newHTML = `<span class="text-slate-400 font-bold">${dayName} ${dDate}</span> <span class="text-white/20">|</span> <span class="text-slate-400">INGEN DATA</span>`; }
    } else {
        let nextShiftDate = null; let cDate = new Date(realToday);
        
        for(let i=0; i<30; i++) { 
            const k = getK(cDate); const qData = db.q[k] || {}; const state = getCellState(k); 
            let isToday = cDate.getTime() === realToday.getTime();
            
            let endH = qData.end ? parseInt(qData.end.split(':')[0]) : 19;
            let endM = qData.end ? parseInt(qData.end.split(':')[1]) : 0;
            let shiftEnd = new Date(cDate.getFullYear(), cDate.getMonth(), cDate.getDate(), endH, endM);
            
            if (qData.start && state !== 'absent' && state !== 'ledig' && state !== 'semester') { 
                if (isToday && now >= shiftEnd) {
                } else {
                    nextShiftDate = new Date(cDate); 
                    break; 
                }
            } 
            cDate.setDate(cDate.getDate() + 1); 
        }
        
        if (nextShiftDate) {
            const k = getK(nextShiftDate); const qData = db.q[k]; const o = db.d[k] || {}; const state = getCellState(k); const dayName = daysShort[nextShiftDate.getDay()].toUpperCase(); const dDate = `${nextShiftDate.getDate()}/${nextShiftDate.getMonth()+1}`; let prefix = (nextShiftDate.getTime() === realToday.getTime()) ? 'IDAG' : 'NÄSTA PASS';
            const isToday = nextShiftDate.getTime() === realToday.getTime(); 
            
            let startH = qData.start ? parseInt(qData.start.split(':')[0]) : 10;
            let startM = qData.start ? parseInt(qData.start.split(':')[1]) : 0;
            let endH = qData.end ? parseInt(qData.end.split(':')[0]) : 19;
            let endM = qData.end ? parseInt(qData.end.split(':')[1]) : 0;
            let shiftStart = new Date(nextShiftDate.getFullYear(), nextShiftDate.getMonth(), nextShiftDate.getDate(), startH, startM);
            let shiftEnd = new Date(nextShiftDate.getFullYear(), nextShiftDate.getMonth(), nextShiftDate.getDate(), endH, endM);

            if (isToday && qData.start && !o.abs && state !== 'ledig' && state !== 'semester' && state !== 'unplanned' && now >= shiftStart && now < shiftEnd) { 
                isActiveShiftNow = true; 
            }
            newHTML = `<span class="text-[#38bdf8] font-bold">${prefix}</span> <span class="text-white/20">|</span> <span class="text-white">${dayName} ${dDate} • ${qData.start.substring(0,5)}-${qData.end.substring(0,5)}</span>`;
        } else { newHTML = `<span class="text-slate-400">INGA PLANERADE PASS HITTADES</span>`; }
    }
    if (infoTextEl.innerHTML !== newHTML) { infoTextEl.innerHTML = newHTML; infoTextEl.classList.remove('animate-info-pop'); void infoTextEl.offsetWidth; infoTextEl.classList.add('animate-info-pop'); }
    if (isActiveShiftNow) { infoBarEl.classList.add('active-info-pulse'); } else { infoBarEl.classList.remove('active-info-pulse'); }
}

function updateDashboardView() {
    const dashInner = document.getElementById('dash-inner-card');
    if (!dashInner) return;

    const dashTab = document.getElementById('tab-dash'); 
    if (dashTab) dashTab.innerText = activeK ? 'DAG' : 'VECKA';
    
    let dTarget = 0, dSales = 0, dDiff = 0;
    let dagBoost = 0, malVisat = 0;   // boost = personlig stretch ovanpå basmålet 
    let title = "", subtitle = "", statusText = "VÄLJ DAG"; 
    let showActions = false, absType = null, isReached = false, isActiveNow = false;

    if (activeK) {
        const parts = activeK.split('-'); const dObj = new Date(parts[0], parts[1]-1, parts[2]); const o = db.d[activeK] || {s:0}; const qData = db.q[activeK] || {};
        const daysLong = ['Söndag', 'Måndag', 'Tisdag', 'Onsdag', 'Torsdag', 'Fredag', 'Lördag']; const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
        title = `${daysLong[dObj.getDay()]} ${dObj.getDate()} ${months[dObj.getMonth()]}`; subtitle = qData.start ? `${qData.start.substring(0,5)} — ${qData.end.substring(0,5)}` : 'Inga tider';
        dTarget = dayTarget(activeK);
        dSales = o.s || 0; absType = o.abs;
        // Basmålet avgör om dagen är vunnen. Boosten lägger sig ovanpå och styr bara
        // vad mätaren siktar mot – en grön dag förblir grön.
        dagBoost = boostFor(activeK);
        malVisat = dTarget + dagBoost;
        dDiff = dSales - malVisat;
        
        const state = getCellState(activeK);
        if (state === 'absent') statusText = absType.toUpperCase(); else if (state === 'semester') statusText = 'SEMESTER'; else if (state === 'ledig' || state === 'unplanned') statusText = 'LEDIG'; else if (isMeetingDay(activeK)) statusText = 'MÖTE'; else statusText = 'ARBETSPASS';
        showActions = true; isReached = dTarget > 0 && dSales >= dTarget;

        const isToday = dObj.getTime() === realToday.getTime(); 
        let now = new Date();
        let isPastShift = dObj.getTime() < realToday.getTime();
        
        if (isToday) {
            let endH = qData.end ? parseInt(qData.end.split(':')[0]) : 19;
            let endM = qData.end ? parseInt(qData.end.split(':')[1]) : 0;
            let shiftEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endH, endM);
            if (now >= shiftEnd) isPastShift = true;
        }

        if (isToday && qData.start && !o.abs && state !== 'ledig' && state !== 'semester' && state !== 'unplanned') { 
            let startH = parseInt(qData.start.split(':')[0]||10); let startM = parseInt(qData.start.split(':')[1]||0);
            let endH = parseInt(qData.end.split(':')[0]||19); let endM = parseInt(qData.end.split(':')[1]||0);
            let shiftStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startH, startM);
            let shiftEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endH, endM);

            if (now >= shiftStart && now < shiftEnd) { isActiveNow = true; }
            if (now >= shiftEnd && !o.has_eval_saved && !window.evalPromptedToday) {
                window.evalPromptedToday = true;
                setTimeout(openEvalModal, 1500);
            }
        }

        const halfBtnDay = document.getElementById('btn-week-half'); if (halfBtnDay) halfBtnDay.classList.add('hidden');
        const btnEval = document.getElementById('btn-trigger-eval');
        if (btnEval) {
            if (qData.start && state !== 'ledig' && state !== 'semester') { 
                btnEval.classList.remove('hidden'); btnEval.classList.add('flex');
                if(o.has_eval_saved || (o.eval && Object.keys(o.eval).length > 0)) {
                    btnEval.innerText = "✅"; btnEval.classList.remove('eval-needs-action');
                } else { 
                    btnEval.innerText = "✏️";
                    if (isPastShift) btnEval.classList.add('eval-needs-action');
                    else btnEval.classList.remove('eval-needs-action');
                }
            } else { btnEval.classList.add('hidden'); btnEval.classList.remove('flex'); }
        }

        const actsGrid = document.getElementById('dash-actions-grid'); 
        const stdActions = `<div class="absolute inset-0 flex gap-0.5 p-0.5 bg-slate-50"><button onclick="handleDashAction('Arbete')" class="flex-1 text-[16px] bg-white hover:bg-slate-50 border border-slate-100 rounded-[10px] active:scale-95 flex items-center justify-center transition-colors shadow-sm drop-shadow-sm">⚒️</button><button onclick="handleDashAction('Ledig')" class="flex-1 text-[16px] bg-white hover:bg-slate-50 border border-slate-100 rounded-[10px] active:scale-95 flex items-center justify-center transition-colors shadow-sm drop-shadow-sm">🏠</button><button onclick="handleDashAction('Semester')" class="flex-1 text-[16px] bg-white hover:bg-slate-50 border border-slate-100 rounded-[10px] active:scale-95 flex items-center justify-center transition-colors shadow-sm drop-shadow-sm">✈️</button><button onclick="handleDashAction('Sjuk')" class="flex-1 text-[16px] bg-white hover:bg-slate-50 border border-slate-100 rounded-[10px] active:scale-95 flex items-center justify-center transition-colors shadow-sm drop-shadow-sm">🤒</button><button onclick="handleDashAction('VAB')" class="flex-1 text-[16px] bg-white hover:bg-slate-50 border border-slate-100 rounded-[10px] active:scale-95 flex items-center justify-center transition-colors shadow-sm drop-shadow-sm">👶</button><button onclick="handleDashAction('Föräldraledig')" class="flex-1 text-[16px] bg-white hover:bg-slate-50 border border-slate-100 rounded-[10px] active:scale-95 flex items-center justify-center transition-colors shadow-sm drop-shadow-sm">🍼</button></div>`;
        if (actsGrid) {
            if (absType === 'VAB' || absType === 'Föräldraledig') { actsGrid.innerHTML = `<div class="p-0.5 bg-slate-50 w-full h-full flex gap-1"><button onclick="triggerChildSelection('${absType}', 'dash')" class="w-full h-full bg-[#fef3c7] hover:bg-[#fde68a] text-[#d97706] font-black text-[10px] rounded-[10px] border border-[#fcd34d] shadow-sm flex items-center justify-center uppercase tracking-widest active:scale-95 transition-transform">⚠️ Välj Barn</button></div>`; } else { actsGrid.innerHTML = stdActions; }
        }
        
        const statusMetaEl = document.getElementById('dash-status-meta');
        if (statusMetaEl) {
            let metaText = ""; if (absType && o.abs_hours && absType !== 'Åtgärd krävs') { let totalH = qData.work_h ? (qData.work_h + o.abs_hours) : o.abs_hours; let actualP = totalH > 0 ? Math.round((o.abs_hours / totalH)*100) : 100; metaText = `${o.abs_hours.toFixed(2).replace('.00','')}h | ${actualP}% (${o.fk_perc || 0}%)`; } 
            statusMetaEl.innerText = metaText;
        }
    } else {
        let wPass = 0; const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Maj', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dec'];
        // Veckokortet visar BARA den månad som står i toppen. En vecka som spänner över ett
        // månadsskifte hör till två budgetar, och då går summan inte att jämföra med något.
        // De dagarna är nedtonade i veckoremsan (.vp-other-month) – blurren betyder alltså
        // exakt "räknas mot nästa månad, inte här".
        // Varje kommande pass bidrar med månadens jämna TIMTAKT gånger sina egna
        // timmar, inte med sitt eget stegvärde. Då väger en lång vecka tyngre än en
        // kort, och en helg mindre än en vardag. Passerade dagar bidrar med sitt
        // historiska krav. Möten ger 0 timmar och räknas inte som pass.
        const pace = monthPace(viewDate.getFullYear(), viewDate.getMonth() + 1);
        let firstIn = null, lastIn = null;
        for(let i=0; i<7; i++) {
            const cd = new Date(currentWeekStart); cd.setDate(currentWeekStart.getDate() + i);
            if (cd.getMonth() !== viewDate.getMonth() || cd.getFullYear() !== viewDate.getFullYear()) continue;
            if (!firstIn) firstIn = new Date(cd);
            lastIn = new Date(cd);
            const k = getK(cd); const state = getCellState(k);
            dSales += (db.d[k]?.s || 0);
            if(state === 'worked' || state === 'planned') {
                if (isMeetingDay(k)) continue;                       // möte: varken mål eller pass
                dTarget += (cd < realToday ? dayTarget(k) : pace * salesHours(k));
                wPass++;
            }
        }
        const startD = firstIn || new Date(currentWeekStart);
        const endD = lastIn || new Date(currentWeekStart);
        dDiff = dSales - dTarget; title = `VECKA ${getWeekNumber(currentWeekStart)}`;
        // Klipps veckan av ett månadsskifte kan bara en dag bli kvar – då räcker ett datum.
        const sammaDag = startD.getTime() === endD.getTime();
        subtitle = sammaDag
            ? `${startD.getDate()} ${months[startD.getMonth()]} (${wPass} Pass)`
            : `${startD.getDate()} ${months[startD.getMonth()]} - ${endD.getDate()} ${months[endD.getMonth()]} (${wPass} Pass)`;
        statusText = "VÄLJ DAG..."; showActions = false; absType = null; isReached = dTarget > 0 && dSales >= dTarget;
        dagBoost = 0; malVisat = dTarget;   // veckokortet har ingen boost
        // Delad vecka: knapp som växlar till den andra månadens halva
        const halfBtn = document.getElementById('btn-week-half');
        if (halfBtn) {
            const other = otherWeekHalf();
            if (other) {
                const f = other.days[0], l = other.days[other.days.length - 1];
                halfBtn.innerText = (f.getTime() === l.getTime())
                    ? `${f.getDate()} ${months[f.getMonth()]} ›`
                    : `${f.getDate()}–${l.getDate()} ${months[l.getMonth()]} ›`;
                halfBtn.classList.remove('hidden');
            } else halfBtn.classList.add('hidden');
        }
        const statusMetaEl = document.getElementById('dash-status-meta'); if(statusMetaEl) statusMetaEl.innerText = "";
        const btnEval = document.getElementById('btn-trigger-eval'); if(btnEval) btnEval.classList.add('hidden');
    }

    const titleEl = document.getElementById('dash-title'); if(titleEl) titleEl.innerText = title.toUpperCase(); 
    const subtitleEl = document.getElementById('dash-subtitle'); if(subtitleEl) subtitleEl.innerText = subtitle; 
    const statusTextEl = document.getElementById('dash-status-text'); if(statusTextEl) statusTextEl.innerText = statusText;
    // Samma tre lägen som fokusläget, ur malVy(). Mätaren mäter dagsmålet tills
    // det är klart, och byter sedan till att mäta boosten – aldrig båda samtidigt.
    // Veckokortet har ingen boost och hamnar alltid i 'jagar' eller 'klart'.
    const vy = activeK ? malVy(activeK)
                       : { bas: dTarget, boost: 0, salt: dSales, paBoost: Math.max(0, dSales - dTarget),
                           lage: (dTarget > 0 && dSales >= dTarget) ? 'klart' : 'jagar',
                           andel: dTarget > 0 ? dSales/dTarget : 0 };
    const firar = activeK ? kollaFirande(activeK, vy.lage) : false;

    const lblTgt = document.getElementById('dash-lbl-target');
    if (lblTgt) lblTgt.innerText = !activeK ? (vy.lage === 'klart' ? "VECKOMÅL ✓" : "VECKOMÅL")
                                 : vy.lage === 'boost' ? "BOOST"
                                 : vy.lage === 'klart' ? "DAGSMÅL ✓" : "DAGSMÅL";
    const valTargetEl = document.getElementById('dash-val-target');
    if (valTargetEl) valTargetEl.innerText = vy.lage === 'boost'
        ? "+" + (vy.boost/1000).toFixed(1) + " k"
        : (vy.bas/1000).toFixed(1) + " k";

    // I boostläge visar stora siffran vad du gjort PÅ boosten, så att båge och
    // siffra mäter samma sak. ⚡ före talet markerar att det inte är totalen.
    const salesEl = document.getElementById('dash-val-sales');
    if (salesEl) {
        const boostLage = vy.lage === 'boost' && !firar;
        salesEl.innerText = firar ? "KLART" : ((boostLage ? vy.paBoost : dSales)/1000).toFixed(1) + " k";
        salesEl.classList.toggle('is-boost', boostLage);
        salesEl.style.color = boostLage ? '' : (isReached ? 'var(--pos)' : (dTarget > 0 ? 'var(--neg)' : 'var(--sting-blue)'));
    }

    const diffLbl = document.getElementById('dash-lbl-diff');
    if (diffLbl) diffLbl.innerText = vy.lage === 'jagar' ? "DIFF" : (vy.lage === 'klart' ? "ÖVER" : (dDiff >= 0 ? "ÖVER" : "KVAR"));
    const diffEl = document.getElementById('dash-val-diff');
    if (diffEl) {
        // DIFF måste följa samma mål som mätaren. I 'jagar' räknas mot dagsmålet
        // även om en boost råkar ligga kvar sedan tidigare (t.ex. att målet höjts
        // efteråt), annars visar den ett underskott mot ett mål som inte gäller.
        const visa = vy.lage === 'jagar' ? (vy.salt - vy.bas)
                   : vy.lage === 'klart' ? vy.paBoost : dDiff;
        // "KVAR -1.4 k" läser fel. Är etiketten KVAR visas beloppet positivt;
        // tecknet hör till DIFF och ÖVER.
        const kvarLage = diffLbl && diffLbl.innerText === "KVAR";
        diffEl.innerText = kvarLage ? (Math.abs(visa)/1000).toFixed(1) + " k"
                                    : (visa >= 0 ? "+" : "") + (visa/1000).toFixed(1) + " k";
        diffEl.style.color = (kvarLage || visa < 0) ? "var(--neg)" : "var(--sting-blue)";
    }

    // Kortet ska SÄGA att dagsmålet är klart, inte bara antyda det med glöden.
    // Frånvarotexten äger raden när den finns och skrivs om vid varje rendering.
    const smeta = document.getElementById('dash-status-meta');
    if (smeta && activeK && vy.lage !== 'jagar' && !smeta.innerText.trim()) smeta.innerText = "✓ DAGSMÅL KLART";

    const p = Math.round(Math.max(0, Math.min(1, firar ? 1 : vy.andel)) * 100);
    const valPercEl = document.getElementById('dash-val-perc');
    if (valPercEl) {
        const klartText = firar || vy.lage === 'klart';
        valPercEl.innerText = klartText ? "KLART" : p + "%";
        valPercEl.classList.toggle('is-klart', klartText);
    }

    const g = document.getElementById('dash-gauge-prog');
    if (g) {
        g.style.strokeDashoffset = 283 - ((p / 100) * 212);
        g.classList.toggle('is-boost', vy.lage === 'boost' && !firar);
        g.style.stroke = (vy.lage === 'boost' && !firar) ? ''
                       : (isReached || firar ? 'var(--pos)' : (vy.bas > 0 ? 'var(--neg)' : 'var(--sting-blue)'));
    }

    // Boost-pillen: dyker upp först när dagens mål är nått, och kommer tillbaka
    // varje gång du klarat även den höjda ribban.
    const bBtn = document.getElementById('btn-boost');
    if (bBtn) {
        const kanBoosta = !!activeK && isReached && !absType;
        if (kanBoosta) {
            const niva = dagBoost > 0 ? Math.round(dagBoost / boostStep) : 0;
            const klar = dSales >= malVisat;
            // Kort text: pillen delar rad med dagens rubrik, och en lång text
            // bryter "FREDAG 4 SEP" till två rader.
            bBtn.innerHTML = klar
                ? `⚡ +${Math.round(boostStep/1000)}k${niva ? ` <b>×${niva}</b>` : ''}`
                : `⚡ <b>×${niva}</b>`;
            bBtn.classList.toggle('is-jagar', !klar);
            bBtn.classList.remove('hidden');
        } else bBtn.classList.add('hidden');
    }
    
    const badgeEl = document.getElementById('dash-abs-badge');
    if (badgeEl) {
        if (absType) { const em = { 'Sjuk': '🤒', 'VAB': '👶', 'VAB Belma': '👶', 'VAB Wilma': '👶', 'Föräldraledig': '🍼', 'Föräldraledig Belma': '🍼', 'Föräldraledig Wilma': '🍼', 'Semester': '✈️', 'Tjänstledig': '🏢', 'Åtgärd krävs': '⚠️' }; let bKey = absType.split(' ')[0]; badgeEl.innerText = em[absType] || em[bKey] || '•'; badgeEl.classList.remove('hidden'); badgeEl.className = `absolute top-0 right-2 w-7 h-7 rounded-full border-2 border-white shadow-md flex items-center justify-center text-[14px] z-20 ${absType.includes('Semester') ? 'bg-teal-100 text-teal-600' : (absType.includes('VAB') ? 'bg-amber-100 text-amber-600' : (absType.includes('Föräldraledig') ? 'bg-purple-100 text-purple-600' : (absType === 'Åtgärd krävs' ? 'bg-rose-500 text-white border-none' : 'bg-rose-100 text-rose-600')))}`; } 
        else { badgeEl.classList.add('hidden'); }
    }

    const acts = document.getElementById('dash-actions'); 
    if (acts) {
        if (showActions) { acts.classList.remove('opacity-0', 'pointer-events-none', 'h-0', 'mt-0'); acts.classList.add('opacity-100', 'pointer-events-auto', 'h-[42px]', 'mt-1'); } 
        else { acts.classList.remove('opacity-100', 'pointer-events-auto', 'h-[42px]', 'mt-1'); acts.classList.add('opacity-0', 'pointer-events-none', 'h-0', 'mt-0'); }
    }
    
    const scannerLayer = document.getElementById('cyber-scanner-layer');
    if (dashInner) { dashInner.classList.remove('goal-ambient', 'red-cyber', 'blue-cyber', 'boost-ambient'); }
    if (g) { g.classList.remove('goal-ambient-gauge', 'red-cyber-gauge', 'blue-cyber-gauge', 'boost-ambient-gauge'); }
    if (scannerLayer) { scannerLayer.style.display = 'none'; scannerLayer.classList.toggle('boost-scan', vy.lage === 'boost' && !firar); }
    
    if (activeK && viewMode === 'dash') {
        // Boostläget vinner över både den gröna glöden och den blå passkannern.
        // En boostad dag är per definition redan vunnen, och boosten är det
        // läge du vill se när du är i det.
        if (vy.lage === 'boost' && !firar) {
            if(dashInner) dashInner.classList.add('boost-ambient');
            if(g) g.classList.add('boost-ambient-gauge');
            if(scannerLayer) scannerLayer.style.display = 'block';
        } else if (isActiveNow) { 
            if(scannerLayer) scannerLayer.style.display = 'block'; 
            if(g) g.classList.add('blue-cyber-gauge'); 
            if(dashInner) dashInner.classList.add('blue-cyber'); 
        } else if (isReached) { 
            if(dashInner) dashInner.classList.add('goal-ambient'); 
            if(g) g.classList.add('goal-ambient-gauge'); 
        } else if (dTarget > 0) { 
            if(dashInner) dashInner.classList.add('red-cyber'); 
            if(g) g.classList.add('red-cyber-gauge'); 
        }
    }
}

function createSliderCell(cd, k) {
    const o = db.d[k] || {s:0}, tTarget = dayTarget(k), qData = db.q[k] || {};
    const isPast = cd < realToday, isToday = cd.getTime() === realToday.getTime(), state = getCellState(k);
    
    let cls = 'vp-cell';
    // En vecka kan spänna över ett månadsskifte. Dagar utanför den månad som visas i
    // toppen räknas mot sin EGEN månads budget, så de tonas ned. viewDate följer veckans
    // torsdag (se navDay), alltså kan aldrig hela veckan hamna utanför.
    if (cd.getMonth() !== viewDate.getMonth() || cd.getFullYear() !== viewDate.getFullYear()) cls += ' vp-other-month';
    if (o.abs) { cls += ' type-unplanned'; } 
    else if (state === 'ledig' || state === 'unplanned') { cls += ' type-unplanned'; } 
    else if (qData.start) { cls += ' type-planned'; }

    if (isPast) { cls += ' vp-past'; if (o.s >= tTarget && o.s > 0) cls += ' history-success'; else cls += ' history-fail'; }
    else if (isToday) { cls += ' status-today'; }   // dagens dag har alltid sin ring

    if (activeK === k) cls += ' active-focus';
    if (currentFocusReason && o.abs && o.abs.includes(currentFocusReason)) cls += ' focus-highlight';
    
    const dayNames = ['Sön', 'Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör'];
    const dayName = dayNames[cd.getDay()];
    
    let valStr = '';
    let isShiftActive = false;
    if (isToday && qData.start) {
        const now = new Date();
        const startH = parseInt(qData.start.split(':')[0]), startM = parseInt(qData.start.split(':')[1]);
        const endH = qData.end ? parseInt(qData.end.split(':')[0]) : 19, endM = qData.end ? parseInt(qData.end.split(':')[1]) : 0;
        const shiftStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startH, startM);
        const shiftEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endH, endM);
        isShiftActive = (state !== 'absent' && state !== 'ledig' && state !== 'semester' && now >= shiftStart && now < shiftEnd);
    }

    // Försäljning visas ALLTID om den finns, oavsett frånvaro
    if (o.s > 0) { 
        valStr = `${(o.s/1000).toFixed(1)}k`; 
    } else if (o.abs) { 
        let bKey = o.abs.split(' ')[0]; 
        const em = { 'Sjuk': '🤒', 'VAB': '👶', 'Föräldraledig': '🍼', 'Semester': '✈️', 'Tjänstledig': '🏢', 'Åtgärd krävs': '⚠️' };
        valStr = `${em[o.abs] || em[bKey] || '•'}`;
    } else if (qData.start) { 
        valStr = `${qData.start.substring(0,5)}`;   // ingen live-punkt (se dagcellen)
    } else { 
        valStr = `Ledig`; 
    }

    const cell = document.createElement('div');
    if (isShiftActive) cls += ' active-shift-pulse';   // samma markering som dagcellen
    cell.className = cls;
    cell.dataset.key = k;
    cell.onclick = (e) => selectDay(k, cell, e);

    // Frånvaro-badge i hörnet OM det finns försäljning samtidigt (annars täcker valStr redan emojin)
    let absBadge = '';
    if (o.abs && o.s > 0) {
        let bKey = o.abs.split(' ')[0]; 
        const em = { 'Sjuk': '🤒', 'VAB': '👶', 'Föräldraledig': '🍼', 'Semester': '✈️', 'Tjänstledig': '🏢', 'Åtgärd krävs': '⚠️' };
        absBadge = `<div class="u-badge badge-abs">${em[o.abs] || em[bKey] || '•'}</div>`;
    }

    // Möte (≤3 h): bär ingen budget, egen badge
    let meetBadge = '';
    if (!o.abs && isMeetingDay(k)) meetBadge = `<div class="u-badge badge-meet">\u{1F91D}</div>`;

    let keyBadge = '';
    if (!o.abs && !isMeetingDay(k) && qData.start && qData.end) {
        let dayOfWeek = cd.getDay();
        let isWeekend = (dayOfWeek === 0 || dayOfWeek === 6);
        const isClosing = (!isWeekend && qData.end.substring(0,5) === '19:30') ||
                          (isWeekend && qData.end.substring(0,5) === '16:30');
        if (isClosing) {
            keyBadge = `<div class="u-badge badge-key">🔑</div>`;
        } else {
            let endCounts = {};
            for (let k2 in db.q) {
                const qd2 = db.q[k2];
                if (!qd2.end) continue;
                const d2 = new Date(k2.split('-')[0], k2.split('-')[1]-1, k2.split('-')[2]);
                if (d2.getDay() !== dayOfWeek) continue;
                const e = qd2.end.substring(0,5);
                if (e === '19:30' || e === '16:30') continue;
                endCounts[e] = (endCounts[e] || 0) + 1;
            }
            let normalEnd = null, maxCount = 0;
            for (let t2 in endCounts) { if (endCounts[t2] > maxCount) { maxCount = endCounts[t2]; normalEnd = t2; } }
            if (normalEnd && qData.end.substring(0,5) !== normalEnd) {
                keyBadge = `<div class="u-badge badge-key" style="font-size:10px;">🔀</div>`;
            }
        }
    }

    cell.innerHTML = `${absBadge}${meetBadge}${keyBadge}<span class="vp-name">${dayName}</span><span class="vp-date">${cd.getDate()}</span><span class="vp-val flex items-center justify-center">${valStr}</span>`;
    return cell;
}

function createDayCell(cd, k) {
    const o = db.d[k] || {s:0}, tTarget = dayTarget(k), qData = db.q[k] || {};
    const em = { 'Sjuk': '🤒', 'VAB': '👶', 'VAB Belma': '👶', 'VAB Wilma': '👶', 'Föräldraledig': '🍼', 'Föräldraledig Belma': '🍼', 'Föräldraledig Wilma': '🍼', 'Semester': '✈️', 'Tjänstledig': '🏢', 'Åtgärd krävs': '⚠️' }; 
    const isPast = cd < realToday, isToday = cd.getTime() === realToday.getTime(), state = getCellState(k);
    const dayOfWeek = cd.getDay();
    const dayNames = ['Sön', 'Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör'];
    const dayName = dayNames[dayOfWeek];

    let cls = 'day-cell';
    // Frånvaro-färgformatering – behålls från kalendern
    if (o.abs) {
        let baseAbs = o.abs.split(' ')[0];
        if (qData.start && baseAbs !== 'Åtgärd krävs') {
            if (baseAbs === 'Sjuk') cls += ' bg-split-sjuk';
            else if (baseAbs === 'VAB') cls += ' bg-split-vab';
            else if (baseAbs === 'Föräldraledig') cls += ' bg-split-fledig';
            else if (baseAbs === 'Semester') cls += ' bg-split-sem';
            else cls += ' type-absent';
        } else {
            if (baseAbs === 'Semester') cls += ' type-semester';
            else cls += ' type-absent';
        }
    } else if (state === 'ledig' || state === 'unplanned') { cls += ' type-unplanned'; }
    else if (isPast) { cls += ' history-cell'; if (o.s >= tTarget && o.s > 0) cls += ' history-success'; else cls += ' history-fail'; }
    else if (qData.start) { cls += ' type-planned'; }

    if (isToday) cls += ' status-today';
    if (viewMode === 'month' && multiSelectKeys.has(k)) cls += ' active-focus';
    else if (viewMode !== 'month' && activeK === k) cls += ' active-focus';
    if (currentFocusReason && currentFocusReason !== '__day__' && o.abs && o.abs.includes(currentFocusReason) && cd.getMonth() === viewDate.getMonth() && cd.getFullYear() === viewDate.getFullYear()) cls += ' focus-highlight';
    if (focusKeySet && focusKeySet.has(k)) cls += ' focus-highlight';

    let isShiftActive = false;
    if (isToday && qData.start) {
        const now = new Date();
        const startH = parseInt(qData.start.split(':')[0]), startM = parseInt(qData.start.split(':')[1]);
        const endH = qData.end ? parseInt(qData.end.split(':')[0]) : 19, endM = qData.end ? parseInt(qData.end.split(':')[1]) : 0;
        const shiftStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), startH, startM);
        const shiftEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), endH, endM);
        isShiftActive = (state !== 'absent' && state !== 'ledig' && state !== 'semester' && now >= shiftStart && now < shiftEnd);
    }
    if (isShiftActive) cls += ' active-shift-pulse';

    // Värderad – som slidercellen
    let valStr = '';
    if (o.s > 0) { valStr = `${(o.s/1000).toFixed(1)}k`; }
    else if (o.abs) { let bKey = o.abs.split(' ')[0]; valStr = `${em[o.abs] || em[bKey] || '•'}`; }
    else if (qData.start) { valStr = `${qData.start.substring(0,5)}`; }   // ingen live-punkt: cellen pulserar redan via .active-shift-pulse
    else { valStr = 'Ledig'; }

    // Badges
    let b = '';
    if (dayOfWeek === 1) b += `<div class="week-tag">${getWeekNumber(cd)}</div>`;
    if (o.abs && o.s > 0) { let bKey = o.abs.split(' ')[0]; b += `<div class="u-badge badge-abs">${em[o.abs] || em[bKey] || '•'}</div>`; }
    if (!o.abs && isMeetingDay(k)) b += `<div class="u-badge badge-meet">\u{1F91D}</div>`;   // möte: bär ingen budget
    if (!o.abs && !isMeetingDay(k) && qData.start && qData.end) {
        let isWeekend = (dayOfWeek === 0 || dayOfWeek === 6);
        const isClosing = (!isWeekend && qData.end.substring(0,5) === '19:30') || (isWeekend && qData.end.substring(0,5) === '16:30');
        if (isClosing) { b += `<div class="u-badge badge-key">🔑</div>`; }
        else { if (!_normalEndCache) _normalEndCache = computeNormalEndByWeekday(); const ne = _normalEndCache[dayOfWeek]; if (ne && qData.end.substring(0,5) !== ne) b += `<div class="u-badge badge-key">🔀</div>`; }
    }

    const cell = document.createElement('div');
    cell.className = cls;
    cell.dataset.key = k;
    cell.onclick = (e) => selectDay(k, cell, e);
    cell.innerHTML = `${b}<span class="vp-name">${dayName}</span><span class="vp-date">${cd.getDate()}</span><span class="vp-val flex items-center justify-center">${valStr}</span>`;
    return cell;
}

// Cachar "normalt sluttid per veckodag" så avvikelse-badgen inte räknar om allt per cell
let _normalEndCache = null;
function computeNormalEndByWeekday() {
    const counts = {};
    for (let k2 in db.q) {
        const qd2 = db.q[k2]; if (!qd2.end) continue;
        const p = k2.split('-'); const wd = new Date(p[0], p[1]-1, p[2]).getDay();
        const e = qd2.end.substring(0,5);
        if (e === '19:30' || e === '16:30') continue;
        (counts[wd] = counts[wd] || {}); counts[wd][e] = (counts[wd][e] || 0) + 1;
    }
    const best = {};
    for (let wd in counts) { let ne = null, mc = 0; for (let t2 in counts[wd]) { if (counts[wd][t2] > mc) { mc = counts[wd][t2]; ne = t2; } } best[wd] = ne; }
    return best;
}
function invalidateScheduleCache() { _normalEndCache = null; _hoursByWdCache = null; }

function renderCal(y, m) { 
    const g = document.getElementById('d-cal'); if(!g) return;
    _normalEndCache = computeNormalEndByWeekday();
    const frag = document.createDocumentFragment();
    const lastDate = new Date(y, m, 0).getDate(); const firstDay = new Date(y, m-1, 1).getDay() || 7; const prevMonthLastDate = new Date(y, m-1, 0).getDate();
    for(let i = 1; i < firstDay; i++) { const d = prevMonthLastDate - (firstDay - 1) + i; const cell = document.createElement('div'); cell.className = 'day-cell opacity-40 pointer-events-none bg-transparent border-transparent shadow-none'; cell.innerHTML = `<span class="date-num opacity-50">${d}</span>`; frag.appendChild(cell); } 
    for(let d=1; d<=lastDate; d++) frag.appendChild(createDayCell(new Date(y, m-1, d), `${y}-${m}-${d}`)); 
    const totalCellsSoFar = (firstDay - 1) + lastDate; const remainingCells = 42 - totalCellsSoFar;
    for(let d=1; d<=remainingCells; d++) { const cell = document.createElement('div'); cell.className = 'day-cell opacity-40 pointer-events-none bg-transparent border-transparent shadow-none'; cell.innerHTML = `<span class="date-num opacity-50">${d}</span>`; frag.appendChild(cell); }
    g.replaceChildren(frag);
}

function populateSlide(cId, sD) { 
    const c = document.getElementById(cId); if(!c) return;
    if (!_normalEndCache) _normalEndCache = computeNormalEndByWeekday();
    const frag = document.createDocumentFragment();
    for(let i=0; i<7; i++) { const cd = new Date(sD); cd.setDate(cd.getDate() + i); frag.appendChild(createSliderCell(cd, getK(cd))); } 
    c.replaceChildren(frag);
}

function renderWeekSlides() { populateSlide('slide-curr', currentWeekStart); }

// ============================================================
//  SÄLJTIMMAR — budgeten fördelas per timme, inte per pass
//  Ett söndagspass på 5,25 h ska inte bära lika mycket som en måndag på 9,6 h.
//  Pass på MOTE_MAX_H timmar eller mindre är rena möten och bär ingen budget.
// ============================================================
const MOTE_MAX_H = 3;

// Snittimmar per veckodag ur schemat. Samma cachemönster som computeNormalEndByWeekday().
let _hoursByWdCache = null;
function hoursByWeekday() {
    if (_hoursByWdCache) return _hoursByWdCache;
    const sum = {}, cnt = {};
    for (const k2 in db.q) {
        const h = db.q[k2] && db.q[k2].work_h;
        if (!h || h <= MOTE_MAX_H) continue;          // möten ska inte dra ner snittet
        const p = k2.split('-'); const wd = new Date(p[0], p[1]-1, p[2]).getDay();
        sum[wd] = (sum[wd] || 0) + h; cnt[wd] = (cnt[wd] || 0) + 1;
    }
    const out = {};
    for (const wd in sum) out[wd] = sum[wd] / cnt[wd];
    _hoursByWdCache = out;
    return out;
}

// Ett schemalagt pass räknas som möte först när vi VET timmarna. Fallbacken nedan
// gissar, och en gissning får aldrig skapa ett fantommöte.
function isMeetingDay(k) {
    const h = db.q[k] && db.q[k].work_h;
    return !!h && h <= MOTE_MAX_H;
}

// Timmar för en dag: schemat först, annars snittet för veckodagen, annars 8 h.
// Fallbacken behövs för historik före schema.ics – utan den blir gamla dagar 0 i
// mål och hela grön/röd-historiken röd.
function dayHours(k) {
    const q = db.q[k] || {};
    if (q.work_h > 0) return q.work_h;
    const p = k.split('-'); const wd = new Date(p[0], p[1]-1, p[2]).getDay();
    const snitt = hoursByWeekday()[wd];
    return snitt > 0 ? snitt : 8;
}

// Timmar som faktiskt bär budget. Möten och icke-arbetsdagar ger 0.
function salesHours(k) {
    const o = db.d[k] || {}, q = db.q[k] || {};
    if (!(q.start || o.s > 0)) return 0;
    if (isMeetingDay(k)) return 0;
    return dayHours(k);
}

// ============================================================
//  FOKUSLÄGE — bara dagen, inget annat
//  Egen helskärmsvy under passet. Läser samma dayTarget/boostFor som resten av
//  appen och sparar via pushMatrixSync, så det finns ingen andra sanning här.
// ============================================================
const FM_FORE_MIN = 15;              // öppnar så här många minuter före passets start
let fmTimer = null, fmInput = '';

let focusAuto = true;
try { focusAuto = localStorage.getItem('sf_focus_auto') !== '0'; } catch(e){}
function setFocusAuto(pa){
    focusAuto = !!pa;
    try { localStorage.setItem('sf_focus_auto', focusAuto ? '1' : '0'); } catch(e){}
}
window.setFocusAuto = setFocusAuto;

// Passets tider som riktiga Date, eller null om dagen inte är ett säljpass.
function fmShift(k){
    const q = db.q[k] || {}, o = db.d[k] || {};
    if (!q.start || !q.end) return null;
    if (isMeetingDay(k)) return null;                 // möte: inget att sälja
    if (o.abs && ABS_TYPES.some(t => o.abs.includes(t))) return null;
    const p = k.split('-'); const y = +p[0], m = +p[1]-1, d = +p[2];
    const [sh,sm] = q.start.split(':').map(Number);
    const [eh,em] = q.end.split(':').map(Number);
    return { start: new Date(y,m,d,sh,sm), slut: new Date(y,m,d,eh,em) };
}

// Bortvalet ✕ lever bara så länge appen är igång. Startar du appen på nytt
// mitt i passet ska fokusläget möta dig igen – annars stängde ETT tryck av
// autostarten resten av dygnet, vilket är precis vad som hände i v98.
function fmArBortvald(k){ try { return sessionStorage.getItem('sf_focus_off_' + k) === '1'; } catch(e){ return false; } }
function fmSattBortvald(k){ try { sessionStorage.setItem('sf_focus_off_' + k, '1'); } catch(e){} }
// Äldre versioner sparade bortvalet i localStorage, där det överlevde omstart.
// Rensa bort dem en gång, annars sitter gamla flaggor kvar och blockerar.
try {
    for (let i = localStorage.length - 1; i >= 0; i--){
        const namn = localStorage.key(i);
        if (namn && namn.indexOf('sf_focus_off_') === 0) localStorage.removeItem(namn);
    }
} catch(e){}

// Ska fokusläget öppna sig självt just nu?
function fmBorOppna(){
    if (!focusAuto) return false;
    const k = getK(realToday);
    if (fmArBortvald(k)) return false;
    const sk = fmShift(k); if (!sk) return false;
    const nu = new Date();
    return nu >= new Date(sk.start.getTime() - FM_FORE_MIN*60000) && nu < sk.slut;
}

// Öppnar fokusläget av sig självt när passet börjar – även om appen redan låg
// öppen eller väcks ur bakgrunden. Aldrig ovanpå något du håller på med.
function fmKollaAuto(){
    const el = document.getElementById('focus-mode');
    if (!el || el.classList.contains('is-open')) return;
    if (document.hidden) return;
    if (document.querySelector('.md-scrim:not(.hidden)')) return;              // öppen dialog
    const np = document.getElementById('dash-inline-numpad');
    if (np && !np.classList.contains('pointer-events-none')) return;           // pågående inmatning
    if (fmBorOppna()) openFocusMode2();
}
window.fmKollaAuto = fmKollaAuto;
setInterval(fmKollaAuto, 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) fmKollaAuto(); });

// 270° av omkretsen vid r=52 (2π·52 = 326.7) – samma båge som bannern ritar.
const FM_ARC = 245, FM_OMKRETS = 326.7;

function fmRender(){
    const k = getK(realToday);
    const v = malVy(k);
    const firar = kollaFirande(k, v.lage);
    const klar = v.lage !== 'jagar';
    const T = (id,x) => { const e = document.getElementById(id); if (e) e.innerText = x; };
    const E = id => document.getElementById(id);

    const dagar = ['Söndag','Måndag','Tisdag','Onsdag','Torsdag','Fredag','Lördag'];
    T('fm-day', dagar[realToday.getDay()].toUpperCase());
    const sk = fmShift(k);
    T('fm-shift', sk ? `${db.q[k].start.substring(0,5)} — ${db.q[k].end.substring(0,5)}` : 'Inget pass i dag');

    const nu = new Date();
    let timmar = sk ? (sk.slut - nu)/3600000 : 0;
    if (timmar < 0) timmar = 0;
    const passPagar = !!sk && nu >= sk.start && timmar > 0.02;
    T('fm-tidkvar', !sk ? '—' : (passPagar ? fmTid(timmar) + ' kvar av passet'
                                           : (nu < sk.start ? 'Passet har inte börjat' : 'Passet är slut')));

    // ---- VAD mätaren siktar på ----
    // Innan dagsmålet: dagsmålet. Efter: stretchen ovanpå. Har du satt en boost
    // är det den som gäller – ett medvetet val ska inte rullas vidare. Har du
    // inte satt någon siktar ringen på nästa boost-steg och rullar upp när du
    // passerar det, så den aldrig står full och död.
    const steg = boostStep > 0 ? boostStep : 3000;
    const stretch = v.boost > 0 ? v.boost
                  : Math.max(steg, Math.ceil((v.paBoost || 0) / steg) * steg);

    const mal    = klar ? stretch  : v.bas;
    const gjort  = klar ? v.paBoost : v.salt;
    const kvar   = Math.max(0, mal - gjort);
    const andel  = mal > 0 ? Math.min(1, gjort / mal) : 0;
    const harMal = v.bas > 0;

    // ---- rubriken: vad du jagar, och i vilken färg ----
    const rub = E('fm-mal');
    if (rub){
        rub.classList.remove('ar-rod','ar-gron','ar-neutral');
        if (!harMal)      { rub.innerText = 'Inget mål i dag';                        rub.classList.add('ar-neutral'); }
        else if (klar)    { rub.innerText = '✓ Dagsmål klart · ' + lonKr(v.bas);      rub.classList.add('ar-gron'); }
        else              { rub.innerText = 'Dagens mål · ' + lonKr(v.bas);           rub.classList.add('ar-rod'); }
    }

    // ---- mätaren ----
    const arc = E('fm-arc');
    if (arc){
        arc.classList.remove('ar-rod','ar-gron','ar-guld','is-puls','is-fast');
        const a = firar ? 1 : andel;
        arc.setAttribute('stroke-dasharray', (Math.max(0, Math.min(1, a)) * FM_ARC).toFixed(1) + ' ' + FM_OMKRETS);
        if (harMal){
            // Firandet: full grön ring med fast sken, innan guldet tar över.
            if (firar)            arc.classList.add('ar-gron','is-fast');
            else if (klar)        arc.classList.add('ar-guld');
            else                  arc.classList.add('ar-rod', passPagar ? 'is-puls' : 'is-fast');
        }
    }

    // ---- mitten: samma sak som ringen mäter ----
    if (firar){
        T('fm-sales', 'KLART ✓');      // det punchiga ordet ska vara det stora
        T('fm-perc', 'dagsmålet');
    } else if (!harMal){
        T('fm-sales', v.salt > 0 ? lonKr(v.salt) : '—');
        T('fm-perc', v.salt > 0 ? 'registrerat' : '—');
    } else {
        T('fm-sales', lonKr(gjort));
        T('fm-perc', Math.round(andel*100) + ' %');
    }

    // ---- de två talen som säger vad du ska göra härnäst ----
    T('fm-kvar', harMal && !firar ? (kvar > 0 ? lonKr(kvar) : 'Klart 🎉') : '—');
    T('fm-rate', harMal && !firar && kvar > 0
        ? (timmar > 0.05 ? lonKr(Math.round(kvar/timmar/10)*10) : lonKr(kvar))
        : '—');

    // Dagens totalsumma har ingen annan plats i guldläget, där mitten mäter
    // stretchen. I de andra lägena ÄR mitten totalsumman.
    const tot = E('fm-total');
    if (tot){
        if (klar && !firar){ tot.innerText = 'Totalt i dag · ' + lonKr(v.salt); tot.classList.remove('hidden'); }
        else tot.classList.add('hidden');
    }

    const bb = E('fm-boost');
    if (bb){
        if (klar && !firar){
            const niva = (v.boost > 0 && boostStep > 0) ? Math.round(v.boost/boostStep) : 0;
            bb.innerText = `⚡ Höj ribban +${Math.round(steg/1000)}k${niva ? ' ×' + niva : ''}`;
            bb.classList.add('is-redo');
            bb.classList.remove('hidden');
        } else bb.classList.add('hidden');
    }

    const inp = E('fm-input');
    if (inp){
        const tomt = fmInput === '';
        inp.innerText = tomt ? (v.salt > 0 ? lonKr(v.salt) : '—') : lonKr(Number(fmInput));
        inp.classList.toggle('is-placeholder', tomt);
    }
    const sv = E('fm-save');
    if (sv) sv.disabled = (fmInput === '');
}

// All interaktion går genom EN delegerad lyssnare på behållaren, inte via
// inline-onclick per knapp. Både click och touchend fångas, så en knapp kan
// inte sluta svara för att ett enskilt attribut eller en global funktion
// försvinner.
// Vi stänger på pointerup. Webbläsaren skickar sedan ett click på samma punkt,
// och då är overlayn redan borta – clicket landar på det som råkar ligga under
// fingret. X i fokusläget sitter på 358 px, säljcoachens knapp på 364: de
// överlappar, så ett tryck på X öppnade coachen. Vi sväljer därför det enda
// click som kommer direkt efter stängningen.
function svaljNastaKlick(ms){
    let t = null;
    const stad = () => { document.removeEventListener('click', slug, true); clearTimeout(t); };
    const slug = (e) => { e.stopPropagation(); e.preventDefault(); stad(); };
    document.addEventListener('click', slug, true);
    t = setTimeout(stad, ms || 400);
}

let fmBound = false;
function bindFocusMode(){
    if (fmBound) return;
    const rot = document.getElementById('focus-mode'); if (!rot) return;
    fmBound = true;
    const hantera = (e) => {
        const knapp = e.target.closest('[data-fm]'); if (!knapp) return;
        if (knapp.disabled) return;
        const vad = knapp.getAttribute('data-fm');
        if (vad === 'k')          fmKey(knapp.getAttribute('data-k'));
        else if (vad === 'save')  fmSave();
        else if (vad === 'boost') { addBoost(getK(realToday)); fmRender(); }
        else if (vad === 'exit')  { svaljNastaKlick(); closeFocusMode2(); }
    };
    // pointerup brinner exakt en gång per tryck, för både mus och finger. Att
    // lyssna på click OCH touchend gav dubbelutlösning, och en spärr mot det
    // råkade i stället svälja snabb inmatning.
    if (window.PointerEvent) rot.addEventListener('pointerup', hantera);
    else rot.addEventListener('click', hantera);
}
window.bindFocusMode = bindFocusMode;

function fmTid(h){
    // Avrunda minuterna FÖRST och bär över till timmar – annars ger 5.996 h
    // "5 h 60 min", vilket det stod på skärmen.
    let m = Math.round(h*60);
    const t = Math.floor(m/60); m -= t*60;
    return t > 0 ? `${t} h ${String(m).padStart(2,'0')} min` : `${m} min`;
}

function fmKey(k){
    if (k === 'c') fmInput = '';
    else if (k === 'back') fmInput = fmInput.slice(0,-1);
    else if (fmInput.length < 8) fmInput += k;
    fmRender();
}
function fmSave(){
    if (fmInput === '') return;
    const k = getK(realToday), val = Number(fmInput) || 0;
    const ex = db.d[k] || {};
    // Samma regel som dagskortets numpad: frånvaro behålls, siffran räknas ändå.
    if (ex.abs) pushMatrixSync(k, { s: val });
    else pushMatrixSync(k, { s: val, st: 'Arbete', abs: null });
    fmInput = '';
    showToast('✅', 'Sparat ' + lonKr(val), 1600);
    fmRender();
}
window.fmKey = fmKey; window.fmSave = fmSave;

// Mätaren i fokusläget krymper tills mål, båge, kvar och per timme får plats ovanför
// sifferfältet. Skärmar skiljer sig för mycket för att en fast storlek ska räcka.
function fmPassa(){
    const st = document.querySelector('#focus-mode .fm-stage'), g = st && st.querySelector('.fm-gauge');
    if (!st || !g || !st.clientHeight) return;
    let w = Math.min(230, Math.round(window.innerWidth * .6));
    const satt = v => { g.style.setProperty('width', v + 'px', 'important'); g.style.setProperty('--fmw', v + 'px'); };
    satt(w);
    while (st.scrollHeight > st.clientHeight + 1 && w > 96) { w -= 6; satt(w); }
}
window.fmPassa = fmPassa;
window.addEventListener('resize', () => { const el = document.getElementById('focus-mode'); if (el && el.classList.contains('is-open')) fmPassa(); });
function openFocusMode2(){
    const el = document.getElementById('focus-mode'); if (!el) return;
    fmInput = '';
    el.classList.remove('hidden'); el.classList.add('is-open');
    document.body.classList.add('focus-mode-on');
    bindFocusMode();
    fmRender();
    requestAnimationFrame(fmPassa); setTimeout(fmPassa, 350);
    if (fmTimer) clearInterval(fmTimer);
    fmTimer = setInterval(fmRender, 30000);          // tiden kvar ska ticka
    if (window.sfPushHist) window.sfPushHist();
}
function closeFocusMode2(){
    const el = document.getElementById('focus-mode'); if (!el) return;
    el.classList.remove('is-open'); el.classList.add('hidden');
    document.body.classList.remove('focus-mode-on');
    if (fmTimer) { clearInterval(fmTimer); fmTimer = null; }
    // Valde du bort fokus mitt i passet ska det inte poppa upp igen samma dag.
    fmSattBortvald(getK(realToday));
    calculateTimeline(); updateDash();
}
window.openFocusMode2 = openFocusMode2; window.closeFocusMode2 = closeFocusMode2;

// ============================================================
//  BOOST — personlig stretch ovanpå dagsmålet
//  Klarar du dagens mål kan du höja ribban för dig själv. Boosten är ETT EGET
//  LAGER: den rör aldrig timeline, monthPace, veckomålet, lönen eller grön/röd.
//  Basmålet avgör om dagen är vunnen, och en vunnen dag kan aldrig bli röd igen
//  för att du siktade högre. Boosten kan bara ge dig mer, aldrig ta ifrån dig.
// ============================================================
let dayBoosts = {};
try { dayBoosts = JSON.parse(localStorage.getItem('sf_boosts') || '{}'); } catch(e){ dayBoosts = {}; }
function saveBoosts(){ try { localStorage.setItem('sf_boosts', JSON.stringify(dayBoosts)); } catch(e){}
    if (typeof sparaDagSnapshot === 'function') sparaDagSnapshot(); }

let boostStep = 3000;
try { const v = parseInt(localStorage.getItem('sf_boost_step')); if (v > 0) boostStep = v; } catch(e){}
function setBoostStep(v){
    const n = Math.max(500, Math.round((parseNum(v) || 3000) / 500) * 500);
    boostStep = n;
    try { localStorage.setItem('sf_boost_step', String(n)); } catch(e){}
    const el = document.getElementById('boost-step-hint');
    if (el) el.innerText = `Ett tryck lägger på ${lonKr ? lonKr(n) : n + ' kr'}.`;
    updateDashboardView();
}
window.setBoostStep = setBoostStep;

function boostFor(k){ return (k && dayBoosts[k]) || 0; }

// Höj ribban. belopp utelämnat = standardsteget.
function addBoost(k, belopp){
    if (!k) return;
    const b = Math.max(0, Math.round(belopp === undefined ? boostStep : belopp));
    if (b <= 0) return;
    dayBoosts[k] = boostFor(k) + b;
    saveBoosts();
    showToast('⚡', `Ribban höjd ${lonKr(b)} — nytt mål ${lonKr(dayTarget(k) + dayBoosts[k])}`, 2400);
    updateDashboardView(); renderWeekSlides();
}
function clearBoost(k){
    if (!k || !dayBoosts[k]) return;
    delete dayBoosts[k]; saveBoosts();
    updateDashboardView(); renderWeekSlides();
}
window.addBoost = addBoost; window.clearBoost = clearBoost;

// Månadens boostade dagar + hur mycket du sålt ÖVER basmålet.
// Långtrycksmenyn: förslag räknade ur data appen redan har.
function boostOptions(k){
    const o = db.d[k] || {s:0}; const bas = dayTarget(k); const salt = o.s || 0;
    const nu = bas + boostFor(k);
    const ut = [];
    // Rimlighetstak. Ett förslag måste gå att ta PÅ EN DAG. Utan taket föreslår
    // bonusspannet "+126 060 kr" på en söndag med 6 940 i mål, och då tappar hela
    // menyn trovärdighet. Taket följer dagens mål, som redan skalar med timmarna.
    const maxStretch = Math.max(bas * 1.5, boostStep * 2);
    const lagg = (ikon, titel, mal, undertext) => {
        const extra = Math.round(mal - nu);
        if (extra > 0 && extra <= maxStretch) ut.push({ ikon, titel, extra, undertext });
    };

    // Gårdagens resultat
    const p = k.split('-'); const ig = new Date(+p[0], +p[1]-1, +p[2]); ig.setDate(ig.getDate()-1);
    let igarK = getK(ig), varv = 0;
    while (!(db.d[igarK] && db.d[igarK].s > 0) && varv < 10) { ig.setDate(ig.getDate()-1); igarK = getK(ig); varv++; }
    const igarSalj = (db.d[igarK] || {}).s || 0;
    if (igarSalj > 0) lagg('📈', 'Slå förra säljdagen', igarSalj + 100, `${lonKr(igarSalj)} den ${igarK.split('-')[2]}/${igarK.split('-')[1]}`);

    // Månadens bästa dag
    const y = +p[0], m = +p[1]; const dim = new Date(y, m, 0).getDate();
    let bast = 0, bastD = null;
    for (let d=1; d<=dim; d++){ const kk=`${y}-${m}-${d}`; const v=(db.d[kk]||{}).s||0; if (v>bast && kk!==k){ bast=v; bastD=d; } }
    if (bast > 0) lagg('🚀', 'Slå månadens bästa', bast + 100, `${lonKr(bast)} den ${bastD}/${m}`);

    // Nästa bonusspann – kopplar ansträngningen till riktiga pengar
    try {
        let manadsSalj = 0; for (let d=1; d<=dim; d++) manadsSalj += ((db.d[`${y}-${m}-${d}`]||{}).s || 0);
        const info = lonAdjustedTiers(y, m);
        const nasta = info.tiers.find(t => manadsSalj < t.min);
        if (nasta) {
            const behovs = nasta.min - manadsSalj;
            if (behovs > 0) lagg('💰', `Nå ${nasta.pct}%-spannet`, salt + behovs, `${lonKr(behovs)} kvar till ${lonKr(nasta.min)}`);
        }
    } catch(e){ /* lönen är inte konfigurerad – hoppa över förslaget */ }

    // Alltid ett rakt steg
    ut.sort((a,b) => a.extra - b.extra);   // minsta steget först
    ut.push({ ikon:'⚡', titel:`Standard +${Math.round(boostStep/1000)}k`, extra: boostStep, undertext:'Ställs in i Inställningar' });
    return ut;
}

function openBoostModal(){
    if (!activeK) return;
    const bas = dayTarget(activeK), b = boostFor(activeK);
    const sub = document.getElementById('boost-modal-sub');
    if (sub) sub.innerText = b > 0
        ? `Dagens mål ${lonKr(bas)}, höjt till ${lonKr(bas+b)}.`
        : `Dagens mål ${lonKr(bas)} är klart. Hur mycket vill du lägga på?`;
    // Snabbval med egna belopp. Rimlighetstaket gäller INTE här – det finns för att
    // appen inte ska föreslå dumheter själv. Väljer du med handen är det ditt beslut.
    const chipBox = document.getElementById('boost-chips');
    if (chipBox) chipBox.innerHTML = [1000, 2000, 3000, 5000].map(v =>
        `<button onclick="addBoost(activeK, ${v}); closeBoostModal();" class="boost-chip">+${v/1000}k</button>`
    ).join('');
    const box = document.getElementById('boost-options');
    if (box) box.innerHTML = boostOptions(activeK).map(x =>
        `<button onclick="addBoost(activeK, ${x.extra}); closeBoostModal();" class="boost-opt">
            <span class="boost-opt-ic">${x.ikon}</span>
            <span class="boost-opt-txt"><b>${x.titel}</b><small>${x.undertext}</small></span>
            <span class="boost-opt-amt">+${lonKr(x.extra)}</span>
        </button>`).join('');
    const clr = document.getElementById('boost-clear');
    if (clr) clr.classList.toggle('hidden', b <= 0);
    const m = document.getElementById('boost-modal');
    if (m){ m.classList.remove('hidden'); setTimeout(()=>m.classList.remove('opacity-0'),10); if(window.sfPushHist) window.sfPushHist(); }
}
function closeBoostModal(){ const m=document.getElementById('boost-modal'); if(m){ m.classList.add('opacity-0'); setTimeout(()=>m.classList.add('hidden'),300); } }
window.openBoostModal = openBoostModal; window.closeBoostModal = closeBoostModal;

// Tryck = standardsteget. Långtryck = menyn.
function bindBoostBtn(){
    const b = document.getElementById('btn-boost'); if (!b || b.dataset.bound) return;
    b.dataset.bound = '1';
    let timer = null, long = false;
    const start = () => { long = false; timer = setTimeout(()=>{ long = true; openBoostModal(); }, 450); };
    const end = (e) => { clearTimeout(timer); if (!long && e) { e.preventDefault(); addBoost(activeK); } };
    b.addEventListener('touchstart', start, { passive: true });
    b.addEventListener('touchend', end);
    b.addEventListener('touchcancel', ()=>clearTimeout(timer));
    b.addEventListener('mousedown', start);
    b.addEventListener('mouseup', end);
    b.addEventListener('mouseleave', ()=>clearTimeout(timer));
    b.addEventListener('contextmenu', e=>e.preventDefault());
}

function boostStats(y, m){
    const dim = new Date(y, m, 0).getDate();
    let dagar = 0, over = 0, klarade = 0;
    for (let d = 1; d <= dim; d++){
        const k = `${y}-${m}-${d}`;
        const o = db.d[k] || {s:0}; const bas = dayTarget(k); const b = boostFor(k);
        if (b > 0) dagar++;
        if (bas > 0 && o.s > bas) over += (o.s - bas);
        if (b > 0 && o.s >= bas + b) klarade++;
    }
    return { dagar, klarade, over };
}

// Månadens jämna takt per TIMME: vad som återstår att sälja delat på säljtimmar kvar.
// Detta är veckomålets byggsten. Dagsmålet är en stege (se calculateTimeline), men
// veckan måste vara proportionell mot antal pass – annars kan en sen 4-passvecka få
// högre mål än en tidig 6-passvecka. Därför egen formel här.
function monthPace(y, m) {
    const dim = new Date(y, m, 0).getDate();
    const ratio = (typeof getMonthlyBonusReliefRatio === 'function') ? getMonthlyBonusReliefRatio(y, m) : 0;
    let budget = getBudgetForMonth(y, m);
    if (dashRelief && ratio > 0) budget = Math.round(budget * (1 - ratio));
    // Pengar kvar delat på pass kvar, räknat från AVSLUTADE dagar. Dagens och
    // kommande försäljning dras INTE av här – veckomålet är ett mål du mäts mot,
    // inte en rest. Skulle det sjunka när du säljer räknades försäljningen två
    // gånger: en gång i målet och en gång i "sålt".
    let saltFore = 0, timmarKvar = 0;
    for (let d = 1; d <= dim; d++) {
        const k = `${y}-${m}-${d}`; const o = db.d[k] || {s:0};
        if (new Date(y, m-1, d) < realToday) saltFore += (o.s || 0);
        else timmarKvar += salesHours(k);
    }
    return timmarKvar > 0 ? Math.max(0, (budget - saltFore) / timmarKvar) : 0;
}

// En vecka kan spänna över ett månadsskifte, och då hör halvorna till var sin budget.
// Slutar månaden på en onsdag blir det mån–ons i ena månaden och tors–sön i den andra.
function weekHalves() {
    const halves = [];
    for (let i = 0; i < 7; i++) {
        const cd = new Date(currentWeekStart); cd.setDate(currentWeekStart.getDate() + i);
        const key = cd.getFullYear() + '-' + (cd.getMonth() + 1);
        let h = halves.find(x => x.key === key);
        if (!h) { h = { key, y: cd.getFullYear(), m: cd.getMonth() + 1, days: [] }; halves.push(h); }
        h.days.push(new Date(cd));
    }
    return halves;
}
// Den halva som INTE visas just nu (null om veckan ligger i en enda månad)
function otherWeekHalf() {
    return weekHalves().find(h => h.m !== (viewDate.getMonth() + 1) || h.y !== viewDate.getFullYear()) || null;
}
// Växla veckokortet till den andra halvan. Hela vyn följer med till den månadens
// budget, för det är den halvans mål som ska visas.
function switchWeekHalf() {
    const other = otherWeekHalf(); if (!other) return;
    viewDate = new Date(other.y, other.m - 1, 1);
    db.b = getBudgetForMonth(other.y, other.m);
    activeK = null;
    calculateTimeline(); updateDash();
}
window.switchWeekHalf = switchWeekHalf;
function getWeekNumber(d) { d = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())); d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7)); return Math.ceil((((d - new Date(Date.UTC(d.getUTCFullYear(), 0, 1))) / 86400000) + 1) / 7); }

let absFilterSet = new Set();
function absFilter(type) {
    if (absFilterSet.has(type)) absFilterSet.delete(type); else absFilterSet.add(type);
    applyAbsFilter(); updateAbsFilterButtons();
}
function absFilterClear() { absFilterSet.clear(); applyAbsFilter(); updateAbsFilterButtons(); }
function applyAbsFilter() {
    document.querySelectorAll('#pane-absence .abs-type[data-abs]').forEach(c => {
        const t = c.getAttribute('data-abs');
        const show = absFilterSet.size === 0 || absFilterSet.has(t);
        c.style.display = show ? '' : 'none';
    });
}
function updateAbsFilterButtons() {
    document.querySelectorAll('.abs-fil-btn').forEach(b => {
        b.classList.toggle('is-on', absFilterSet.has(b.getAttribute('data-abs')));
    });
}

function renderAbsence() {
    const pane = document.getElementById('pane-absence'); if(!pane) return;
    const cm = viewDate.getMonth() + 1; const cy = viewDate.getFullYear(); const daysM = new Date(cy, cm, 0).getDate();
    const daysShort = ['Sön','Mån','Tis','Ons','Tor','Fre','Lör'];
    const em = { 'Sjuk': '🤒', 'VAB': '👶', 'VAB Belma': '👶', 'VAB Wilma': '👶', 'Föräldraledig': '🍼', 'Föräldraledig Belma': '🍼', 'Föräldraledig Wilma': '🍼', 'Semester': '✈️', 'Tjänstledig': '🏢', 'Åtgärd krävs': '⚠️' };
    const col = { 'Sjuk': 'text-rose-600', 'VAB': 'text-amber-600', 'VAB Belma': 'text-amber-600', 'VAB Wilma': 'text-amber-600', 'Föräldraledig': 'text-purple-600', 'Föräldraledig Belma': 'text-purple-600', 'Föräldraledig Wilma': 'text-purple-600', 'Semester': 'text-teal-600', 'Tjänstledig': 'text-slate-600', 'Åtgärd krävs': 'text-rose-600' };
    // Samma källa som lönen använder → identiska siffror garanterat
    const brk = getMonthAbsenceBreakdown(cy, cm);
    let groups = {}; let order = []; let totalAbs = 0;
    brk.items.forEach(it => {
        const k = it.k, d = it.d, reason = it.reason;
        const o = db.d[k] || {}, qData = db.q[k] || {};
        totalAbs++;
        if (!groups[reason]) { groups[reason] = []; order.push(reason); }
        const dObj = new Date(cy, cm-1, d); const dayStr = `${daysShort[dObj.getDay()]} ${d}`;
        let hStr = null, actualP = null, fk = null;
        if (!it.whole && it.hours && reason !== 'Åtgärd krävs') {
            const totalH = qData.work_h ? (qData.work_h + it.hours) : it.hours;
            actualP = totalH > 0 ? Math.round((it.hours / totalH) * 100) : 100;
            hStr = it.hours.toFixed(2).replace('.00','');
            fk = (o.fk_perc !== undefined) ? o.fk_perc : null;
        }
        groups[reason].push({ k, dayStr, hStr, actualP, fk });
    });
    if (totalAbs === 0) { pane.innerHTML = `<div class="abs-shell"><div class="abs-scroll hide-scrollbar"><div class="flex flex-col items-center justify-center h-full text-slate-400 opacity-60"><span class="text-4xl mb-3">💪</span><p class="text-[9px] font-black uppercase tracking-widest text-center px-4">Ingen registrerad frånvaro<br>denna månad</p></div></div><button onclick="absAddType()" class="abs-register-btn abs-register-fixed"><span class="material-symbols-rounded">add</span> Registrera frånvaro</button></div>`; return; }

    let html = `<div class="abs-sum-wrap"><h4 class="abs-sum-title">SAMMANFATTNING</h4>`;
    order.forEach(reason => {
        const bKey = reason.split(' ')[0]; const icon = em[reason] || em[bKey] || '•'; const tCol = col[reason] || col[bKey] || 'text-slate-500';
        const days = groups[reason];
        const rows = days.map(it => {
            const meta = it.hStr ? `${it.hStr} tim · andel ${it.actualP}%${it.fk ? ` · FK ${it.fk}%` : ''}` : 'heldag';
            // Deldagar ger aldrig bonuslättnad – knappen för att bocka i dem är borttagen.
            return `<div onclick="absFocusDay('${it.k}','${reason.replace(/'/g,"\\'")}')" class="abs-day-row"><span class="abs-day-when">${it.dayStr}</span><span class="abs-day-meta">${meta}</span><span class="material-symbols-rounded abs-day-arrow">my_location</span></div>`;
        }).join('');
        html += `<div class="abs-type" data-abs="${bKey}" data-reason="${reason.replace(/"/g,'&quot;')}">
            <button class="abs-type-head" onclick="absToggleType(this)">
                <span class="abs-type-name ${tCol}">${icon} ${reason}</span>
                <span class="abs-type-right"><span class="abs-type-count">${absCountLabel(reason, days)}</span><span class="material-symbols-rounded abs-type-chev">expand_more</span></span>
            </button>
            <div class="abs-type-list">${rows}</div>
        </div>`;
    });
    html += `</div>`;
    // Registrera-knappen ligger UTANFÖR det scrollande området, så den syns alltid.
    const regBtn = `<button onclick="absAddType()" class="abs-register-btn abs-register-fixed"><span class="material-symbols-rounded">add</span> Registrera frånvaro</button>`;
    pane.innerHTML = `<div class="abs-shell"><div class="abs-scroll hide-scrollbar">${html}</div>${regBtn}</div>`;
    applyAbsFilter(); updateAbsFilterButtons();
}
function absToggleType(btn) {
    const t = btn.closest('.abs-type'); if (!t) return;
    const reason = t.getAttribute('data-reason');
    if (t.classList.contains('open')) { absFocusType(reason); return; } // redan öppen → fokusera alla dagar
    t.parentElement.querySelectorAll('.abs-type.open').forEach(x => x.classList.remove('open'));
    t.classList.add('open');
}
let focusReturn = null;
const FOCUS_EM = { 'Sjuk':'🤒','VAB':'👶','Föräldraledig':'🍼','Semester':'✈️','Tjänstledig':'🏢','Ledig':'🏠','Åtgärd krävs':'⚠️' };
function focusEmoji(reason){ if(!reason) return '•'; for(const key in FOCUS_EM){ if(reason.includes(key)) return FOCUS_EM[key]; } return '•'; }
function setFocusInfo(html){ const el=document.getElementById('focus-info'); if(el) el.innerHTML = html || ''; }
// Fokusera ALLA dagar för en frånvarotyp
function absFocusType(reason){
    focusReturn = { reason };
    currentFocusReason = reason;
    document.body.classList.add('focus-mode-active');
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1;
    // Nycklarna är kanoniska sedan inläsningen, så jämför exakt i stället för att
    // tala om +'05'===5 – annars räknades rader i gammalt paddat format med här,
    // trots att kalendern inte kunde markera dem.
    let n = 0; Object.keys(db.d).forEach(k => { const p = k.split('-'); if (p[0]===String(cy) && p[1]===String(cm)) { const o = db.d[k]; if (o && o.abs && o.abs.includes(reason)) n++; } });
    setFocusInfo(`<span class="fi-emoji">${focusEmoji(reason)}</span><span class="fi-main">${reason}</span><span class="fi-meta">${n} ${n===1?'dag':'dagar'} denna månad</span>`);
    if (typeof window.calSeg === 'function') window.calSeg('month');
}
// Fokusåtgärder från Sammanfattning → markera dagar i kalendern
function focusFromSummary(type, arg) {
    const F = summaryFocus || {};
    let keys = [], emoji = '•', label = '';
    if (type === 'work') { keys = F.work || []; emoji = '💼'; label = 'Pass / Jobb'; }
    else if (type === 'abs') { keys = F.abs || []; emoji = '🚫'; label = 'Frånvaro'; }
    else if (type === 'best') { keys = F.best || []; emoji = '🚀'; label = 'Bästa dag'; }
    else if (type === 'worst') { keys = F.worst || []; emoji = '📉'; label = 'Sämsta dag'; }
    else if (type === 'green') { keys = F.green || []; emoji = '🔥'; label = 'Gröna dagar'; }
    else if (type === 'boost') { keys = F.boost || []; emoji = '⚡'; label = 'Boostade dagar'; }
    else if (type === 'week') { keys = F.week || []; emoji = '🏆'; label = 'Bästa veckan'; }
    else if (type === 'reason') { keys = (F.reasons && F.reasons[arg]) || []; emoji = focusEmoji(arg); label = arg; }
    if (!keys.length) { showToast('ℹ️', 'Inga dagar att visa', 1800); return; }
    const meta = `${keys.length} ${keys.length === 1 ? 'dag' : 'dagar'} denna månad`;
    focusKeySet = new Set(keys);
    currentFocusReason = '__keys__';
    focusReturn = { summary: true };
    document.body.classList.add('focus-mode-active');
    setFocusInfo(`<span class="fi-emoji">${emoji}</span><span class="fi-main">${label}</span><span class="fi-meta">${meta}</span>`);
    if (typeof closeSummaryModal === 'function') closeSummaryModal();
    if (typeof window.openMonthFocus === 'function') window.openMonthFocus();
}
window.focusFromSummary = focusFromSummary;
// I fokusläge: tryck på en markerad dag → visa just den dagens detaljer i info-rutan
function focusShowDay(k, el){
    const o = db.d[k] || {}; const qData = db.q[k] || {};
    const parts = k.split('-'); const dObj = new Date(+parts[0], +parts[1]-1, +parts[2]);
    const dShort = ['Sön','Mån','Tis','Ons','Tor','Fre','Lör'][dObj.getDay()];
    let emoji, main, metaTxt;
    if (o.abs) {
        emoji = focusEmoji(o.abs); main = o.abs;
        if (o.fk_perc !== undefined && o.abs_hours) { const hStr = o.abs_hours.toFixed(2).replace('.00',''); metaTxt = `${dShort} ${parts[2]} · ${hStr} tim · FK ${o.fk_perc}%`; }
        else metaTxt = `${dShort} ${parts[2]} · heldag`;
    } else if (o.s > 0) {
        const tgt = dayTarget(k);
        emoji = (tgt > 0 && o.s >= tgt) ? '🔥' : '💰'; main = `${(o.s/1000).toFixed(1)}k`;
        metaTxt = tgt > 0 ? `${dShort} ${parts[2]} · mål ${(tgt/1000).toFixed(1)}k` : `${dShort} ${parts[2]}`;
    } else {
        emoji = '📅'; main = `${dShort} ${parts[2]}`; metaTxt = '';
    }
    setFocusInfo(`<span class="fi-emoji">${emoji}</span><span class="fi-main">${main}</span><span class="fi-meta">${metaTxt}</span>`);
    document.querySelectorAll('#d-cal .day-cell').forEach(c => c.classList.remove('active-focus'));
    if (el) el.classList.add('active-focus');
}

// I fokusläge: tryck på en enskild dag → fokusera just den dagen i kalendern
// I fokusläge: tryck på en enskild dag → fokusera just den dagen i kalendern
function absFocusDay(k, reason) {
    focusReturn = { reason: reason || null };
    currentFocusReason = '__day__';
    document.body.classList.add('focus-mode-active');
    const o = db.d[k] || {}; const qData = db.q[k] || {};
    const parts = k.split('-'); const dObj = new Date(parts[0], parts[1]-1, parts[2]);
    const r = o.abs || reason || '';
    let metaTxt;
    if (o.fk_perc !== undefined && o.abs_hours) {
        const hStr = o.abs_hours.toFixed(2).replace('.00','');
        metaTxt = `${hStr} tim · ${o.fk_perc}%`;
    } else {
        metaTxt = `heldag`;
    }
    setFocusInfo(`<span class="fi-emoji">${focusEmoji(r)}</span><span class="fi-main">${r}</span><span class="fi-meta">${metaTxt}</span>`);
    if (typeof window.calSeg === 'function') window.calSeg('month');
    setTimeout(() => {
        document.querySelectorAll('#d-cal .day-cell').forEach(c => {
            if (c.dataset.key === k) c.classList.add('focus-highlight'); else c.classList.remove('focus-highlight');
        });
        const cell = document.querySelector(`#d-cal .day-cell[data-key="${k}"]`);
        if (cell) cell.classList.add('active-focus');
    }, 60);
}

// "Tillbaka" i fokusläge → tillbaka till Frånvaro med rätt typ expanderad
function absFocusBack() {
    const r = focusReturn; closeFocusMode(true);
    if (r && r.summary) { if (typeof window.closeActiveSheet === 'function') window.closeActiveSheet(); if (typeof openSummaryModal === 'function') openSummaryModal('month'); return; }
    if (typeof window.calSeg === 'function') window.calSeg('absence');
    setTimeout(() => {
        if (r && r.reason) {
            const t = document.querySelector(`#pane-absence .abs-type[data-reason="${r.reason.replace(/"/g,'&quot;')}"]`);
            if (t) { t.parentElement.querySelectorAll('.abs-type.open').forEach(x => x.classList.remove('open')); t.classList.add('open'); }
        }
    }, 90);
}
// "+ Registrera frånvaro" → hoppa till kalendern, markera dag(ar) och tryck en frånvarosymbol
function absAddType(){
    if (currentFocusReason) closeFocusMode(true);
    if (typeof window.calSeg === 'function') window.calSeg('month');
    if (typeof showToast === 'function') showToast('🗓️','Markera dag(ar) i kalendern och tryck en frånvaro-symbol',4200);
}








async function handleNoteImageSelect(input) {
    const file = input.files[0];
    if (!file) return;

    const spinner = document.getElementById('image-load-spinner');
    if (spinner) spinner.classList.remove('hidden');

    try {
        if (!sb) throw new Error("Supabase-klienten saknas. Ladda om appen.");

        // Komprimera bilden till max ~500KB
        const compressed = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const maxW = 1024;
                    const scale = Math.min(1, maxW / img.width);
                    canvas.width = img.width * scale;
                    canvas.height = img.height * scale;
                    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL('image/jpeg', 0.6));
                };
                img.src = e.target.result;
            };
            reader.readAsDataURL(file);
        });

        const { data, error } = await sb.functions.invoke('analyze-sales-note-image', {
            body: { image_base64: compressed }
        });

        if (error) throw new Error(error.message);

        // Stöd både snake_case och camelCase från Gemini
        if (data.namn || data.name)        document.getElementById('note-name').value  = data.namn || data.name;
        if (data.telefon || data.phone)    document.getElementById('note-phone').value = data.telefon || data.phone;
        if (data.ordernummer || data.order) document.getElementById('note-order').value = data.ordernummer || data.order;

    } catch (err) {
        alert("Kunde inte analysera: " + err.message);
    } finally {
        if (spinner) spinner.classList.add('hidden');
        input.value = '';
    }
}

async function handleGMImageSelect(input) {
    const file = input.files[0];
    if (!file) return;

    showToast('📷', 'Skannar GM-rapport...', 3000);

    try {
        const compressed = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = (e) => {
                const img = new Image();
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    const maxW = 1024;
                    const scale = Math.min(1, maxW / img.width);
                    canvas.width = img.width * scale;
                    canvas.height = img.height * scale;
                    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
                    resolve(canvas.toDataURL('image/jpeg', 0.6));
                };
                img.src = e.target.result;
            };
            reader.readAsDataURL(file);
        });

        const { data, error } = await sb.functions.invoke('scan-gm-image', {
            body: { image_base64: compressed }
        });

        if (error) throw new Error(error.message);
        if (!data.gm || isNaN(data.gm)) throw new Error('Kunde inte hitta GM-värde');

        // Lägg in i dagens försäljning
        const gmValue = Math.round(Number(data.gm));
        inlineNumpadValue = String(gmValue);
        updateInlineNumpadDisplay();

        showToast('✅', `GM inlagt: ${gmValue.toLocaleString('sv-SE')} kr`, 3000);

    } catch (err) {
        showToast('❌', 'Kunde inte skanna: ' + err.message, 4000);
    } finally {
        input.value = '';
    }
}

// ==========================================
//  LÖN — prognos brutto/netto/skatt/bonus
// ==========================================
let lonViewDate = null;
let lonCfg = null;
let lonMonthly = {};
let lonAvdrag = 0;

function lonSetAvdrag(v){ lonAvdrag = v; const seg=document.getElementById('lon-avdrag-seg'); if(seg) seg.querySelectorAll('button').forEach(b=>b.classList.toggle('active', parseInt(b.dataset.av)===v)); lonRecalc(); }


// Standardvy: arbetsmånaden vars lön betalas ut INNEVARANDE månad (= föregående arbetsmånad).
// Det är den lön som just nu behandlas och som förra månadens lönearter hör till.
// Prognosen för innevarande arbetsmånad (utbetalas nästa månad) nås genom att navigera framåt.
function lonDefaultWorkDate(){
    const now = realToday;
    return new Date(now.getFullYear(), now.getMonth()-1, 1);
}
function lonPayoutDate(){ return new Date(lonViewDate.getFullYear(), lonViewDate.getMonth()+1, 1); }
// Bilagor gäller senast avslutade månad (föregående)
function lonUploadTarget(){ return new Date(realToday.getFullYear(), realToday.getMonth()-1, 1); }
function lonUploadTargetKey(){ const d=lonUploadTarget(); return `${d.getFullYear()}-${d.getMonth()+1}`; }

// Månadsnavigering i lönevyn (bakåt till tidigare, framåt till innevarande prognos)
function lonNavMonth(dir){
    if (!lonViewDate) lonViewDate = lonDefaultWorkDate();
    const d = new Date(lonViewDate.getFullYear(), lonViewDate.getMonth()+dir, 1);
    const maxD = new Date(realToday.getFullYear(), realToday.getMonth(), 1);      // innevarande = längsta prognos
    const minD = new Date(realToday.getFullYear(), realToday.getMonth()-11, 1);   // 12 mån bakåt
    if (d > maxD || d < minD) return;
    lonViewDate = d;
    lonFillFields(); lonRecalc();
}
window.lonNavMonth = lonNavMonth;
function lonHasFacit(key, slot){ const m=lonMonthly[key]; return !!(m && m['cal_'+slot]); }
function lonHasFile(key, slot){ const m=lonMonthly[key]; return !!(m && m['file_'+slot]); }
function lonHasProg(key, slot){ const m=lonMonthly[key]; return !!(m && m['prog_'+slot]); }
function lonMonthClosed(key){ return lonHasFacit(key,'tidrapport') && lonHasFacit(key,'lonespec'); }

 // bilagor alltid öppna – appen sorterar själv

// ---- Klassificering av en bilaga utifrån månaden i dokumentet ----
const LON_MONTHS=['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'];
function lonMonthIdx(y,m){ return y*12 + (m-1); }
function lonMonthLabel(key){ const p=key.split('-').map(Number); return `${LON_MONTHS[p[1]-1]} ${p[0]}`; }
function lonCurKey(){ return `${realToday.getFullYear()}-${realToday.getMonth()+1}`; }
function lonDetectedKey(data){
    if (data && data.manad_nr>=1 && data.manad_nr<=12){
        const y = (data.ar && data.ar>2020 && data.ar<2100) ? data.ar : realToday.getFullYear();
        return `${y}-${data.manad_nr}`;
    }
    return null;
}
function lonClassify(detKey){
    if(!detKey) return 'unknown';
    const p=detKey.split('-').map(Number);
    const diff = lonMonthIdx(realToday.getFullYear(), realToday.getMonth()+1) - lonMonthIdx(p[0], p[1]);
    if (diff <= 0) return 'prognos';
    if (diff === 1) return 'facit';
    if (diff === 2) return 'sent';
    return 'old';
}
function lonRecentMonthKeys(n){ n=n||4; const out=[]; for(let i=0;i<n;i++){ const d=new Date(realToday.getFullYear(), realToday.getMonth()-i+1, 1); out.push(`${d.getFullYear()}-${d.getMonth()+1}`); } return out; }
function lonApplyPrognos(data, key, slot){
    const m=lonMonthly[key]||{}; m['prog_'+slot]={ ob50:data.ob50, ob100:data.ob100, franvaro_tim:data.franvaro_tim }; lonMonthly[key]=m; lonSaveMonthly(); lonFillFields(); lonRecalc();
}
function lonUndoPrognos(key, slot){ const m=lonMonthly[key]; if(m){ delete m['prog_'+slot]; lonSaveMonthly(); lonFillFields(); lonRecalc(); } }
function lonClearFileKey(key, slot){ const m=lonMonthly[key]; if(m){ delete m['file_'+slot]; lonRaderaFilRad(key, slot); lonSaveMonthly(); } }

const LON_CFG_DEF = {
    manadslon: 29554, tillagg: 515, timpris: 181.14, timdivisor: 166, timModelV: 2,
    obWindows: {
        weekday: [ {from:'18:15', to:'20:00', bucket:50}, {from:'20:00', to:'24:00', bucket:100} ],
        sat:     [ {from:'12:00', to:'24:00', bucket:100} ],
        sun:     [ {from:'00:00', to:'24:00', bucket:100} ],
        red:     [ {from:'00:00', to:'24:00', bucket:100} ]
    },
    obCorr: { ob50: 1, ob100: 1 },
    franvCorr: 1,
    taxAnchors: [
        [10000,1196],[11000,1403],[11768,1568],[12000,1609],[13000,1815],[14000,2020],[15000,2219],[16000,2419],[17000,2662],[18000,2905],[19000,3148],
        [20000,3391],[21000,3634],[22000,3877],[23000,4120],[24000,4371],[25000,4622],[26000,4873],[26458,5024],[27000,5124],[28000,5376],[29000,5627],
        [30000,5878],[31000,6129],[32000,6381],[33000,6632],[34000,6883],[35000,7134],[36000,7386],[37000,7637],[38000,7888],[39000,8139],
        [40000,8402],[41000,8732],[42000,9062],[43000,9392],[44000,9722],[44015,9788],[45000,10052],[46000,10382],[47000,10712],[48000,11042],[49000,11372],
        [50000,11702],[51000,12032],[52000,12362],[53000,12692],[54000,13022],[55000,13352],[56000,13875],[57000,14405],[58000,14935],[59000,15465],
        [60000,15995],[62000,17055],[64000,18115],[66000,19175],[68000,20235],[70000,21295],[75000,23945],[80000,26595]
    ],
    bonusTiers: [{min:180000,max:240000,pct:10},{min:240000,max:350000,pct:12},{min:350000,max:null,pct:15}],
    bonusTiersByMonth: {
        11: [{min:260000,max:340000,pct:10},{min:340000,max:450000,pct:12},{min:450000,max:null,pct:15}],
        12: [{min:200000,max:260000,pct:10},{min:260000,max:370000,pct:12},{min:370000,max:null,pct:15}]
    },
    semLonDag: 3040,      // semesterlön per betald semesterdag (heltid) – lärs in från specar, kan överskridas manuellt
    semAvdragDag: 1323,   // (äldre fält, behålls för bakåtkompatibilitet)
    franvDagRate: 0.046,    // heldagsfrånvaro = (månadslön + tillägg) × 4,6 % = 1 383,17 (juli- och septemberspecen)
    semAvdragRate: 0.0468  // (ej längre använd i beräkningen – semesteravdrag = samma sats som franvDagRate, se lonRecalc)
};

function lonNormalizeCfg(c){
    if (!c || typeof c !== 'object') c = {};
    const D = LON_CFG_DEF;
    if (typeof c.manadslon !== 'number' || !c.manadslon) c.manadslon = D.manadslon;
    if (typeof c.tillagg !== 'number') c.tillagg = D.tillagg;
    if (!c.timdivisor) c.timdivisor = D.timdivisor;
    if (typeof c.timpris !== 'number') c.timpris = D.timpris;
    if (!c.obWindows) c.obWindows = JSON.parse(JSON.stringify(D.obWindows));
    if (!c.obCorr || typeof c.obCorr.ob50 !== 'number' || typeof c.obCorr.ob100 !== 'number') c.obCorr = { ob50:1, ob100:1 };
    if (typeof c.franvCorr !== 'number' || !c.franvCorr) c.franvCorr = 1;
    if (typeof c.semesterRate !== 'number') c.semesterRate = 0.8;
    if (typeof c.semLonDag !== 'number' || !c.semLonDag) c.semLonDag = D.semLonDag;
    if (typeof c.semAvdragDag !== 'number' || !c.semAvdragDag) c.semAvdragDag = D.semAvdragDag;
    if (typeof c.franvDagRate !== 'number' || !c.franvDagRate) c.franvDagRate = D.franvDagRate;
    if (typeof c.semAvdragRate !== 'number' || !c.semAvdragRate) c.semAvdragRate = D.semAvdragRate;
    // Engångsmigrering: frånvaromodellen gjordes om (heldagar räknas nu separat).
    // Den gamla franvCorr var uppblåst för att kompensera för heldagar → nollställ och lär om.
    // v3: franvCorr lärdes in mot en bas som dubbelräknade heldagar (tidrapportens totaltimmar).
    // Den blev ~0,72 och drog ner avdraget felaktigt. Nollställs och lärs om från specarna.
    if (c.franvModelV !== 3 && c.franvModelV !== 4) { c.franvCorr = 1; c.franvModelV = 3; }
    // Dagsavdraget är 4,6 % av månadslön + tillägg: 30 069 × 4,6 % = 1 383,17, exakt
    // det som står på juli- (semester) och septemberspecen (VAB heltid). Förut
    // 4,68 % av bara månadslönen = 1 383,13. Augustis 1 307,35 är undantaget.
    if (c.franvModelV !== 4) { c.franvDagRate = 0.046; c.franvCorr = 1; c.franvModelV = 4; }
    // obCorr lärdes in mot månader där schemafilen bara täckte en del av månaden.
    // Faktorn blev 1,851 och gjorde OB-prognosen 85 % för hög. Kalibreringen kräver
    // nu full täckning, så nollställ en gång och lär om på rätt underlag.
    if (c.obModelV !== 2) { c.obCorr = { ob50:1, ob100:1 }; c.obModelV = 2; }
    // Timlönen är (månadslön + individuellt tillägg) / 166, inte månadslön / 163,17.
    // Lönespecen säger 181,14 på varje timrad (OB, FL och VAB del av dag), och
    // (29 554 + 515) / 166 = 181,14 exakt. Den gamla formeln gav 181,12.
    if (c.timModelV !== 2) { c.timdivisor = 166; c.timModelV = 2; }
    // Engångsuppdatering: semesterlön/dag var kvar på fjolårets faktiska värde (2844).
    // Uppskattat för intjänandeår apr 2025–mar 2026 ≈ 3040. Skrivs bara över om du inte satt värdet manuellt.
    if (c.semLonV !== 2) { if (!c.semLonManual) c.semLonDag = D.semLonDag; c.semLonV = 2; }
    if (!Array.isArray(c.taxAnchors) || c.taxAnchors.length < 30) c.taxAnchors = JSON.parse(JSON.stringify(D.taxAnchors));
    if (!Array.isArray(c.bonusTiers) || !c.bonusTiers.length) c.bonusTiers = JSON.parse(JSON.stringify(D.bonusTiers));
    if (!c.bonusTiersByMonth || typeof c.bonusTiersByMonth !== 'object') c.bonusTiersByMonth = JSON.parse(JSON.stringify(D.bonusTiersByMonth));
    return c;
}
function lonLoad() {
    let loaded = null;
    try { loaded = JSON.parse(localStorage.getItem('sf_lon_cfg')); } catch(e){ loaded = null; }
    lonCfg = lonNormalizeCfg(loaded || JSON.parse(JSON.stringify(LON_CFG_DEF)));
    try { lonMonthly = JSON.parse(localStorage.getItem('sf_lon_monthly')) || {}; } catch(e){ lonMonthly = {}; }
}
function lonSaveCfg(){ try { localStorage.setItem('sf_lon_cfg', JSON.stringify(lonCfg)); } catch(e){} lonPushRemote('cfg', lonCfg); }
function lonSaveMonthly(){ try { localStorage.setItem('sf_lon_monthly', JSON.stringify(lonUtanBilddata(lonMonthly))); } catch(e){} lonPushRemote('monthly', lonMonthly); }

// ---- Lönedatan mot molnet ----
// 1. Bilderna (file_*.data) ligger BARA i molnet. localStorage rymmer ~5 M tecken
//    och åtta lönespecsbilder tog 3,4 M av dem – fyra till och sparningen
//    misslyckades tyst, så telefonens kopia frös.
// 2. Inget skickas upp förrän molnet lästs. Förut skickade lönefliken upp
//    telefonens kopia FÖRST och läste molnet sedan – en gammal kopia kunde
//    skriva över den riktiga innan appen ens sett den.
// 3. Identiskt innehåll skickas inte igen. Varje öppning av fliken laddade
//    upp hela lönedatan två–tre gånger, ~6,7 MB.
let lonMolnLast = false;          // har molnet lästs i den här sessionen?
const lonSistSkickat = {};        // id -> det molnet har just nu, i stabil form
// Signaturen som avgör om något behöver laddas upp. Fält som appen räknar fram själv
// (OB-uppskattning ur schemat, inlärda OB-timmar, frånvarotimmar ur kalendern) och tomma
// värden räknas inte: förut växlade de fram och tillbaka och laddade upp all lönedata
// med bilder (cirka 5 MB) två gånger varje gång Lön öppnades.
const LON_HARLEDDA = new Set(['rawOb50', 'rawOb100', 'actualOb50', 'actualOb100', 'franv', 'omlast_v2', 'omlast_v3', 'omlast_v4', 'omlast_fel']);
function lonSignatur(id, data){
    if (id !== 'monthly' || !data || typeof data !== 'object') return lonStabil(data);
    const ut = {};
    for (const k of Object.keys(data)) {
        const m = data[k];
        if (!m || typeof m !== 'object' || Array.isArray(m)) { if (m != null) ut[k] = m; continue; }
        const r = {};
        for (const f of Object.keys(m)) {
            if (LON_HARLEDDA.has(f) || m[f] == null) continue;
            r[f] = (f.startsWith('file_') && typeof m[f] === 'object') ? { name: m[f].name } : m[f];     // bilden själv ligger i en egen rad
        }
        if (Object.keys(r).length) ut[k] = r;
    }
    return lonStabil(ut);
}
let lonSynkPagar = null;

function lonUtanBilddata(m){
    const ut = {};
    for (const k in m){
        const v = m[k];
        if (!v || typeof v !== 'object' || Array.isArray(v)) { ut[k] = v; continue; }
        const r = {};
        for (const f in v){
            // Namnet räcker för listan över bilagor; själva bilden hämtas ur molnet.
            if (f.startsWith('file_') && v[f] && typeof v[f] === 'object') r[f] = v[f].remote ? { name: v[f].name, remote: true } : { name: v[f].name };
            else r[f] = v[f];
        }
        ut[k] = r;
    }
    return ut;
}
// En bilaga som bara har sitt namn kvar kommer från telefonens avskalade kopia.
// Den får aldrig skickas upp – då skulle bilden i molnet raderas.
function lonHarBildstubb(m){
    for (const k in m){
        const v = m[k]; if (!v || typeof v !== 'object') continue;
        for (const f in v) if (f.startsWith('file_') && v[f] && typeof v[f] === 'object' && !v[f].data && !v[f].remote) return true;
    }
    return false;
}
// Postgres sorterar om nycklarna i jsonb, så vanlig JSON.stringify skulle se
// varje läst kopia som "ändrad". Jämför med sorterade nycklar.
function lonStabil(o){
    if (o === null || typeof o !== 'object') return JSON.stringify(o);
    if (Array.isArray(o)) return '[' + o.map(lonStabil).join(',') + ']';
    return '{' + Object.keys(o).sort().map(k => JSON.stringify(k) + ':' + lonStabil(o[k])).join(',') + '}';
}
function lonKey(){ return `${lonViewDate.getFullYear()}-${lonViewDate.getMonth()+1}`; }

function getMonthlySales(y, m){
    let tot = 0; const dim = new Date(y, m, 0).getDate();
    for (let d=1; d<=dim; d++){ const o = db.d[`${y}-${m}-${d}`]; if (o && o.s) tot += o.s; }
    return tot;
}
// Räknar HELA dagars frånvaro (ingen registrerad deltimme) – Föräldraledig/VAB/Tjänstledig.
// Sjuk hanteras EJ här eftersom sjuklön följer andra regler (80% ersättning + karensavdrag), inte ett fast heldagsavdrag.
// EN gemensam regel för hela appen (Frånvaro-listan OCH löneberäkningen använder denna):
//   inga timmar alls            → heldag
//   timmar >= 7,5 (en full dag) → heldag  (fångar Quinyx "24 tim"-buggen och 9,5 tim-fall)
//   timmar < 7,5                → deldag, räknas som timmar
// En arbetsdag motsvarar 7,64 tim (163,17 tim/mån × 4,68 %).
const FULL_DAY_HOURS = 7.5;
function isWholeDayAbsence(k){
    const o = db.d[k] || {};
    if (!o.abs) return false;
    if (!o.abs_hours) return true;
    const q = db.q[k]; if (q && q.ledig_h > 0 && !(q.work_h > 0)) return true;   // hela passet borta, även ett kort helgpass
    return o.abs_hours >= FULL_DAY_HOURS;
}
// Exakt samma urval av frånvarotyper som Frånvaro-listan visar.
const ABS_TYPES = ['Sjuk','VAB','VAB Belma','VAB Wilma','Föräldraledig','Föräldraledig Belma','Föräldraledig Wilma','Semester','Tjänstledig','Sen/tidig','Åtgärd krävs'];

// ★ ENDA SANNINGEN för månadens frånvaro. Både Frånvaro-listan och Lön läser HÄRIFRÅN,
//   så de kan per definition inte visa olika. Går igenom dagarna en gång och klassar varje dag
//   som heldag eller deldag med exakt samma regel som listan renderar.
//   Dagar utan registrerad frånvarotyp (t.ex. lösa abs_hours från Quinyx, 'Ledig') ignoreras helt
//   – de syns inte i Frånvaro-listan och ska därför inte heller ge löneavdrag.
function getMonthAbsenceBreakdown(y, m){
    const dim = new Date(y, m, 0).getDate();
    const items = []; let wholeDays = 0, hours = 0;
    for (let d=1; d<=dim; d++){
        const k = `${y}-${m}-${d}`; const o = db.d[k] || {};
        const reason = o.abs;
        if (!reason || !ABS_TYPES.some(a => reason.includes(a))) continue;
        const whole = isWholeDayAbsence(k);
        const h = whole ? 0 : (o.abs_hours || 0);
        // Arbetsgivaren drar en frånvarodag bara om du hade ett PASS den dagen – också lördag och söndag. Verifierat mot alla
        // tolv specar 2026: sön 28 juni (VAB) drogs, och i november drogs sön 1, lör 7 och sön 8. Veckodagen avgör alltså inte,
        // schemat gör det (antalet dagar i en spec är färre än kalenderdagarna i perioden). En helgdag utan känt pass räknas
        // därför inte, om den inte markerats i cfg.helgDrag (för dagar där schemat inte finns kvar).
        const dow = new Date(y, m - 1, d).getDay(), helgDrar = !!(lonCfg && lonCfg.helgDrag && lonCfg.helgDrag[k]);
        const helg = (dow === 0 || dow === 6) && !reason.includes('Sjuk') && !helgDrar && !harPass(k);
        items.push({ k, d, reason, whole, hours: h, helg });
        if (helg) { items[items.length-1].vikt = 0; continue; }
        if (reason === 'Åtgärd krävs') continue;          // ingen lön påverkas
        if (reason.includes('Semester')) continue;        // semester hanteras som semestertillägg
        if (whole){ if (!reason.includes('Sjuk')) { const v = franvDagVikt(k); items[items.length-1].vikt = v; wholeDays += v; } }  // sjuk = egna regler (sjuklön/karens)
        else hours += h;
    }
    return { items, wholeDays: Math.round(wholeDays), hours: Math.round(hours*100)/100 };
}
// ============================================================
//  UNDERLAG TILL FÖRSÄKRINGSKASSAN
//  Samma regel som appen alltid räknat med: andelen av dagens arbetstid
//  du var borta avgör nivån, avrundat NEDÅT till närmaste 25/50/75/100 %
//  (FK ersätter bara den del du faktiskt var borta, så man får inte runda uppåt).
//  Under 25 % ger ingen ersättning.
//  Skulle jobba: Quinyx delar ett pass i arbetad del + ledig del, så
//  skulle jobba = arbetat + borta. Har du själv skrivit in timmar på ett
//  pass som Quinyx inte delat är passet (work_h) hela den planerade tiden.
//  Heldag: hela passet borta. Saknas schemat räknas snittet för veckodagen.
// ============================================================
// ---- Extrapass: pass du själv begärt utöver schemat ----
// Quinyx betalar dem som mertid (grundlön, ev. tillägg), inte som OB. Markeringen sparas i cfg-raden
// (molnet). Beräkningen ändras inte förrän lönespecen visat hur mertiden betalas.
function extraPassArDet(k){ return !!(typeof lonCfg !== 'undefined' && lonCfg && lonCfg.extraPass && lonCfg.extraPass[k]); }
function extraPassVaxla(k){
    if (typeof lonCfg === 'undefined' || !lonCfg) return null;
    const m = lonCfg.extraPass = lonCfg.extraPass || {};
    if (m[k]) delete m[k]; else m[k] = 1;
    try { lonSaveCfg(); } catch(e){}
    return !!m[k];
}
function extraPassIManad(y, mo){
    const ut = { dagar: 0, tim: 0 }; if (typeof lonCfg === 'undefined' || !lonCfg || !lonCfg.extraPass) return ut;
    Object.keys(lonCfg.extraPass).forEach(k => { const p = k.split('-'); if (+p[0] !== y || +p[1] !== mo) return; const q = db.q[k]; ut.dagar++; ut.tim += (q && q.work_h) || 0; });
    return ut;
}
window.extraPassArDet = extraPassArDet; window.extraPassVaxla = extraPassVaxla; window.extraPassIManad = extraPassIManad;
function fkNiva(andel){ return andel >= 100 ? 100 : andel >= 75 ? 75 : andel >= 50 ? 50 : andel >= 25 ? 25 : 0; }
// Schemat finns bara kvar för en period. Planerade timmar för frånvarodagar sparas därför
// i lönens cfg-rad (molnet) medan schemat finns, så att underlaget är exakt även senare.
let fkSparTimer = null;
function fkMinns(k, plan){
    if (typeof lonCfg === 'undefined' || !lonCfg) return;
    const m = lonCfg.fkPlan = lonCfg.fkPlan || {}, v = Math.round(plan * 100) / 100;
    if (m[k] === v) return;
    m[k] = v; clearTimeout(fkSparTimer); fkSparTimer = setTimeout(() => { try { lonSaveCfg(); } catch(e){} }, 1500);
}
function fkUnderlag(k){
    const o = db.d[k] || {}, q = db.q[k] || {};
    if (!o.abs || o.abs === 'Ledig' || o.abs === 'Åtgärd krävs') return null;
    const hel = isWholeDayAbsence(k);
    const harSchema = q.work_h > 0 || q.ledig_h > 0;
    const sparad = (typeof lonCfg !== 'undefined' && lonCfg && lonCfg.fkPlan) ? lonCfg.fkPlan[k] : null;
    let plan, borta, uppskattad = false;
    if (hel) {
        plan = harSchema ? (q.work_h || 0) + (q.ledig_h || 0) : (sparad != null ? sparad : dayHours(k));
        uppskattad = !harSchema && sparad == null;
        borta = plan;
    } else {
        borta = +o.abs_hours || +q.ledig_h || 0;
        if (harSchema) plan = q.ledig_h > 0 ? (q.work_h || 0) + q.ledig_h : q.work_h;
        else if (sparad != null) plan = sparad;
        else { plan = dayHours(k); uppskattad = true; }
        if (borta > plan) plan = borta;
    }
    if (harSchema) fkMinns(k, plan);
    const andel = plan > 0 ? Math.min(100, borta / plan * 100) : 100;
    // Uppskattad arbetstid: lita på nivån som räknades ut när schemat fanns
    const fk = hel ? 100 : (uppskattad && o.fk_perc != null ? +o.fk_perc : fkNiva(andel));
    const fkTyp = /^(VAB|Föräldraledig)/.test(o.abs);
    return { k, typ: o.abs, hel, plan, borta, andel, fk, fkTyp, uppskattad };
}
function fkTid(h){ const m = Math.round((+h || 0) * 60), t = Math.floor(m / 60), r = m % 60; return r ? (t ? `${t} h ${r} min` : `${r} min`) : `${t} h`; }
window.fkUnderlag = fkUnderlag; window.fkTid = fkTid; window.fkNiva = fkNiva;
// Arbetsgivaren drar bara för dagar du hade PASS (verifierat mot oktober 2026:
// 7 dagar dragna, inte 9 kalenderdagar). En frånvarodag väger därför:
//  1 – dagen hade ett pass i schemat (eller ett pass som ersatts av frånvaro med tid)
//  0 – schemat är känt för dagen och där fanns inget pass (ledig dag)
//  1 – dagen är en röd heldagspost i Quinyx där passet inte längre syns. Det går inte att registrera
//      VAB eller föräldraledighet på en dag utan pass, så posten betyder att du var schemalagd
//      (bekräftat av dig 30 nov: varje röd dag hade pass). Helger ger aldrig avdrag, se
//      getMonthAbsenceBreakdown.
//  annars – okänd dag utan schemadata: andelen vardagar med pass de senaste åtta veckorna.
function harPass(k){
    const q = db.q[k];
    return !!(q && (q.start || q.work_h > 0 || q.ledig_h > 0)) || !!schedMemory[k];
}
function franvDagVikt(k){
    if (harPass(k)) return 1;
    const q = db.q[k], p = String(k).split('-'), dt = new Date(+p[0], +p[1]-1, +p[2]);
    if (q && q.ledigHeldag) return 1;
    const kant = typeof schemaTackning !== 'undefined' && schemaTackning && dt >= schemaTackning.min && dt <= schemaTackning.max;
    if (kant) return 0;
    return passPerDag(dt);
}
const passPerDagCache = {};
function passPerDag(dt){
    const nyckel = dt.getFullYear() + '-' + dt.getMonth() + '-' + Object.keys(db.q).length;
    if (nyckel in passPerDagCache) return passPerDagCache[nyckel];
    let pass = 0, kanda = 0;
    for (let i = 1; i <= 56; i++){
        const d = new Date(dt.getFullYear(), dt.getMonth(), 1); d.setDate(d.getDate() - i);
        if (d.getDay() === 0 || d.getDay() === 6) continue;   // bara vardagar ger avdrag
        const k = `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`, q = db.q[k];
        if (q && q.ledigHeldag) continue;            // frånvaroblock säger inget om vanliga veckor
        const kant = typeof schemaTackning !== 'undefined' && schemaTackning && d >= schemaTackning.min && d <= schemaTackning.max;
        if (!kant && !schedMemory[k]) continue;
        kanda++; if (harPass(k)) pass++;
    }
    const v = kanda >= 10 ? pass / kanda : 1;   // för lite underlag: en vardag räknas som pass
    return (passPerDagCache[nyckel] = v);
}
function getMonthlyFranvaroWholeDays(y, m){ return getMonthAbsenceBreakdown(y, m).wholeDays; }
function getMonthlyFranvaroHours(y, m){ return getMonthAbsenceBreakdown(y, m).hours; }
// Antal betalda semesterdagar (vardagar mån–fre) i månaden – för semestertillägg
// Semester registreras av Quinyx på alla 7 veckodagar, men bara vardagar förbrukar
// semesterdagar ur saldot och ger semesterlön. Rubriken visade kalenderdagar, vilket såg ut
// som att fler dagar tagits ut än vad som faktiskt dragits (9 kalenderdagar = 5 semesterdagar).
function absCountLabel(reason, days){
    const n = days.length;
    if ((reason||'').includes('Semester')){
        let wd = 0;
        days.forEach(it => {
            const p = String(it.k).split('-');
            const dow = new Date(+p[0], +p[1]-1, +p[2]).getDay();
            if (dow !== 0 && dow !== 6) wd++;
        });
        return `${wd} semesterdagar`;
    }
    return `${n} ${n === 1 ? 'dag' : 'dagar'}`;
}
function getMonthlySemesterDays(y, m){
    return getMonthlySemesterInfo(y, m).days;
}
// Semesterlön betalas per UTTAGEN semesterdag (vardag), men semesteravdrag görs bara för dagar
// du faktiskt var SCHEMALAGD. Verifierat mot lönespec juli 2026: 20 dagar semesterlön (3450,53×20)
// men bara 17 dagars avdrag (1383,17×17) – juli hade 20 skift varav 3 var föräldralediga.
// Saknas schemadata helt för månaden (schemat ej släppt än) antas alla dagar schemalagda.
// Semesterlön betalas per UTTAGEN semesterdag (vardag mån–fre), men semesteravdrag görs för
// ALLA dagar du var schemalagd – även lördag/söndag. Verifierat mot lönespec juli 2026:
// 20 dagar semesterlön (3450,53×20 = alla vardagar 6–31 juli) men 17 dagars avdrag (1383,17×17
// = de pass som fanns i perioden). Quinyx registrerar semester på alla 7 veckodagar, så helgpass
// under semester MÅSTE ge avdrag annars blir bruttolönen för hög.
function getMonthlySemesterInfo(y, m){
    let days = 0, sched = 0, anyQ = false;
    const dim = new Date(y, m, 0).getDate();
    for (let d=1; d<=dim; d++){
        const k = `${y}-${m}-${d}`; const o = db.d[k];
        if (wasScheduled(k)) anyQ = true;
        if (!o || !(o.abs||'').includes('Semester')) continue;
        const wd = new Date(y, m-1, d).getDay();
        if (wd!==0 && wd!==6) days++;      // semesterlön + saldoavräkning: bara vardagar
        if (wasScheduled(k)) sched++;      // avdrag: varje schemalagd dag, helg inkluderad
    }
    return { days, sched: anyQ ? sched : days, hasSchedule: anyQ };
}
function lonTimlon(manadslon){
    const till = (lonCfg && typeof lonCfg.tillagg === 'number') ? lonCfg.tillagg : LON_CFG_DEF.tillagg;
    const div = (lonCfg && lonCfg.timdivisor) || LON_CFG_DEF.timdivisor;
    return (manadslon + till) / div;
}
function lonDagsats(manadslon){
    const till = (lonCfg && typeof lonCfg.tillagg === 'number') ? lonCfg.tillagg : LON_CFG_DEF.tillagg;
    return (manadslon + till) * ((lonCfg && lonCfg.franvDagRate) || LON_CFG_DEF.franvDagRate);
}
// Skannern av lönespecen lade i september KRONOR i fälten för TIMMAR:
// ob50 = 747,2 (= 90,57 kr × 8,25 tim) och ob100 = 3 048,59 (= 181,14 × 16,83).
// Appen räknade då OB till 619 895 kr. Mer än 80 OB-timmar på en månad går
// inte (heltid är 166), så ett sådant värde är kronor och delas med satsen.
// Blir det ändå orimligt kastas det, och appen räknar själv.
const LON_MAX_OB_TIM = 80;
function lonRensaOB(d){
    if (!d || typeof d !== 'object') return d;
    const H = lonTimlon((lonCfg && lonCfg.manadslon) || LON_CFG_DEF.manadslon);
    const fix = (v, sats) => {
        if (v == null || v === '') return v;
        let t = +v; if (!isFinite(t) || t < 0) return null;
        if (t > LON_MAX_OB_TIM) t = Math.round(t / sats * 100) / 100;
        return t > LON_MAX_OB_TIM ? null : t;
    };
    const ut = { ...d };
    if ('ob50' in d)  ut.ob50  = fix(d.ob50,  H * 0.5);
    if ('ob100' in d) ut.ob100 = fix(d.ob100, H);
    return ut;
}
function lonTimpris(){ const mn = lonNum('lon-cfg-manadslon') || (lonCfg && lonCfg.manadslon) || LON_CFG_DEF.manadslon; return Math.round(lonTimlon(mn)*100)/100; }

// ---- Svenska röda dagar (helgdagar) ----
function lonEaster(y){ const a=y%19,b=Math.floor(y/100),c=y%100,d=Math.floor(b/4),e=b%4,f=Math.floor((b+8)/25),g=Math.floor((b-f+1)/3),h=(19*a+b-d-g+15)%30,i=Math.floor(c/4),k=c%4,l=(32+2*e+2*i-h-k)%7,m=Math.floor((a+11*h+22*l)/451),mo=Math.floor((h+l-7*m+114)/31),da=((h+l-7*m+114)%31)+1; return new Date(y,mo-1,da); }
function lonHolidays(y){
    const s=new Set(); const add=(d)=>s.add(`${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`);
    [[0,1],[0,6],[4,1],[5,6],[11,24],[11,25],[11,26],[11,31]].forEach(([mo,da])=>add(new Date(y,mo,da)));
    const e=lonEaster(y); const off=(n)=>{const d=new Date(e); d.setDate(e.getDate()+n); return d;};
    add(off(-2)); add(off(1)); add(off(39)); add(off(49)); // långfredag, annandag påsk, Kristi himmelsfärd, pingstdagen
    // Midsommardagen = lördag 20-26 juni; Alla helgons dag = lördag 31okt-6nov
    for(let d=20; d<=26; d++){ const dt=new Date(y,5,d); if(dt.getDay()===6) add(dt); }
    for(let d=31; d<=37; d++){ const dt=new Date(y,9,d); if(dt.getDay()===6) add(dt); }
    return s;
}
function lonMinutes(t){ const p=String(t).split(':'); return (parseInt(p[0])||0)*60+(parseInt(p[1])||0); }
function lonOverlap(s1,e1,s2,e2){ return Math.max(0, Math.min(e1,e2)-Math.max(s1,s2)); }

// ---- Skatta OB-timmar ur passen i appen (rå, utan korrektion) ----
function lonEstimateOBraw(y, m){
    const dim = new Date(y, m, 0).getDate();
    const hol = lonHolidays(y);
    const W = (lonCfg.obWindows || LON_CFG_DEF.obWindows);
    let ob50=0, ob100=0;
    for (let d=1; d<=dim; d++){
        const k=`${y}-${m}-${d}`; const q=db.q[k]; if(!q || !q.start || !q.end) continue;
        const o=db.d[k]||{}; if(o.abs && o.abs!=='Åtgärd krävs' && isWholeDayAbsence(k)) continue;   // del av dag: jobbade timmar ger OB
        if (extraPassArDet(k)) continue;   // extrapass betalas som mertid (grundlön), aldrig som OB – bekräftat av decemberspecen
        const ds=lonMinutes(q.start), de=lonMinutes(q.end); if(de<=ds) continue;
        const dow=new Date(y,m-1,d).getDay();
        const isRed = hol.has(k);
        let wins = isRed ? W.red : (dow===0 ? W.sun : (dow===6 ? W.sat : W.weekday));
        wins.forEach(w=>{ const h=lonOverlap(ds,de,lonMinutes(w.from), w.to==='24:00'?1440:lonMinutes(w.to))/60; if(h>0){ if(w.bucket===100) ob100+=h; else ob50+=h; } });
    }
    return { ob50: Math.round(ob50*100)/100, ob100: Math.round(ob100*100)/100 };
}
function lonEstimateOB(y, m){
    const r=lonEstimateOBraw(y,m); const c=lonCfg.obCorr||{ob50:1,ob100:1};
    return { ob50: Math.round(r.ob50*(c.ob50||1)*100)/100, ob100: Math.round(r.ob100*(c.ob100||1)*100)/100 };
}

// Fryser månadens råa OB-uppskattning medan schemafilen fortfarande täcker hela
// månaden. Feeden är ett rullande fönster, så utan en sparad kopia går underlaget
// förlorat – och kalibreringen skulle då jämföra facit mot en halv månad.
function sparaRaOB(){
    if (!schemaTackning || !lonCfg || !lonMonthly) return;
    let andrat = false;
    const d = new Date(schemaTackning.min.getFullYear(), schemaTackning.min.getMonth(), 1);
    const slut = schemaTackning.max;
    while (d <= slut){
        const y = d.getFullYear(), mo = d.getMonth()+1;
        if (schemaTackerManad(y, mo)){
            const k = `${y}-${mo}`;
            const est = lonEstimateOBraw(y, mo);
            const rec = lonMonthly[k] || {};
            if (rec.rawOb50 !== est.ob50 || rec.rawOb100 !== est.ob100){
                rec.rawOb50 = est.ob50; rec.rawOb100 = est.ob100;
                lonMonthly[k] = rec; andrat = true;
            }
        }
        d.setMonth(d.getMonth()+1);
    }
    if (andrat) lonSaveMonthly();
}
window.sparaRaOB = sparaRaOB;

// ---- Inlärning (FAIL-SAFE): spara råvärden per månad+typ; senaste gäller; räkna om allt från grunden ----
function lonApplyCalibration(d, monthKey, slot){
    const k = monthKey || lonUploadTargetKey();
    const m = lonMonthly[k] || {};
    m['cal_'+(slot||'lonespec')] = lonRensaOB(d);   // skriv över – senaste bilagan gäller, inget snitt
    lonMonthly[k] = m;
    lonRecomputeLearning();
    lonSaveMonthly(); lonSaveCfg();
    if (lonViewDate) { lonFillFields(); lonRecalc(); }      // Lön-fliken kan vara oöppnad (då finns ingen vald månad)
}
function lonClearCalibration(monthKey, slot){
    const m = lonMonthly[monthKey]; if(!m) return;
    delete m['cal_'+slot];
    lonRecomputeLearning();
    lonSaveMonthly(); lonSaveCfg();
}
// Räknar om obCorr/franvCorr/skattepunkter/grundlön ENBART utifrån de bilagor som finns just nu
function lonRecomputeLearning(){
    lonCfg.taxAnchors = JSON.parse(JSON.stringify(LON_CFG_DEF.taxAnchors));
    lonCfg.obCorr = { ob50:1, ob100:1 };
    lonCfg.franvCorr = 1;
    const r50=[], r100=[], rfranv=[]; let latestBase=null, latestIdx=-1;
    let latestSemLon=null, latestSemAvdrag=null, latestSemIdx=-1;
    let latestSaldo=null, latestSaldoIdx=-1;
    const sane=(ratio)=> (ratio>=0.4 && ratio<=2.5);   // utanför detta = troligen fel månad → ignorera
    Object.keys(lonMonthly).forEach(mk=>{
        if (mk==='_uploads' || !/^\d{4}-\d{1,2}$/.test(mk)) return;
        const rec = lonMonthly[mk]; if(!rec || typeof rec!=='object') return;
        const tid = lonRensaOB(rec.cal_tidrapport || {}), spec = lonRensaOB(rec.cal_lonespec || {});
        const parts = mk.split('-'); const y=+parts[0], mo=+parts[1];
        const pick=(a,b)=> (a!=null? a : (b!=null? b : null));
        // En tidrapport som laddades upp MEDAN månaden pågick hamnar i prog_ och
        // räknades aldrig som underlag. När månaden väl är slut är de siffrorna
        // definitiva – annars blir riktiga värden liggande oanvända för alltid.
        const manadSlut = new Date(y, mo, 0) < realToday;
        const prog = (manadSlut && rec.prog_tidrapport) ? lonRensaOB(rec.prog_tidrapport) : {};
        const ob50a  = pick(spec.ob50,  pick(tid.ob50,  prog.ob50));
        const ob100a = pick(spec.ob100, pick(tid.ob100, prog.ob100));
        // Uppskattningen MÅSTE bygga på ett schema som täcker hela månaden. Annars
        // jämförs en hel månads lönespec mot en halv månads uppskattning, och kvoten
        // blir ren artefakt – det var så obCorr.ob100 blev 1,851 (17,58 tim facit mot
        // 9,50 tim uppskattat, där schemafilen bara nådde från 23 augusti).
        const est = (rec.rawOb50 != null || rec.rawOb100 != null)
                  ? { ob50: rec.rawOb50 || 0, ob100: rec.rawOb100 || 0 }
                  : (schemaTackerManad(y, mo) ? lonEstimateOBraw(y, mo) : null);
        if (est){
            if (ob50a!=null && est.ob50>0 && sane(ob50a/est.ob50)) r50.push(ob50a/est.ob50);
            if (ob100a!=null && est.ob100>0 && sane(ob100a/est.ob100)) r100.push(ob100a/est.ob100);
        }
        // Basen tas alltid från kalendern (specens/tidrapportens "frånvaro tim" är en totalsumma
        // som även innehåller heldagarna → skulle blåsa upp franvCorr igen).
        const brk = getMonthAbsenceBreakdown(y, mo);
        const ftim = brk.hours;
        const fkr = spec.franvaro_avdrag_kr;
        // Basen måste spegla SAMMA sak som specens totalbelopp: timmar + heldagar.
        // (Tidigare jämfördes totalen mot enbart timmar → franvCorr blåstes upp och gav dubbelräkning.)
        const mlon = lonCfg.manadslon;
        const baseTim = (ftim||0) * lonTimlon(mlon);
        const baseHel = getMonthlyFranvaroWholeDays(y,mo) * lonDagsats(mlon);
        const base = baseTim + baseHel;
        if (fkr!=null && base>0 && sane(Math.abs(fkr)/base)) rfranv.push(Math.abs(fkr)/base);
        if (spec.brutto!=null && spec.skatt!=null && +spec.brutto>5000){
            const g=Math.round(+spec.brutto), tax=Math.round(Math.abs(+spec.skatt));
            const a=lonCfg.taxAnchors; const idx=a.findIndex(p=>Math.abs(p[0]-g)<=50);
            if(idx>=0) a[idx]=[g,tax]; else a.push([g,tax]);
        }
        if (spec.manadslon!=null && +spec.manadslon>10000 && +spec.manadslon<60000){ const ix=y*12+mo; if(ix>latestIdx){ latestIdx=ix; latestBase=+spec.manadslon; } }
        // Lär in semesterlön/dag + avdrag/dag (senaste semestermånad gäller)
        if (spec.sem_lon_dag!=null && +spec.sem_lon_dag>500 && +spec.sem_lon_dag<8000){ const ix=y*12+mo; if(ix>latestSemIdx){ latestSemIdx=ix; latestSemLon=+spec.sem_lon_dag; if(spec.sem_avdrag_dag!=null && +spec.sem_avdrag_dag>300) latestSemAvdrag=Math.abs(+spec.sem_avdrag_dag); } }
        // Saldo "Betald semester" – gäller vid slutet av denna arbetsmånad, senaste specen vinner
        if (spec.sem_saldo_betald!=null && +spec.sem_saldo_betald>=0 && +spec.sem_saldo_betald<=60){
            const ix=y*12+mo; if(ix>latestSaldoIdx){ latestSaldoIdx=ix; latestSaldo={ days: Math.round(+spec.sem_saldo_betald), key: `${y}-${mo}` }; }
        }
        rec.actualOb50 = ob50a; rec.actualOb100 = ob100a;
        if (ftim!=null) rec.franv = ftim;
    });
    const avg=(arr)=> arr.length ? arr.reduce((s,x)=>s+x,0)/arr.length : 1;
    const clamp=(v)=> Math.min(2, Math.max(0.5, v));
    lonCfg.obCorr.ob50 = Math.round(clamp(avg(r50))*1000)/1000;
    lonCfg.obCorr.ob100 = Math.round(clamp(avg(r100))*1000)/1000;
    // franvCorr är BORTTAGEN som inlärd faktor. Den fanns för att kompensera en trasig modell.
    // Modellen är nu verifierad exakt mot lönespec (1383,17/dag, 181,13/tim), så en snittfaktor
    // över gamla månader kan bara införa fel – en enda felaktig månad drog ner den till 0,72.
    lonCfg.franvCorr = 1;
    // Sen ankomst/tidig hemgång kommer från stämpelklockan och finns inte i schemat. Snittet av
    // de senaste tre specarna används i uppskattningen tills månadens spec finns.
    { const sen = []; Object.keys(lonMonthly).filter(k => /^\d{4}-\d{1,2}$/.test(k)).sort((a, b) => { const x = a.split('-').map(Number), y = b.split('-').map(Number); return (y[0]*12+y[1]) - (x[0]*12+x[1]); })
        .forEach(k => { const sp = (lonMonthly[k] || {}).cal_lonespec; if (sp && sp.sen_avdrag_kr != null && isFinite(+sp.sen_avdrag_kr) && sen.length < 3) sen.push(+sp.sen_avdrag_kr); });
      lonCfg.senKr = sen.length ? Math.round(sen.reduce((a, b) => a + b, 0) / sen.length * 100) / 100 : 0; }
    if (latestBase) lonCfg.manadslon = latestBase;
    // Applicera inlärd semesterlön/dag om ingen manuell override är satt
    if (latestSemLon && !lonCfg.semLonManual) lonCfg.semLonDag = Math.round(latestSemLon*100)/100;   // behåll ören – 20 dagar × 0,47 kr blir annars ~10 kr fel
    if (latestSemAvdrag && !lonCfg.semLonManual) lonCfg.semAvdragDag = Math.round(latestSemAvdrag*100)/100;
    // Semestersaldo: specens siffra vinner, annars behålls ett manuellt satt saldo
    if (latestSaldo) lonCfg.semSaldo = latestSaldo;
    else if (lonCfg.semSaldoManual && lonCfg.semSaldo) { /* behåll manuellt */ }
    else lonCfg.semSaldo = null;
    lonCfg.taxAnchors.sort((x,y)=>x[0]-y[0]);
}
function lonNum(id){ const el = document.getElementById(id); if(!el) return 0; const v = parseFloat(String(el.value).replace(/\s/g,'').replace(',','.')); return isNaN(v) ? 0 : v; }
function lonKr(n){ return Math.round(n).toLocaleString('sv-SE') + ' kr'; }

function lonTax(g){
    if (g <= 0) return 0;
    if (g > 80000) return g * 0.34;
    const a = [...lonCfg.taxAnchors].filter(p=>p && p.length===2).sort((x,y)=>x[0]-y[0]);
    if (a.length === 0) return 0;
    if (a.length === 1) return Math.max(0, a[0][1]);
    if (g <= a[0][0]){ const s=(a[1][1]-a[0][1])/(a[1][0]-a[0][0]); return Math.max(0, a[0][1]+(g-a[0][0])*s); }
    for (let i=0;i<a.length-1;i++){ if (g <= a[i+1][0]){ const s=(a[i+1][1]-a[i][1])/(a[i+1][0]-a[i][0]); return a[i][1]+(g-a[i][0])*s; } }
    const n=a.length, s=(a[n-1][1]-a[n-2][1])/(a[n-1][0]-a[n-2][0]); return Math.max(0, a[n-1][1]+(g-a[n-1][0])*s);
}
// Vilken trappa gäller för arbetsmånaden (nov/dec kan ha egna, annars default)
function lonTiersForMonth(mo, y){
    const custom = lonCfg.bonusTiersByMonth && lonCfg.bonusTiersByMonth[mo];
    const bas = (Array.isArray(custom) && custom.length) ? custom : lonCfg.bonusTiers;
    return y ? medEgenNiva(bas, y, mo) : bas;
}
// Egen bonusnivå som du och chefen kommit överens om för en viss månad,
// t.ex. "12 % redan vid 200 000" en månad med mycket VAB. Sparas i lönsinställningarna.
function lonEgenNiva(y, mo){
    const e = lonCfg && lonCfg.egenNiva && lonCfg.egenNiva[`${y}-${mo}`];
    return (e && +e.min > 0 && +e.pct > 0) ? { min: +e.min, pct: +e.pct } : null;
}
// Lägger in den egna nivån i trappan: ersätter steget med samma procent och
// tar bort steg som inte längre går ihop (lägre procent på högre belopp och tvärtom).
function medEgenNiva(tiers, y, mo){
    const e = lonEgenNiva(y, mo); if (!e) return tiers;
    const ut = tiers.filter(t => +t.pct !== e.pct && !(+t.pct < e.pct && +t.min >= e.min) && !(+t.pct > e.pct && +t.min <= e.min))
        .map(t => ({ ...t }));
    ut.push({ min: e.min, max: null, pct: e.pct, egen: true });
    ut.sort((a, b) => a.min - b.min);
    ut.forEach((t, i) => { if (+t.min > 0) t.max = ut[i + 1] ? ut[i + 1].min : null; });
    return ut;
}
window.lonEgenNiva = lonEgenNiva;
// Andel av månaden borta på semester eller föräldraledig (alla kalenderdagar, inte bara vardagar)
// – används för att lätta bonuströsklarna proportionerligt.
// Lättnad räknas: hela dagar (semester/föräldraledig) alltid automatiskt.
// Deldagar räknas ENDAST om du själv manuellt sagt att de ska räknas – sparas lokalt, separat från huvuddatan.
let reliefManualDays = {};
try { reliefManualDays = JSON.parse(localStorage.getItem('sf_relief_manual') || '{}'); } catch(e){ reliefManualDays = {}; }
function saveReliefManualDays(){ try { localStorage.setItem('sf_relief_manual', JSON.stringify(reliefManualDays)); } catch(e){} }

// Lättnad ges bara för SAMMANHÄNGANDE ledighet: heldagar med semester eller
// föräldraledighet, minst två kalenderdagar i följd (helger räknas, semester och
// FL får blandas – 1–9 aug semester + 10–12 aug FL är EN period på 12 dagar,
// precis som arbetsgivaren räknade). En ensam strödag, som 7 okt 2026, ger
// ingen lättnad. Deldagar ger aldrig lättnad.
// Heldag eller deldag avgörs av appens gemensamma regel isWholeDayAbsence –
// Quinyx lägger ett flerdagsblocks timmar på första dagen (10 aug fick 36 tim).
const LATTNAD_MIN_DAGAR = 2;
function arLattnadsdag(dt){
    const k = `${dt.getFullYear()}-${dt.getMonth()+1}-${dt.getDate()}`;
    const o = db.d[k];
    if (!o || !o.abs) return false;
    if (!(o.abs.includes('Semester') || o.abs.includes('Föräldraledig'))) return false;
    return isWholeDayAbsence(k);
}
// Hur lång är perioden dagen ingår i? Går över månadsskiftet: 26 okt–1 nov är
// sju dagar i följd, så 1 nov räknas i november fast den står ensam där.
function lattnadPeriod(dt){
    if (!arLattnadsdag(dt)) return 0;
    let n = 1;
    const d = new Date(dt); d.setDate(d.getDate()-1);
    while (arLattnadsdag(d) && n < 400) { n++; d.setDate(d.getDate()-1); }
    const e = new Date(dt); e.setDate(e.getDate()+1);
    while (arLattnadsdag(e) && n < 400) { n++; e.setDate(e.getDate()+1); }
    return n;
}
// Lättnaden kan räknas på två sätt (Inställningar → Bonus för månaden):
//  'vecka' – 25 % per hel veckas ledighet. En sammanhängande ledighet avrundas till hela
//            veckor: 26–31 okt (6 dagar) = 1 vecka = 25 %. Standard tills vidare.
//  'dag'   – andel av månadens dagar (6 av 31 = 19 %), som appen räknade förut.
const LATTNAD_PER_VECKA = 0.25;
function lattnadRegel(){ return (lonCfg && lonCfg.lattnadRegel === 'dag') ? 'dag' : 'vecka'; }
function bonusLattnad(y, m){
    const dim = new Date(y, m, 0).getDate();
    let dagar = 0, veckor = 0, lopp = 0;
    for (let d=1; d<=dim+1; d++){
        const med = d <= dim && lattnadPeriod(new Date(y, m-1, d)) >= LATTNAD_MIN_DAGAR;
        if (med) { dagar += 1; lopp += 1; }
        else if (lopp) { veckor += Math.round(lopp / 7); lopp = 0; }
    }
    const regel = lattnadRegel();
    const auto = regel === 'vecka' ? Math.min(1, veckor * LATTNAD_PER_VECKA) : (dim > 0 ? dagar / dim : 0);
    const egen = lonCfg && lonCfg.lattnadPct ? lonCfg.lattnadPct[`${y}-${m}`] : undefined;
    if (typeof egen === 'number' && egen >= 0) return { dagar, dim, veckor, regel, ratio: Math.min(0.9, egen / 100), manuell: true, autoRatio: auto };
    return { dagar, dim, veckor, regel, ratio: auto, manuell: false, autoRatio: auto };
}

function getMonthlyBonusReliefRatio(y, m){ return bonusLattnad(y, m).ratio; }
// Sätt/ta bort manuell inkludering av en deldag i lättnaden
function setDayReliefManual(k, include){
    if (include) reliefManualDays[k] = true; else delete reliefManualDays[k];
    saveReliefManualDays(); updateDash();
    if (typeof renderAbsence === 'function') renderAbsence();
}
window.setDayReliefManual = setDayReliefManual;
// Trösklar justerade för hur många dagar man varit borta (semester+föräldraledig) den månaden
function lonAdjustedTiers(y, mo){
    const base = lonTiersForMonth(mo);
    const { dagar, dim, ratio, veckor, regel, manuell } = bonusLattnad(y, mo);
    if (ratio <= 0) return { tiers: medEgenNiva(base, y, mo), ratio: 0, dagar, dim, veckor, regel, manuell };
    const adj = base.map(t => ({ min: Math.round(t.min * (1-ratio)), max: (t.max==null ? null : Math.round(t.max * (1-ratio))), pct: t.pct }));
    return { tiers: medEgenNiva(adj, y, mo), ratio, dagar, dim, veckor, regel, manuell };
}
// ============================================================
//  BONUSKORRIGERING — när ARBETSGIVAREN betalat fel
//  Appens uträkning kan vara rätt och lönespecen fel. Då ska appen inte dra
//  slutsatsen att den själv räknar fel: beloppet registreras som en skuld,
//  appens siffra står kvar som den riktiga, och ingenting av detta får gå in
//  i inlärningen.
// ============================================================
function bonusKorr(key){
    const m = lonMonthly[key || lonKey()] || {};
    const b = m.bonusKorr;
    if (!b || !(+b.brutto)) return null;
    return { brutto: +b.brutto, netto: +b.netto || 0, note: b.note || '', reglerad: !!b.reglerad };
}
function setBonusKorr(brutto, netto, note){
    const k = lonKey(); const m = lonMonthly[k] || {};
    const b = Math.round(parseNum(brutto) || 0);
    if (!b) delete m.bonusKorr;
    else m.bonusKorr = { brutto: b, netto: Math.round(parseNum(netto) || 0), note: note || '', reglerad: false,
                         skapad: new Date().toISOString().slice(0,10) };
    lonMonthly[k] = m; lonSaveMonthly(); lonFillFields(); lonRecalc();
}
function setBonusKorrReglerad(pa){
    const k = lonKey(); const m = lonMonthly[k] || {};
    if (m.bonusKorr){ m.bonusKorr.reglerad = !!pa; lonMonthly[k] = m; lonSaveMonthly(); lonRecalc(); }
}
// ============================================================
//  AUTOMATISK BONUSSKULD
//  När en lönespec finns jämförs månadens utbetalda bonus med appens egen
//  uträkning. Saknas mer än 300 kr blir skillnaden en skuld som läggs på
//  nästa lön som ännu inte har någon spec. En senare spec som betalar mer
//  bonus än sin egen månad (bonus − bonus_manad) prickar av skulden.
//  bonusKorr på en månad (sätts vid granskning av underlag) går före
//  uträkningen: { brutto } ger exakt belopp, { reglerad:true } stänger den.
//  Gäller från oktober 2026: äldre månader räknades med andra regler.
// ============================================================
const BONUSSKULD_FRAN = 2026 * 12 + 10;
const lonYm = k => { const [y, m] = String(k).split('-').map(Number); return y * 12 + m; };
const lonYmKey = n => `${Math.floor((n - 1) / 12)}-${((n - 1) % 12) + 1}`;
function lonAppBonus(y, mo){
    const sales = getMonthlySales(y, mo) || 0;
    let pct = 0; lonAdjustedTiers(y, mo).tiers.forEach(t => { if (+t.min > 0 && sales >= +t.min) pct = +t.pct || 0; });
    return Math.round(sales * pct / 100 * (1 - (+((lonMonthly[`${y}-${mo}`] || {}).avdrag) || 0) / 100));
}
function lonSpecBonus(k){
    const s = (lonMonthly[k] || {}).cal_lonespec; if (!s) return null;
    const egen = s.bonus_manad != null ? +s.bonus_manad : (s.bonus != null ? +s.bonus : null);
    const extra = (s.bonus != null && s.bonus_manad != null) ? Math.max(0, Math.round(+s.bonus - +s.bonus_manad)) : 0;
    return (egen != null && isFinite(egen)) ? { egen: Math.round(egen), extra } : null;
}
function bonusSkulder(){
    const keys = Object.keys(lonMonthly || {}).filter(k => /^\d{4}-\d{1,2}$/.test(k)).sort((a, b) => lonYm(a) - lonYm(b));
    const extra = {}; keys.forEach(k => { const sb = lonSpecBonus(k); if (sb && sb.extra > 0) extra[k] = sb.extra; });
    const ut = [];
    keys.forEach(k => {
        if (lonYm(k) < BONUSSKULD_FRAN) return;
        const m = lonMonthly[k] || {}, man = m.bonusKorr || null, sb = lonSpecBonus(k);
        if (man && man.reglerad) return;
        const [y, mo] = k.split('-').map(Number);
        const app = sb ? lonAppBonus(y, mo) : 0;
        const belopp = man && +man.brutto ? Math.round(+man.brutto) : (sb ? app - sb.egen : 0);
        if (!(belopp >= 300)) return;
        // återbetalt i senare specar?
        let kvar = belopp;
        keys.forEach(j => { if (lonYm(j) > lonYm(k) && extra[j] > 0 && kvar > 0) { const t = Math.min(kvar, extra[j]); kvar -= t; extra[j] -= t; } });
        if (kvar <= belopp * 0.2) return;
        // betalas med första månaden efter som saknar spec
        let n = lonYm(k) + 1; while ((lonMonthly[lonYmKey(n)] || {}).cal_lonespec) n++;
        ut.push({ k, belopp: kvar, app, utbetalt: sb ? sb.egen : null, manuell: !!(man && +man.brutto), betalasI: lonYmKey(n) });
    });
    return ut;
}
function bonusKorrTotal(){
    const rader = bonusSkulder();
    return { brutto: rader.reduce((a, r) => a + r.belopp, 0), netto: 0, rader };
}
window.setBonusKorr = setBonusKorr; window.setBonusKorrReglerad = setBonusKorrReglerad;
window.bonusKorrTotal = bonusKorrTotal;

function lonBonusAuto(sales){
    const y = lonViewDate.getFullYear(), mo = lonViewDate.getMonth()+1;
    const { tiers } = lonAdjustedTiers(y, mo);
    for (const t of tiers){ const max=(t.max==null?Infinity:t.max); if (sales>=t.min && sales<max) return sales*((t.pct||0)/100); }
    return 0;
}

// Finns en uppladdad lönespec för den visade månaden? (då gäller specens siffror och inte uppskattningen)
function lonKrEgenSpec(){ const sp = (lonMonthly[lonKey()] || {}).cal_lonespec; return !!(sp && (sp.brutto != null || sp.netto != null)); }
function lonGetOB(){
    const m = lonMonthly[lonKey()] || {};
    const est = lonEstimateOB(lonViewDate.getFullYear(), lonViewDate.getMonth()+1);
    if (m.actualOb50!=null || m.actualOb100!=null){
        return { ob50: (m.actualOb50!=null? m.actualOb50: est.ob50), ob100: (m.actualOb100!=null? m.actualOb100: est.ob100), src:'facit' };
    }
    const p = m.prog_tidrapport;
    if (p && (p.ob50!=null || p.ob100!=null)){
        return { ob50: (p.ob50!=null? p.ob50: est.ob50), ob100: (p.ob100!=null? p.ob100: est.ob100), src:'prognos' };
    }
    return { ...est, src:'auto' };
}
// Visar exakt vilka dagar frånvaroavdraget bygger på – samma rader som i Frånvaro-vyn
function lonFranvDetalj(){
    if (!lonViewDate) return;
    const y = lonViewDate.getFullYear(), mo = lonViewDate.getMonth()+1;
    const brk = getMonthAbsenceBreakdown(y, mo);
    const räknas = brk.items.filter(it => !it.helg && it.reason !== 'Åtgärd krävs' && !it.reason.includes('Semester') && !(it.whole && it.reason.includes('Sjuk')));
    if (!räknas.length){ showToast('event_busy', 'Ingen frånvaro som ger löneavdrag denna månad'); return; }
    const txt = räknas.map(it => `${it.d}: ${it.whole ? 'heldag' : it.hours.toFixed(2).replace('.00','')+' tim'}`).join(' · ');
    showToast('fact_check', `${brk.wholeDays} heldagar + ${brk.hours} tim → ${txt}`, 7000);
}
// Delar upp månadens semesterdagar i betalda/obetalda utifrån saldot "Betald semester".
// Saldot gäller vid SLUTET av månaden lonCfg.semSaldo.key och räknas ner för varje semesterdag
// som tagits ut i månaderna däremellan. Utan saldo antas alla dagar betalda (som förut).
function lonSemDagarSplit(y, m, semDays){
    const s = lonCfg && lonCfg.semSaldo;
    if (!s || typeof s.days !== 'number' || !s.key) return { paid: semDays, unpaid: 0, known: false };
    const p = String(s.key).split('-'); const sy = +p[0], sm = +p[1];
    const vIdx = y*12 + m, sIdx = sy*12 + sm;
    if (vIdx <= sIdx) return { paid: semDays, unpaid: 0, known: false };  // historisk månad – specen är facit ändå
    let used = 0;
    for (let ix = sIdx+1; ix < vIdx; ix++){
        const yy = Math.floor((ix-1)/12), mm = ((ix-1)%12)+1;
        used += getMonthlySemesterDays(yy, mm);
    }
    const avail = Math.max(0, s.days - used);
    const paid = Math.min(semDays, avail);
    return { paid, unpaid: semDays - paid, known: true };
}
function lonRecalc(){
    sparaRaOB();   // frys underlaget medan schemat fortfarande täcker månaden
    if (!lonViewDate) return;
    const H = lonTimpris();
    const tpEl = document.getElementById('lon-cfg-timpris'); if (tpEl) tpEl.value = H;
    const manadslon = lonNum('lon-cfg-manadslon') || (lonCfg && lonCfg.manadslon) || LON_CFG_DEF.manadslon;
    const tillagg = lonNum('lon-cfg-tillagg') || (lonCfg && lonCfg.tillagg) || 0;
    const sales = lonNum('lon-sales');
    const OB = lonGetOB();
    const ob50 = OB.ob50 * H * 0.5;
    const ob100 = OB.ob100 * H;
    const franvTim = lonNum('lon-franv');
    // Heldagsfrånvaro (FL/VAB/Tjänstledig): dagssats = månadslön × 4,68 % (verifierat mot lönespecar 2025 & 2026)
    const franvHelDagar = getMonthlyFranvaroWholeDays(lonViewDate.getFullYear(), lonViewDate.getMonth()+1);
    // Dagssatsen är identisk för frånvaro och semesteravdrag (bekräftat: båda 1383,17 på julispecen).
    // Har vi läst in den från en spec används den exakta siffran, annars 4,68 % av månadslönen.
    // Skyddsspärr: avvikelser >10 % mot schablonen ignoreras (t.ex. gammal sats efter lönehöjning).
    // Förut vann senaste specens semesteravdrag/dag om den låg inom 10 % – då slog
    // augustis udda 1 307,35 igenom på alla månader. Satsen är nu verifierad mot två specar.
    const franvDagSats = Math.round(lonDagsats(manadslon) * 100) / 100;
    const franvHelDagarKr = franvHelDagar * franvDagSats;
    const franvKr = ((franvTim * H) + franvHelDagarKr) * (lonCfg.franvCorr || 1);
    const extraAdd = lonNum('lon-extra-add');
    const extraDed = lonNum('lon-extra-ded');

    const obEl=document.getElementById('lon-ob50'); if(obEl) obEl.value=OB.ob50; const ob1El=document.getElementById('lon-ob100'); if(ob1El) ob1El.value=OB.ob100;

    // BONUS: auto ur försäljning × tier, minus procentavdrag (10/20/30)
    const pct = lonBonusPct(sales);
    const bonusBrutto = lonBonusAuto(sales);
    const bonus = bonusBrutto * (1 - (lonAvdrag||0)/100);

    const obTot = ob50 + ob100;
    const senEst = lonKrEgenSpec() ? 0 : (lonCfg.senKr || 0);   // bara uppskattning: månadens spec ersätter den
    const franvTot = franvKr + extraDed + senEst;
    // Semestertillägg: betalda semesterdagar × sats × månadslön (Handels standard ~0,8%/dag). Månadslönen ligger kvar under semester.
    // Semestereffekt: månadslönen ligger kvar; för varje semesterdag byts ordinarie daglön (avdrag) mot semesterlön/dag.
    // Netto per dag = semesterlön/dag − semesteravdrag/dag. Semesterlön/dag lärs in från specar (Semesterlön Månlön/heltid).
    // Semesteravdrag/dag härleds från samma dagssats som frånvaroavdraget (bekräftat identiskt i lönespec 0706-0731).
    const semInfo = getMonthlySemesterInfo(lonViewDate.getFullYear(), lonViewDate.getMonth()+1);
    const semDays = semInfo.days;
    const semLonDag = lonCfg.semLonDag || 2844;
    // Semesteravdrag: SAMMA dagssats som frånvaro-heldagsavdraget (bekräftat mot lönespec 0706-0731 –
    // Elgiganten kör en enda heldagssats för allt: frånvaro, semester, tjänstledighet, 4,68%).
    // Härleds inte längre separat via semAvdragRate, som drev iväg mot fel värde.
    const semAvdragDag = franvDagSats;
    // Bara BETALDA dagar ger semesterlön. Obetald semesterdag = enbart avdrag.
    // Saldot ("Betald semester") kommer från senaste lönespec och räknas ner för varje uttagen dag efter den.
    const semSplit = lonSemDagarSplit(lonViewDate.getFullYear(), lonViewDate.getMonth()+1, semDays);
    // Finns lönespec för månaden är dess antal dagar facit – schemat för gamla månader finns
    // sällan kvar i db.q, så uppskattningen skulle annars visa fel antal schemalagda dagar.
    const specM = (lonMonthly[lonKey()] || {}).cal_lonespec || {};
    const semFacit = (specM.sem_lon_dagar!=null && +specM.sem_lon_dagar>0);
    const semManual = (lonMonthly[lonKey()] || {}).semSchedManual;
    const semPaidD = semFacit ? +specM.sem_lon_dagar : semSplit.paid;
    const semSchedD = semFacit ? (specM.sem_avdrag_dagar!=null ? +specM.sem_avdrag_dagar : +specM.sem_lon_dagar)
                     : (typeof semManual === 'number' ? semManual : semInfo.sched);
    // Lön på uttagna (betalda) dagar, avdrag bara på schemalagda dagar.
    const semTillagg = Math.round(semPaidD * semLonDag - semSchedD * semAvdragDag);
    // Mertid: extrapass betalas som grundlön per timme (181,14 kr) utan OB. Decemberspecen: sön 29 nov, pass 5,33 tim →
    // 4,83 tim betalda ("Grundlön vid Mertid"), alltså en halvtimmes rast bort. Uppskattning tills specen finns.
    const mertidKr = (() => { const y3 = lonViewDate.getFullYear(), m3 = lonViewDate.getMonth()+1; let tim = 0;
        Object.keys((lonCfg && lonCfg.extraPass) || {}).forEach(k => { const p = k.split('-'); if (+p[0] !== y3 || +p[1] !== m3) return; const q = db.q[k]; if (q && q.work_h > 0) tim += Math.max(0, q.work_h - (q.work_h > 4 ? 0.5 : 0)); });
        return Math.round(tim * H); })();
    const skuldIn = bonusSkulder().filter(r => r.betalasI === lonKey());
    const efterbet = skuldIn.reduce((a, r) => a + r.belopp, 0);
    // Låsansvaret (515 kr/mån) upphörde i december 2026. Dagssatsen för frånvaro räknas fortfarande med tillägget (spec nov: 1383,17).
    const tillaggSlut = lonCfg && lonCfg.tillaggTill ? lonYm(lonCfg.tillaggTill) : 0;
    const tillaggBrutto = (tillaggSlut && lonYm(lonKey()) >= tillaggSlut) ? 0 : tillagg;
    let brutto = manadslon + tillaggBrutto + obTot + mertidKr + bonus + efterbet + extraAdd + semTillagg - franvTot;
    let skatt = lonTax(brutto);
    let netto = brutto - skatt;
    let obOut = obTot, franvOut = franvTot, bonusOut = bonus, semOut = semTillagg, fromFacit = false;

    // FACIT: om månaden har en uppladdad lönespec → visa specens faktiska siffror rakt av (ingen härledning, ingen kompoundering)
    // Rimligt = ett månadsbelopp. Årets totaler (t.ex. "Bruttolön total/år") är mångdubbelt
    // större och har tidigare lästs in som brutto – då kastades hela specen. Nu används
    // de fält som är rimliga, och resten räknas fram ur dem.
    const facit = lonRensaOB((lonMonthly[lonKey()] || {}).cal_lonespec);
    const tak = Math.max(manadslon, 20000) * 4, rimlig = v => v != null && isFinite(+v) && Math.abs(+v) > 0 && Math.abs(+v) < tak;
    let appBonus = bonus;
    if (facit && (rimlig(facit.brutto) || rimlig(facit.netto))) {
        const Hf = lonTimlon((facit.manadslon && +facit.manadslon > 10000 && +facit.manadslon < 60000) ? +facit.manadslon : manadslon);
        const fs = rimlig(facit.skatt) ? Math.round(Math.abs(+facit.skatt)) : null;
        if (rimlig(facit.brutto)) brutto = Math.round(+facit.brutto);
        else if (rimlig(facit.netto) && fs != null) brutto = Math.round(+facit.netto) + fs;
        skatt = fs != null ? fs : lonTax(brutto);
        netto = rimlig(facit.netto) ? Math.round(+facit.netto) : (brutto - skatt);
        // OB: "1 och 1" är multiplikatorn på OB-raden, aldrig timmar – lästes fel förut
        const obFel = +facit.ob50 === 1 && +facit.ob100 === 1;
        if (!obFel && (facit.ob50 != null || facit.ob100 != null)) obOut = Math.round((+(facit.ob50 || 0)) * Hf * 0.5 + (+(facit.ob100 || 0)) * Hf);
        if (rimlig(facit.franvaro_avdrag_kr)) franvOut = Math.round(Math.abs(+facit.franvaro_avdrag_kr));
        // Bonusen som faktiskt betalades ut. Appens egen uträkning visas bredvid om den skiljer.
        if (rimlig(facit.bonus)) bonusOut = Math.round(+facit.bonus);
        fromFacit = true;
    }

    document.getElementById('lon-net').innerText = lonKr(netto);
    try { window.fkUtbRita && fkUtbRita(netto); } catch(e){}
    document.getElementById('lon-tax').innerText = '−' + lonKr(skatt);
    document.getElementById('lon-gross').innerText = lonKr(brutto);
    document.getElementById('lon-bonus-out').innerText = lonKr(bonusOut);
    document.getElementById('lon-ob-out').innerText = lonKr(obOut);
    const semRow = document.getElementById('lon-sem-row'), semOutEl = document.getElementById('lon-sem-out');
    if (semRow && semOutEl){ if (semDays > 0 || semFacit){ semRow.classList.remove('hidden'); semOutEl.innerText = lonKr(semOut); } else { semRow.classList.add('hidden'); } }
    const semSubEl = document.getElementById('lon-sem-sub');
    if (semSubEl){
        if (semFacit) semSubEl.innerText = ` ${semPaidD} dagar · avdrag ${semSchedD} enligt lönespec`;
        else if (typeof semManual === 'number') semSubEl.innerText = ` ${semSplit.paid} betalda · avdrag ${semSchedD} (manuellt)`;
        else if (semDays > 0){
            let p = [`${semSplit.paid} betalda`];
            if (semSplit.unpaid > 0) p.push(`${semSplit.unpaid} obetalda`);
            if (semInfo.sched !== semDays) p.push(`avdrag ${semInfo.sched} schemalagda`);
            semSubEl.innerText = ' ' + p.join(' · ');
        } else semSubEl.innerText = '';
    }
    document.getElementById('lon-franvaro-out').innerText = '−' + lonKr(franvOut);
    const fsEl = document.getElementById('lon-franv-sub');
    if (fsEl){
        if (fromFacit && facit && facit.franvaro_avdrag_kr != null) { fsEl.innerText = ' enligt lönespecen'; }
        else { let parts=[]; if(franvHelDagar>0) parts.push(`${franvHelDagar} heldag${franvHelDagar===1?'':'ar'}`); if(franvTim>0) parts.push(`${franvTim} tim`); fsEl.innerText = parts.length ? ' ' + parts.join(' + ') : ''; }
    }
    // EN enda tilldelning. Tidigare sattes raden på två ställen i samma funktion
    // och den senare vann, så den första var död kod. Säger nu VAR siffran kommer
    // ifrån – och varnar när den bygger på ett schema som inte täcker månaden.
    const obHintEl = document.getElementById('lon-ob-hint');
    if (obHintEl){
        const y2 = lonViewDate.getFullYear(), m2 = lonViewDate.getMonth()+1;
        const heltSchema = schemaTackerManad(y2, m2) || (lonMonthly[lonKey()] || {}).rawOb100 != null;
        const auto = !fromFacit && OB.src === 'auto';
        obHintEl.innerText = (fromFacit || OB.src === 'facit') ? 'enligt lönespecen'
                           : OB.src === 'prognos'              ? 'Från tidrapport'
                           : heltSchema                        ? 'Auto från dina pass'
                           : '⚠️ Auto – schemat täcker bara en del av månaden';
        const ex = extraPassIManad(y2, m2);
        if (ex.dagar) obHintEl.innerText += ` · ${ex.dagar} extrapass (mertid${mertidKr ? ' +' + lonKr(mertidKr) : ''})`;
        obHintEl.classList.toggle('lon-hint-varning', auto && !heltSchema);
    }
    const avEl = document.getElementById('lon-bonus-sub');
    const reliefInfo = lonAdjustedTiers(lonViewDate.getFullYear(), lonViewDate.getMonth()+1);
    if (avEl){
        let t = sales>0 ? ` ${pct}% av ${lonKr(sales)}` : ''; if((lonAvdrag||0)>0) t += ` − ${lonAvdrag}%`; if (reliefInfo.ratio>0) t += ` · trösklar lättade ${Math.round(reliefInfo.ratio*100)}% · ` + (reliefInfo.manuell ? 'eget val' : reliefInfo.regel === 'vecka' ? `${reliefInfo.veckor} ${reliefInfo.veckor === 1 ? 'vecka' : 'veckor'} ledig` : `${reliefInfo.dagar} av ${reliefInfo.dim} dagar`);
        if (fromFacit) {
            // Specen kan betala ut bonus från månaden före. Jämför månadens egen del med appen.
            const egen = facit && facit.bonus_manad != null ? Math.round(+facit.bonus_manad) : bonusOut;
            const tidigare = facit && facit.bonus_manad != null ? Math.round(+facit.bonus - +facit.bonus_manad) : 0;
            if (appBonus > 0 && Math.abs(egen - Math.round(appBonus)) > 100) t = ` utbetalt · rätt enligt appen ${lonKr(Math.round(appBonus))}`;
            else t = ' enligt lönespecen';
            if (tidigare > 50) t += ` · varav ${lonKr(tidigare)} för månaden före`;
        }
        avEl.innerText = t;
    }
    // nästa nivå är bara intressant medan månaden pågår
    if (fromFacit) { const tg = document.getElementById('lon-tier-goal'); if (tg) tg.classList.add('hidden'); }
    else lonRenderTierGoal(sales, reliefInfo);

    const us = document.getElementById('lon-under-sub');
    if (us) { const k0 = lonKey(), m0 = x => lonHasFacit(k0, x) ? '✓' : '–'; us.innerText = `tidrapport ${m0('tidrapport')} · lönespec ${m0('lonespec')}`; }
    // Bonusskuld: på månaden den uppstod ("saknas") och på lönen den betalas med ("efterbetalning")
    const MANK = ['jan','feb','mars','april','maj','juni','juli','aug','sep','okt','nov','dec'];
    const kRow = document.getElementById('lon-korr-row');
    if (kRow){
        const egen = bonusSkulder().find(r => r.k === lonKey());
        const lbl = document.getElementById('lon-korr-lbl'), ut = document.getElementById('lon-korr-ut'), sub = document.getElementById('lon-korr-sub');
        const utbM = k => { const n = lonYm(k) + 1; return MANK[(n - 1) % 12]; };
        if (efterbet > 0 && !fromFacit){
            kRow.classList.remove('hidden'); kRow.classList.remove('saknas');
            if (lbl) lbl.firstChild.nodeValue = 'Efterbetald bonus';
            if (ut) ut.innerText = '+' + lonKr(efterbet);
            if (sub) sub.innerText = ' ' + skuldIn.map(r => `för ${MANK[+r.k.split('-')[1] - 1]}`).join(', ');
        } else if (egen){
            kRow.classList.remove('hidden'); kRow.classList.add('saknas');
            if (lbl) lbl.firstChild.nodeValue = 'Bonus som saknas';
            if (ut) ut.innerText = lonKr(egen.belopp);
            if (sub) sub.innerText = ` läggs på ${utbM(egen.betalasI)}-lönen`;
        } else kRow.classList.add('hidden');
    }

    lonCfg.manadslon = manadslon || lonCfg.manadslon;
    lonCfg.tillagg = tillagg || lonCfg.tillagg;
    lonCfg.timpris = H;
    lonSaveCfg();
    const k = lonKey(); const prev = lonMonthly[k] || {};
    lonMonthly[k] = { ...prev, avdrag: lonAvdrag||0 };
    lonSaveMonthly();
    try { ritaLonStapel(); } catch(e){}
}
// Cockpit: lönen som en stapel – allt som kommer in och dras av, i proportion.
function ritaLonStapel(){
    const el = document.getElementById('lon-stack'); if (!el) return;
    const tal = id => { const t = (document.getElementById(id) || {}).innerText || ''; const v = parseFloat(t.replace(/[^\d,-]/g,'').replace('−','-').replace(',','.')); return isFinite(v) ? Math.abs(v) : 0; };
    const brutto = tal('lon-gross'), bonus = tal('lon-bonus-out'), ob = tal('lon-ob-out'), franv = tal('lon-franvaro-out'), skatt = tal('lon-tax');
    const lon = Math.max(0, brutto - bonus - ob + franv);
    const delar = [['lon', lon], ['bonus', bonus], ['ob', ob], ['franv', franv], ['skatt', skatt]].filter(d => d[1] > 0);
    el.innerHTML = delar.map(d => `<i class="s-${d[0]}" style="flex:${Math.round(d[1])}"></i>`).join('');
}
window.ritaLonStapel = ritaLonStapel;
function lonBonusPct(sales){
    const y = lonViewDate.getFullYear(), mo = lonViewDate.getMonth()+1;
    const { tiers } = lonAdjustedTiers(y, mo);
    for (const t of tiers){ const max=(t.max==null?Infinity:t.max); if (sales>=t.min && sales<max) return t.pct||0; }
    return 0;
}

// Visar nästa bonustrappa och vad som krävs per kvarvarande pass – både ordinarie och lättat
function lonRenderTierGoal(sales, reliefInfo){
    const el = document.getElementById('lon-tier-goal'); if(!el) return;
    const y = lonViewDate.getFullYear(), mo = lonViewDate.getMonth()+1;
    const baseTiers = lonTiersForMonth(mo, y);
    const nextBase = baseTiers.find(t => sales < t.min);
    if (!nextBase){ el.classList.add('hidden'); return; }
    const ratio = reliefInfo ? reliefInfo.ratio : 0;
    const nextRelief = Math.round(nextBase.min * (1-ratio));
    const dim = new Date(y, mo, 0).getDate(); let left = 0;
    for (let d=1; d<=dim; d++){
        const k=`${y}-${mo}-${d}`; const o=db.d[k]||{}; const q=db.q[k]||{};
        const dObj=new Date(y,mo-1,d);
        if (dObj >= realToday && (q.start || o.s>0) && !(o.abs && o.abs!=='Åtgärd krävs')) left++;
    }
    const needOrd = Math.max(0, nextBase.min - sales);
    const needRel = Math.max(0, nextRelief - sales);
    const perOrd = left>0 ? Math.round(needOrd/left) : needOrd;
    const perRel = left>0 ? Math.round(needRel/left) : needRel;
    let html = `<div class="ltg-head">Nästa nivå ${nextBase.pct}%</div>`;
    html += `<div class="ltg-row"><span>Ordinarie ${lonKr(nextBase.min)}</span><span>${left>0?lonKr(perOrd)+' /pass':lonKr(needOrd)+' kvar'}</span></div>`;
    if (ratio > 0) html += `<div class="ltg-row ltg-relief"><span>Lättat −${Math.round(ratio*100)}% → ${lonKr(nextRelief)}</span><span>${left>0?lonKr(perRel)+' /pass':lonKr(needRel)+' kvar'}</span></div>`;
    if (left>0) html += `<div class="ltg-foot">${left} pass kvar denna månad</div>`;
    el.innerHTML = html; el.classList.remove('hidden');
}

function lonRenderTiers(){
    lonRenderTierList('lon-bonus-tiers', lonCfg.bonusTiers, null);
    lonRenderMonthTiers();
}
function lonRenderTierList(containerId, tiers, month){
    const c = document.getElementById(containerId); if(!c) return; c.innerHTML='';
    if (tiers.length) { const h = document.createElement('div'); h.className = 'lon-tier-row lon-tier-hd'; h.innerHTML = '<span>Från kr</span><span>Till kr</span><span>%</span><span></span>'; c.appendChild(h); }
    tiers.forEach((t,i)=>{
        const row = document.createElement('div'); row.className='lon-tier-row';
        const editFn = month==null ? `lonTierEdit(${i},'%F%',this.value)` : `lonMonthTierEdit(${month},${i},'%F%',this.value)`;
        row.innerHTML = `<input type="tel" inputmode="numeric" class="md-input" value="${t.min}" placeholder="från" onchange="${editFn.replace('%F%','min')}">
            <input type="tel" inputmode="numeric" class="md-input" value="${t.max==null?'':t.max}" placeholder="∞" onchange="${editFn.replace('%F%','max')}">
            <input type="tel" inputmode="decimal" class="md-input" value="${t.pct}" placeholder="%" onchange="${editFn.replace('%F%','pct')}">
            <button class="lon-del-btn" aria-label="Ta bort spannet" onclick="${month==null ? `lonTierDel(${i})` : `lonMonthTierDel(${month},${i})`}">✕</button>`;
        c.appendChild(row);
    });
}
function lonRenderMonthTiers(){
    lonRenderTierList('lon-bonus-tiers-nov', lonCfg.bonusTiersByMonth[11] || [], 11);
    lonRenderTierList('lon-bonus-tiers-dec', lonCfg.bonusTiersByMonth[12] || [], 12);
}
function lonMonthTierEdit(mo,i,f,v){
    const n=parseFloat(String(v).replace(',','.'));
    if(!lonCfg.bonusTiersByMonth[mo]) lonCfg.bonusTiersByMonth[mo]=[];
    if(f==='max'){ lonCfg.bonusTiersByMonth[mo][i].max = (String(v).trim()===''?null:(isNaN(n)?null:n)); }
    else { lonCfg.bonusTiersByMonth[mo][i][f] = isNaN(n)?0:n; }
    lonSaveCfg(); lonRecalc();
}
function lonMonthTierDel(mo,i){ lonCfg.bonusTiersByMonth[mo].splice(i,1); lonSaveCfg(); lonRenderMonthTiers(); lonRecalc(); }
function lonMonthTierAdd(mo){ if(!lonCfg.bonusTiersByMonth[mo]) lonCfg.bonusTiersByMonth[mo]=[]; lonCfg.bonusTiersByMonth[mo].push({min:0,max:null,pct:0}); lonSaveCfg(); lonRenderMonthTiers(); }
window.lonMonthTierEdit = lonMonthTierEdit; window.lonMonthTierDel = lonMonthTierDel; window.lonMonthTierAdd = lonMonthTierAdd;
function lonTierEdit(i,f,v){ const n=parseFloat(String(v).replace(',','.')); if(f==='max'){ lonCfg.bonusTiers[i].max = (String(v).trim()===''?null:(isNaN(n)?null:n)); } else { lonCfg.bonusTiers[i][f] = isNaN(n)?0:n; } lonSaveCfg(); lonRecalc(); }
function lonTierDel(i){ lonCfg.bonusTiers.splice(i,1); lonSaveCfg(); lonRenderTiers(); lonRecalc(); }
function lonAddTier(){ lonCfg.bonusTiers.push({min:0,max:null,pct:0}); lonSaveCfg(); lonRenderTiers(); }

function lonRenderAnchors(){
    const c = document.getElementById('lon-tax-anchors'); if(!c) return; c.innerHTML='';
    lonCfg.taxAnchors.sort((a,b)=>a[0]-b[0]).forEach((p,i)=>{
        const row = document.createElement('div'); row.className='lon-tier-row';
        row.innerHTML = `<input type="tel" inputmode="numeric" class="md-input" value="${p[0]}" placeholder="brutto" onchange="lonAnchorEdit(${i},0,this.value)">
            <input type="tel" inputmode="numeric" class="md-input" value="${p[1]}" placeholder="skatt" onchange="lonAnchorEdit(${i},1,this.value)">
            <button class="lon-del-btn" onclick="lonAnchorDel(${i})">✕</button>`;
        c.appendChild(row);
    });
}
function lonAnchorEdit(i,j,v){ const n=parseFloat(String(v).replace(/\s/g,'').replace(',','.')); lonCfg.taxAnchors[i][j]=isNaN(n)?0:n; lonSaveCfg(); lonRecalc(); }
function lonAnchorDel(i){ lonCfg.taxAnchors.splice(i,1); lonSaveCfg(); lonRenderAnchors(); lonRecalc(); }


function lonFillFields(){
    const k = lonKey(); const m = lonMonthly[k] || {};
    const y = lonViewDate.getFullYear(), mo = lonViewDate.getMonth()+1;
    const setV=(id,v)=>{ const el=document.getElementById(id); if(el) el.value=(v===undefined||v===null||v==='')?'':v; };
    setV('lon-sales', getMonthlySales(y, mo) || '');
    const OB = lonGetOB(); setV('lon-ob50', OB.ob50); setV('lon-ob100', OB.ob100);
    const appFranv = getMonthlyFranvaroHours(y, mo);
    // Kalendern är sanningen: deltimmar räknas här, hela dagar räknas separat som heldagar.
    // (Gamla sparade totalvärden innehöll BÅDE och gav dubbelräkning – därför används de inte längre
    //  om du inte själv skrivit in ett värde manuellt.)
    // Alltid kalendern. Gamla sparade värden (m.franv/franvManual) och tidrapportens totalsumma
    // innehöll BÅDE heldagar och deltimmar → dubbelräkning. De används inte längre.
    setV('lon-franv', appFranv || '');
    setV('lon-extra-add', m.extraAdd); setV('lon-extra-ded', m.extraDed);
    lonAvdrag = m.avdrag || 0;
    const seg=document.getElementById('lon-avdrag-seg'); if(seg) seg.querySelectorAll('button').forEach(b=>b.classList.toggle('active', parseInt(b.dataset.av)===lonAvdrag));
    setV('lon-cfg-manadslon', lonCfg.manadslon); setV('lon-cfg-tillagg', lonCfg.tillagg);
    setV('lon-cfg-timpris', lonTimpris());
    const months=['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'];
    const pm=lonPayoutDate();
    const now=realToday, payday=25;
    const paid = (pm.getFullYear() < now.getFullYear()) || (pm.getFullYear()===now.getFullYear() && (pm.getMonth() < now.getMonth() || (pm.getMonth()===now.getMonth() && now.getDate()>=payday)));
    const payLbl=document.getElementById('lon-payout-lbl'); if(payLbl) payLbl.innerText = `${paid?'UTBETALD':'UTBETALAS'} I ${months[pm.getMonth()].toUpperCase()} ${pm.getFullYear()}`;
    const titleEl=document.getElementById('lon-title'); if(titleEl) titleEl.innerText = paid ? 'Utbetald lön' : 'Kommande lön';
    const sub=document.getElementById('lon-period-sub'); if(sub) sub.innerText = `Avser arbete i ${months[lonViewDate.getMonth()]} ${y}`;
    // Inaktivera framåtpil vid innevarande månad (längsta prognos)
    const atMax = (lonViewDate.getFullYear()===now.getFullYear() && lonViewDate.getMonth()===now.getMonth());
    const nextBtn=document.getElementById('lon-nav-next'); if(nextBtn) nextBtn.classList.toggle('lon-nav-disabled', atMax);
    lonRenderUploads(); lonRenderReminder();
}

// Lön-sheet fylls (anropas av navigationscontrollern via openSheet('lon'))
function renderLonSheet(){
    if (!lonCfg) lonLoad();
    lonViewDate = lonDefaultWorkDate();
    // Räkna alltid om inlärningen från bilagorna vid öppning. Tidigare gjordes detta bara vid
    // uppladdning, så en gammal felaktig franvCorr/obCorr kunde ligga kvar för evigt.
    lonRecomputeLearning(); lonSaveCfg();
    lonFillFields(); lonRecalc();
    lonSyncRemote();
}
window.renderLonSheet = renderLonSheet;

function lonSettingsOpen(){ const m=document.getElementById('lon-settings-modal'); return m && !m.classList.contains('hidden'); }
// Versionen härleds ur appens egen <script src="script.js?v=NN"> så att den
// aldrig kan driva isär från cache-busterparametern i index.html.
const APP_VERSION = (function(){
    try {
        const s = document.currentScript || document.querySelector('script[src*="script.js?v="]');
        const m = s && /[?&]v=([\w.]+)/.exec(s.getAttribute('src') || '');
        if (m) return 'v' + m[1];
    } catch(e){}
    return 'v80';   // reserv om skriptet laddas utan ?v=
})();
function openLonSettings(){
    if (!lonCfg) lonLoad();
    lonRenderTiers(); lonRenderUploads(); lonFillSemField();
    try { const al = document.getElementById('lon-avdrag-lbl'); if (al && lonViewDate) al.innerText = 'Bonusavdrag · ' + lonMonthLabel(lonKey()); } catch(e){}
    const m=document.getElementById('lon-settings-modal');
    if(m){ m.classList.remove('hidden'); setTimeout(()=>m.classList.replace('opacity-0','opacity-100'),10); if(window.sfPushHist) window.sfPushHist(); }
}
// Manuellt antal schemalagda semesterdagar för den visade månaden (tomt = auto från schemat)
function lonSetSemSched(v){
    const k = lonKey(); const m = lonMonthly[k] || {};
    const n = parseFloat(String(v).replace(',','.'));
    if (!v || isNaN(n) || n < 0) delete m.semSchedManual; else m.semSchedManual = Math.round(n);
    lonMonthly[k] = m; lonSaveMonthly(); lonRecalc();
}
window.lonSetSemSched = lonSetSemSched;
// Manuellt semestersaldo (tomt fält = tillbaka till specens saldo)
function lonSetSemSaldo(v){
    const n = parseFloat(String(v).replace(/\s/g,'').replace(',','.'));
    if (!v || isNaN(n) || n < 0){ lonCfg.semSaldoManual = false; lonRecomputeLearning(); }
    else {
        const d = lonUploadTarget();
        lonCfg.semSaldo = { days: Math.round(n), key: `${d.getFullYear()}-${d.getMonth()+1}` };
        lonCfg.semSaldoManual = true;
    }
    lonSaveCfg(); lonFillSemField(); lonRecalc();
}
window.lonSetSemSaldo = lonSetSemSaldo;
function lonFillSemField(){
    const el=document.getElementById('lon-cfg-semlon'); if(el) el.value = lonCfg.semLonDag ? Math.round(lonCfg.semLonDag) : '';
    const h=document.getElementById('lon-semlon-hint');
    if(h) h.innerText = lonCfg.semLonManual ? 'eget värde · töm för auto' : 'inlärt från specarna';
    const schedEl=document.getElementById('lon-cfg-semsched');
    if(schedEl){ const mm=(lonMonthly[lonKey()]||{}); schedEl.value = (typeof mm.semSchedManual==='number') ? mm.semSchedManual : ''; }
    const sEl=document.getElementById('lon-cfg-semsaldo');
    if(sEl) sEl.value = (lonCfg.semSaldo && typeof lonCfg.semSaldo.days==='number') ? lonCfg.semSaldo.days : '';
    const sh=document.getElementById('lon-semsaldo-hint');
    if(sh){
        const s = lonCfg.semSaldo;
        if (!s) sh.innerText = 'saknas, se "Betald semester" på specen';
        else {
            const p = String(s.key).split('-');
            const mn = ['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'][(+p[1])-1];
            sh.innerText = `efter ${mn} · ${lonCfg.semSaldoManual ? 'eget värde' : 'från lönespecen'}`;
        }
    }
}
// Manuell override av semesterlön/dag (tomt fält = återgå till auto-inlärning)
function lonSetSemLon(v){
    const n = parseFloat(String(v).replace(/\s/g,'').replace(',','.'));
    if (!v || isNaN(n) || n<=0){ lonCfg.semLonManual = false; }
    else { lonCfg.semLonDag = Math.round(n); lonCfg.semLonManual = true; }
    lonSaveCfg(); lonRecomputeLearning(); lonSaveCfg(); lonFillSemField(); lonRecalc();
}
window.lonSetSemLon = lonSetSemLon;
function closeLonSettings(){
    const m=document.getElementById('lon-settings-modal'); if(!m || m.classList.contains('hidden')) return;
    m.classList.replace('opacity-100','opacity-0');
    setTimeout(()=>m.classList.add('hidden'),300);
}
window.openLonSettings = openLonSettings; window.closeLonSettings = closeLonSettings; window.lonSettingsOpen = lonSettingsOpen;

// ---- Bilagor: alltid öppna, appen klassificerar själv ----
function lonClickUpload(slot){ document.getElementById('lon-file-input-'+slot).click(); }
function lonRenderUploads(){
    const cur=realToday; const prev=new Date(cur.getFullYear(), cur.getMonth()-1, 1);
    const prevKey=`${prev.getFullYear()}-${prev.getMonth()+1}`;
    [['tidrapport','Tidrapport'],['lonespec','Lönespec']].forEach(([slot,name])=>{
        const btn=document.getElementById('lon-btn-'+slot); const txt=btn&&btn.querySelector('.lon-upbtn-txt');
        if(txt) txt.innerText = name;
        if(btn) btn.classList.remove('lon-locked');
        lonRenderFile(slot);
    });
    const help=document.getElementById('lon-upload-help');
    if(help) help.innerHTML = `Ladda upp <b>när du vill</b> – appen läser månaden ur bilden och avgör själv om det är <b>prognos</b> (pågående månad), <b>facit</b> (avslutad → kalibrerar) eller för gammal. Senaste filen per månad gäller alltid.`;
    const ls=document.getElementById('lon-learn-status');
    if(ls){ const c=lonCfg; ls.innerText = `Inlärt från specarna: OB ${(c.obCorr.ob50||1).toFixed(2).replace('.',',')} / ${(c.obCorr.ob100||1).toFixed(2).replace('.',',')}, frånvaro ${(c.franvCorr||1).toFixed(2).replace('.',',')}, ${c.taxAnchors.length} skattepunkter.`; }
    lonRenderHistory();
}
function lonRenderReminder(){
    const el=document.getElementById('lon-reminder'); if(!el) return;
    const prev=new Date(realToday.getFullYear(), realToday.getMonth()-1, 1);
    const prevKey=`${prev.getFullYear()}-${prev.getMonth()+1}`; const prevLbl=lonMonthLabel(prevKey);
    const day=realToday.getDate();
    let msg='', urgent=false;
    if (!lonMonthClosed(prevKey)){
        if (!lonHasFacit(prevKey,'tidrapport')){
            urgent = day>10;
            msg = urgent
                ? `⚠️ <b>${prevLbl}</b> är inte stängd – du har inte skickat in tidrapporten (löneart) än. Tryck här.`
                : `📋 Dags att skicka in <b>tidrapporten</b> för ${prevLbl}. Tryck här.`;
        } else if (!lonHasFacit(prevKey,'lonespec')){
            msg = `🧾 Skicka in <b>lönespecen</b> för ${prevLbl} (utbetald nu) så stängs månaden. Tryck här.`;
        }
    }
    // Ingen flytande ruta längre: påminnelsen visas som en märkning på Underlag-knappen och som en rad i Underlag
    el.classList.add('hidden');
    const saknas = (!lonMonthClosed(prevKey) ? (lonHasFacit(prevKey,'tidrapport') ? 0 : 1) + (lonHasFacit(prevKey,'lonespec') ? 0 : 1) : 0);
    const bd = document.getElementById('lon-badge'), kn = document.getElementById('lon-under-btn'), nt = document.getElementById('lon-paminn');
    const ren = msg.replace(/<[^>]+>/g, '').replace(/^[^\p{L}]+/u, '').replace(' Tryck här.', '');
    if (bd){ bd.hidden = !msg; bd.textContent = saknas || '!'; bd.classList.toggle('akut', urgent); }
    if (kn){ if (msg) kn.setAttribute('aria-label', 'Underlag. ' + ren); else kn.removeAttribute('aria-label'); }
    if (nt){ nt.hidden = !msg; nt.textContent = ren; nt.classList.toggle('akut', urgent); }
}
function lonRenderHistory(){
    const el=document.getElementById('lon-history'); if(!el) return;
    const keys=lonRecentMonthKeys(3); // innevarande + 2 bakåt
    el.innerHTML = keys.map(key=>{
        const m=lonMonthly[key]||{};
        const isCur = key===lonCurKey();
        const tid = lonHasFacit(key,'tidrapport')?'✓':(lonHasProg(key,'tidrapport')?'~':'—');
        const spec = lonHasFacit(key,'lonespec')?'✓':'—';
        let badge, cls;
        if (lonMonthClosed(key)){ badge='Stängd'; cls='lh-green'; }
        else if (isCur && (lonHasProg(key,'tidrapport')||lonHasFacit(key,'tidrapport'))){ badge='Prognos'; cls='lh-blue'; }
        else if (lonHasFacit(key,'tidrapport')||lonHasFacit(key,'lonespec')){ badge='Öppen'; cls='lh-amber'; }
        else { badge=isCur?'Pågår':'Väntar'; cls='lh-grey'; }
        const chip = cls === 'lh-green' ? 'ok' : cls === 'lh-amber' ? 'am' : '';
        const mrk = t => t === '✓' ? '✓' : t === '~' ? 'prognos' : '–';
        return `<div class="sa-li"><span class="sa-t">${lonMonthLabel(key)}<small>tidrapport ${mrk(tid)} · lönespec ${mrk(spec)}</small></span><span class="sa-chip ${chip}">${badge}</span></div>`;
    }).join('');
}

// Specar som lästes fel av den gamla läsaren (årets brutto som månadens, OB "1 och 1",
// netto saknas) läses om en gång från den sparade bilden och kalibreras om.
let lonOmlasning = false;
// De nya fälten (sen ankomst, månadens bonus) behövs bara för de senaste fyra månaderna. Äldre specar lämnas orörda,
// så att inlärningen från dem inte ändras i onödan.
function lonNyligenSpec(k){ const p = String(k).split('-').map(Number), nu = new Date(); return (p[0]*12 + p[1]) >= (nu.getFullYear()*12 + nu.getMonth()+1 - 3); }
function lonSpecSerFelUt(s){
    if (!s) return false;
    const tak = Math.max((lonCfg && lonCfg.manadslon) || 30000, 20000) * 4;
    return s.brutto == null || +s.brutto > tak || s.netto == null || (+s.ob50 === 1 && +s.ob100 === 1);
}
async function lonLasOmFelaSpecar(){
    if (lonOmlasning || typeof sb === 'undefined' || !sb) return;
    lonOmlasning = true;
    const fixade = [];
    try {
        const keys = Object.keys(lonMonthly || {}).filter(k => /^\d{4}-\d{1,2}$/.test(k)).filter(k => {
            const m = lonMonthly[k];
            return m && m.cal_lonespec && m.file_lonespec && (m.file_lonespec.data || m.file_lonespec.remote) && ((!m.omlast_v2 && lonSpecSerFelUt(m.cal_lonespec)) || (!m.omlast_v4 && lonNyligenSpec(k) && (m.cal_lonespec.sen_avdrag_kr === undefined || m.cal_lonespec.bonus_manad === undefined)));
        });
        for (const k of keys) {
            try {
                const m = lonMonthly[k];
                if ((m.omlast_fel || 0) >= 3) continue;                     // gett upp efter tre misslyckade försök
                const bild = await lonHamtaBild(k, 'lonespec'); if (!bild) continue;
                const r = await sb.functions.invoke('scan-payslip', { body: { image_base64: bild, kind: 'lonespec' } });
                const d = r && r.data;
                // Fel i anropet (inget nät, funktionen nere): försök igen nästa start, men högst tre gånger
                if (!r || r.error || (d && d.error)) { m.omlast_fel = (m.omlast_fel || 0) + 1; lonSaveMonthly(); continue; }
                m.omlast_v2 = true; m.omlast_v4 = true;                      // ett riktigt svar: klart, oavsett om något kunde läsas
                if (!d || (d.brutto == null && d.netto == null)) { lonSaveMonthly(); continue; }
                lonApplyCalibration(d, k, 'lonespec');
                fixade.push(k);
            } catch(e){}
        }
    } finally { lonOmlasning = false; }
    if (fixade.length) showToast('🔧', `Lönespec lästes om och rättades: ${fixade.map(lonMonthLabel).join(', ')}`, 5000);
}
window.lonLasOmFelaSpecar = lonLasOmFelaSpecar;
async function lonSyncRemote(){
    if (typeof sb === 'undefined' || !sb) return;
    if (lonSynkPagar) return lonSynkPagar;
    lonSynkPagar = (async () => {
        try {
            const { data, error } = await sb.from('lon_store').select('id,data').in('id', ['cfg', 'monthly', 'schemaarkiv']);
            if (error || !data) return;
            let changed=false;
            data.forEach(row=>{
                if(row.id==='cfg' && row.data && typeof row.data.manadslon === 'number'){ lonCfg = lonNormalizeCfg(row.data); lonSistSkickat.cfg = lonSignatur('cfg', row.data); changed=true; }
                if(row.id==='monthly' && row.data && typeof row.data === 'object'){
                    lonMolnRaa = lonHarInlineBilder(row.data) ? JSON.stringify(row.data) : null;      // orört original, för backup före migrering
                    lonMonthly = row.data; lonSistSkickat.monthly = lonSignatur('monthly', row.data); changed=true;
                }
            });
            lonMolnLast = true;   // från och med nu får ändringar skickas upp
            try {
                const ar = data.find(r => r.id === 'schemaarkiv');
                const nytt = ar ? arkivFranMolnet(ar.data) : false;
                if (nytt) arkivLaggTillbaka();
                lonSistSkickat.schemaarkiv = ar && ar.data ? lonSignatur('schemaarkiv', ar.data) : undefined;
                arkivSpara();                                  // skickar bara om något skiljer sig från molnet
                if (nytt) { try { updateDash(); } catch(e){} try { if (typeof viewMode !== 'undefined' && viewMode === 'absence') renderAbsence(); } catch(e){} }
            } catch(e){ console.warn('schemaarkiv moln', e); }
            // Om molnet bara har tomma seed-rader: spara upp den lokala (riktiga) konfigen dit
            const cfgRow = data.find(r=>r.id==='cfg');
            if (!cfgRow || !cfgRow.data || typeof cfgRow.data.manadslon !== 'number') lonPushRemote('cfg', lonCfg);
            if (changed){
                try{ localStorage.setItem('sf_lon_cfg', JSON.stringify(lonCfg)); localStorage.setItem('sf_lon_monthly', JSON.stringify(lonUtanBilddata(lonMonthly))); }catch(e){}
                lonRecomputeLearning();
                // Lönefliken ritas bara om den har öppnats; vid appstart finns ingen vald månad än.
                if (lonViewDate){ lonRenderTiers(); lonRenderAnchors(); lonFillFields(); lonRecalc(); }
                else lonSaveCfg();
                // Bonustrappan styr startsidans mål i månader utan egen budget.
                if (typeof updateDash === 'function') updateDash();
            }
            setTimeout(lonLasOmFelaSpecar, 1500);
            if (lonMolnRaa) setTimeout(lonMigreraBilder, 4000);
        } catch(e){}
        finally { lonSynkPagar = null; }
    })();
    return lonSynkPagar;
}
// Lönespecarnas bilder ligger i egna rader ('fil:<månad>:<typ>') och raden 'monthly' har bara
// namnet och märket remote:true. Förut låg alla bilder i samma rad (cirka 5 MB), som laddades
// ner vid varje appstart och upp vid varje ändring.
// Ordningen skyddar mot förlust: bilden laddas upp, läses tillbaka och jämförs, och först då
// skickas månadsraden. Misslyckas något skickas ingenting.
const lonFilSynkad = {};          // 'månad|typ' -> längd på bilden som verifierats i molnet
let lonPushKo = Promise.resolve(), lonMolnRaa = null, lonMigrerar = false;
function lonHarInlineBilder(m){
    for (const k in m){ const v = m[k]; if (!v || typeof v !== 'object') continue;
        for (const f in v) if (f.startsWith('file_') && v[f] && typeof v[f] === 'object' && v[f].data) return true; }
    return false;
}
function lonPushRemote(id, data, tvinga){
    if (typeof sb === 'undefined' || !sb) return;
    if (!lonMolnLast) return;                                  // regel 2
    if (id === 'monthly' && lonHarBildstubb(data)) { console.warn('Lönedata utan bilder skickas inte upp'); return; }
    let s; try { s = lonSignatur(id, data); } catch(e){ return; }
    if (!tvinga && s === lonSistSkickat[id]) return;           // regel 3: inget verkligt nytt
    lonSistSkickat[id] = s;
    lonPushKo = lonPushKo.then(() => lonSkickaRad(id, data)).catch(() => { delete lonSistSkickat[id]; });   // en i taget, i ordning
}
async function lonSkickaRad(id, data){
    try {
        let ut = data;
        if (id === 'monthly') { ut = await lonLaddaUppBilder(data); if (!ut) { delete lonSistSkickat[id]; return; } }
        const { error } = await sb.from('lon_store').upsert({ id, data: ut, updated_at: new Date().toISOString() });
        if (error) delete lonSistSkickat[id];                  // försök igen nästa gång
    } catch(e){ delete lonSistSkickat[id]; }
}
async function lonLaddaUppBilder(data){
    const tunn = {};
    for (const k of Object.keys(data)){
        const v = data[k];
        if (!v || typeof v !== 'object' || Array.isArray(v)) { tunn[k] = v; continue; }
        const r = {};
        for (const f of Object.keys(v)){
            const x = v[f];
            if (f.startsWith('file_') && x && typeof x === 'object'){
                const slot = f.slice(5);
                if (x.data && lonFilSynkad[k + '|' + slot] !== x.data.length){
                    if (!(await lonSparaFilRad(k, slot, x))) return null;      // bilden är inte säkert uppe: skicka inget alls
                    lonFilSynkad[k + '|' + slot] = x.data.length;
                }
                r[f] = { name: x.name, remote: true };
            } else r[f] = x;
        }
        tunn[k] = r;
    }
    return tunn;
}
async function lonSparaFilRad(k, slot, x){
    const id = `fil:${k}:${slot}`;
    const up = await sb.from('lon_store').upsert({ id, data: { name: x.name, data: x.data }, updated_at: new Date().toISOString() });
    if (up.error) return false;
    const r = await sb.from('lon_store').select('data').eq('id', id).maybeSingle();       // läs tillbaka och jämför
    return !!(r && !r.error && r.data && r.data.data && r.data.data.data === x.data);
}
async function lonHamtaBild(k, slot){
    const f = (lonMonthly[k] || {})['file_' + slot]; if (!f) return null;
    if (f.data) return f.data;
    try {
        const r = await sb.from('lon_store').select('data').eq('id', `fil:${k}:${slot}`).maybeSingle();
        if (r && !r.error && r.data && r.data.data && r.data.data.data){ f.data = r.data.data.data; lonFilSynkad[k + '|' + slot] = f.data.length; return f.data; }
    } catch(e){}
    return null;
}
function lonRaderaFilRad(k, slot){
    delete lonFilSynkad[k + '|' + slot];
    try { if (sb) sb.from('lon_store').delete().eq('id', `fil:${k}:${slot}`).then(() => {}); } catch(e){}
}
// Engångsflytt av bilderna ur monthly-raden. Backup av hela originalet först.
async function lonMigreraBilder(){
    if (lonMigrerar || !lonMolnRaa || typeof sb === 'undefined' || !sb || !lonMolnLast) return;
    lonMigrerar = true;
    try {
        const finns = await sb.from('lon_store').select('id').eq('id', 'monthly_backup_inline').maybeSingle();
        if (finns.error) return;
        if (!finns.data){
            const up = await sb.from('lon_store').upsert({ id: 'monthly_backup_inline', data: JSON.parse(lonMolnRaa), updated_at: new Date().toISOString() });
            if (up.error) return;
            const kolla = await sb.from('lon_store').select('id').eq('id', 'monthly_backup_inline').maybeSingle();
            if (kolla.error || !kolla.data) return;                 // ingen bekräftad backup: flytta inget
        }
        lonMolnRaa = null;
        lonPushRemote('monthly', lonMonthly, true);
    } catch(e){ console.warn('Flytt av bilder avbröts:', e); }
    finally { lonMigrerar = false; }
}
window.lonMigreraBilder = lonMigreraBilder; window.lonHamtaBild = lonHamtaBild;

async function lonHandleUpload(input, slot){
    const file = input.files[0]; if(!file) return;
    const reader = new FileReader();
    reader.onload = async (e) => {
        const dataUrl = e.target.result;
        if (typeof sb === 'undefined' || !sb){
            // ingen avläsning → lägg under föregående månad (facit) som reserv
            const k=lonUploadTargetKey(); const m=lonMonthly[k]||{}; m['file_'+slot]={name:file.name,data:dataUrl}; lonMonthly[k]=m; lonSaveMonthly(); lonRenderUploads();
            showToast('📎','Bilaga sparad (avläsning ej aktiv)',2600); return;
        }
        showToast('🧠','Läser av dokumentet...',2500);
        let data=null, err=null;
        try { const r=await sb.functions.invoke('scan-payslip',{body:{image_base64:dataUrl,kind:slot}}); data=r.data; err=r.error; } catch(ex){ err=ex; }
        if (err){ let msg=err.message||'fel'; try{const j=await err.context.json(); if(j&&j.error)msg=j.error;}catch(_){}; showToast('⚠️','Avläsning misslyckades: '+msg,4500); return; }
        const empty = !data || (data.ob50==null&&data.ob100==null&&data.brutto==null&&data.franvaro_tim==null&&data.bonus==null&&data.manad_nr==null);
        if (empty){ showToast('🔍','Inget kunde läsas av bilden',3500); return; }
        const detKey = lonDetectedKey(data);
        if (!detKey){
            lonConfirm({ title:'Vilken månad avser bilagan?', msg:'Kunde inte läsa månaden automatiskt. Välj månad:', okLabel:'Spara', months:lonRecentMonthKeys(4),
                onOk:(key)=> lonRouteUpload(data, key, slot, file.name, dataUrl) });
            return;
        }
        lonRouteUpload(data, detKey, slot, file.name, dataUrl);
    };
    reader.readAsDataURL(file);
    input.value='';
}
function lonRouteUpload(data, detKey, slot, fileName, dataUrl){
    let cls = lonClassify(detKey);
    if (slot==='lonespec' && cls==='prognos') cls='facit'; // en spec är alltid ett facit
    const lbl = lonMonthLabel(detKey);
    const storeFile = ()=>{ const m=lonMonthly[detKey]||{}; m['file_'+slot]={name:fileName,data:dataUrl}; lonMonthly[detKey]=m; lonSaveMonthly(); };
    if (cls==='old'){
        storeFile(); lonRenderUploads();
        const expected = lonMonthLabel(lonUploadTargetKey());
        lonConfirm({ title:`Fel månad – ${lbl}`, tone:'warn',
            msg:`Det här verkar avse <b>${lbl}</b>, men jag väntar på <b>${expected}</b>. Den är för gammal för att kalibrera och påverkar ingenting. Vill du kalibrera den ändå?`,
            okLabel:'Kalibrera ändå', cancelLabel:'Lämna',
            onOk:()=>{ lonApplyCalibration(data, detKey, slot); lonRenderUploads(); showToast('✅',`${lbl} kalibrerad`,2500); } });
        return;
    }
    if (cls==='prognos'){
        storeFile(); lonApplyPrognos(data, detKey, slot); lonRenderUploads();
        lonToastUndo(`📊 ${lbl} – prognos uppdaterad`, ()=>{ lonUndoPrognos(detKey,slot); lonClearFileKey(detKey,slot); lonRenderUploads(); showToast('↩️','Ångrat – prognosen återställd',1800); });
        return;
    }
    // facit / sent → bekräftelsedialog
    const sent = cls==='sent';
    lonConfirm({
        title: sent ? `${lbl} (lite sent)` : lbl,
        msg: `Stämmer det att den här <b>${slot==='tidrapport'?'tidrapporten':'lönespecen'}</b> avser <b>${lbl}</b>?${sent?' Det är ett par månader sedan, men det går bra att kalibrera.':''} Då kalibreras och månaden stängs.`,
        okLabel:'Ja, kalibrera', cancelLabel:'Avbryt',
        onOk:()=>{ storeFile(); lonApplyCalibration(data, detKey, slot); lonRenderUploads(); showToast('✅',`${lbl} kalibrerad ${lonMonthClosed(detKey)?'· månad stängd':''}`,3000); }
    });
}
// Enkel bekräftelsedialog (med valfri månadsväljare)
function lonConfirm(opts){
    const modal=document.getElementById('lon-confirm-modal'); if(!modal) { if(opts.onOk) opts.onOk(opts.months?opts.months[0]:undefined); return; }
    document.getElementById('lon-confirm-title').innerText = opts.title||'Bekräfta';
    document.getElementById('lon-confirm-msg').innerHTML = opts.msg||'';
    const sel=document.getElementById('lon-confirm-select');
    if (opts.months){ sel.classList.remove('hidden'); sel.innerHTML = opts.months.map(k=>`<option value="${k}">${lonMonthLabel(k)}</option>`).join(''); }
    else sel.classList.add('hidden');
    const ok=document.getElementById('lon-confirm-ok'), cancel=document.getElementById('lon-confirm-cancel');
    ok.innerText = opts.okLabel||'OK'; cancel.innerText = opts.cancelLabel||'Avbryt';
    ok.classList.toggle('md-btn-tonal-red', opts.tone==='warn');
    const close=()=>{ modal.classList.replace('opacity-100','opacity-0'); setTimeout(()=>modal.classList.add('hidden'),250); };
    ok.onclick=()=>{ const key=opts.months? sel.value : undefined; close(); if(opts.onOk) opts.onOk(key); };
    cancel.onclick=()=>{ close(); showToast('✖️','Avbrutet – inget ändrades',1800); };
    modal.classList.remove('hidden'); setTimeout(()=>modal.classList.replace('opacity-0','opacity-100'),10);
}
function lonConfirmOpen(){ const m=document.getElementById('lon-confirm-modal'); return m && !m.classList.contains('hidden'); }
window.lonConfirmOpen=lonConfirmOpen;
// Toast med Ångra-knapp (6 sek)
function lonToastUndo(text, onUndo){
    const t=document.getElementById('lon-undo-toast'); if(!t){ showToast('📊',text,3000); return; }
    t.querySelector('.lon-undo-txt').innerText=text;
    const btn=t.querySelector('.lon-undo-btn');
    t.classList.remove('hidden'); requestAnimationFrame(()=>t.classList.add('show'));
    let done=false; const hide=()=>{ if(done)return; done=true; t.classList.remove('show'); setTimeout(()=>t.classList.add('hidden'),300); };
    btn.onclick=()=>{ hide(); if(onUndo) onUndo(); };
    clearTimeout(t._timer); t._timer=setTimeout(hide,6000);
}
function lonRenderFile(slot){
    // visa filen för den månad som senast har en bilaga av denna typ (innevarande → bakåt)
    let k=null; for(const key of lonRecentMonthKeys(4)){ if(lonHasFile(key,slot)){ k=key; break; } }
    const el = document.getElementById('lon-file-'+slot); if(!el) return;
    const kn = document.getElementById('lon-fk-'+slot);
    if (!k){ el.innerText = 'Ingen bild än · tryck för att ladda upp'; if (kn) kn.innerHTML = '<span class="sa-chip">Ladda upp</span>'; return; }
    const f = lonMonthly[k]['file_'+slot];
    el.innerText = lonMonthLabel(k) + (lonHasFacit(k, slot) ? ' · inläst' : ' · prognos');
    if (!kn) return;
    kn.innerHTML = ((f.data || f.remote) ? '<button type="button" class="lon-fk" aria-label="Öppna bilden"><span class="material-symbols-rounded">visibility</span></button>' : '')
                 + '<button type="button" class="lon-fk del" aria-label="Ta bort bilden"><span class="material-symbols-rounded">delete</span></button>';
    const o = kn.querySelector('.lon-fk:not(.del)'); if(o) o.onclick = async (e)=>{ e.stopPropagation(); const bild = f.data || await lonHamtaBild(k, slot); if(!bild){ showToast('⚠️','Kunde inte hämta bilden',2400); return; } const w=window.open(); if(w) w.document.write('<iframe src="'+bild+'" style="border:0;width:100%;height:100%"></iframe>'); };
    const d = kn.querySelector('.lon-fk.del'); if(d) d.onclick = (e)=>{ e.stopPropagation(); if(!confirm(`Ta bort ${slot === 'lonespec' ? 'lönespecen' : 'tidrapporten'} för ${lonMonthLabel(k)}?`)) return; delete lonMonthly[k]['file_'+slot]; lonRaderaFilRad(k, slot); lonClearCalibration(k, slot); delete (lonMonthly[k]||{})['prog_'+slot]; lonSaveMonthly(); lonRenderUploads(); lonRenderReminder(); lonRecalc(); showToast('🗑️',`${lonMonthLabel(k)} ${slot} borttagen – omräknad`,2800); };
}

// Tar bort laddskärmen. Säkerhetstimern nedan gör att den ALLTID försvinner –
// loadAllData kan kasta om nätet ligger nere, och en laddskärm som fastnar är
// värre än ingen alls.
const BOOT_START = Date.now();
const BOOT_MIN_MS = 550;      // minsta visningstid: ett blink är sämre än ingen laddskärm
function hideBoot(){
    const el = document.getElementById('sf-boot');
    if (!el || el.classList.contains('is-done')) return;
    const kvar = BOOT_MIN_MS - (Date.now() - BOOT_START);
    if (kvar > 0) { setTimeout(hideBoot, kvar); return; }
    el.classList.add('is-done');
    setTimeout(()=>{ if (el.parentNode) el.parentNode.removeChild(el); }, 600);
}
window.hideBoot = hideBoot;
setTimeout(hideBoot, 8000);

// ============================================================
//  SNABBNOTISEN — appens "widget"
//  Android låter inte en PWA lägga ut widgets på hemskärmen. Det närmaste vi
//  kommer är en notis som ligger kvar i notisfältet och på låsskärmen med
//  dagens mål, hur långt du kommit, och en knapp som registrerar ett steg.
//
//  Sidan äger sanningen så länge appen är öppen. Service workern jobbar mot en
//  ögonblicksbild i en egen cache, och allt som skrivs är ABSOLUTA belopp –
//  aldrig differenser. Då kan samma summa skrivas två gånger utan att något
//  dubbelräknas, vilket gör offline-fallet ofarligt.
// ============================================================
const SNABB_STEG = 1000;
const SNAP_URL_SIDA = '/SalesFlow/__sf-dag';
let snabbNotisPa = false;
try { snabbNotisPa = localStorage.getItem('sf_notis') === '1'; } catch(e){}

// I Android-appen (Capacitor) finns inga webbnotiser – där ritas snabbnotisen
// av appens egna notiser i stället, med samma +1 000-knapp.
function iAppen(){ try { return !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch(e){ return false; } }
function appNotiser(){ try { return iAppen() && window.Capacitor.Plugins && window.Capacitor.Plugins.LocalNotifications; } catch(e){ return null; } }
function snabbNotisStods(){
    if (appNotiser()) return true;
    return 'serviceWorker' in navigator && 'Notification' in window && 'caches' in window;
}
const APP_NOTIS_ID = 4711;
let appNotisKlar = false;
async function appNotisForbered(){
    const LN = appNotiser(); if (!LN || appNotisKlar) return LN;
    appNotisKlar = true;
    try {
        await LN.registerActionTypes({ types: [{ id: 'sf-dag', actions: [{ id: 'plus', title: '+' + lonKr(SNABB_STEG) }] }] });
        await LN.createChannel({ id: 'sf-dag', name: 'Dagens mål', importance: 2, visibility: 1, vibration: false });
    } catch(e){}
    // Knappen öppnar appen och lägger på ett steg. Händelsen sparas av Android
    // tills lyssnaren finns, så den kommer fram även om appen var stängd.
    try {
        LN.addListener('localNotificationActionPerformed', (h) => {
            if (!h || h.actionId !== 'plus') return;
            const k = getK(realToday); const o = db.d[k] || {};
            pushMatrixSync(k, { s: (o.s || 0) + SNABB_STEG, st: o.abs ? undefined : 'Arbete' });
            showToast('⚡', 'Registrerat ' + lonKr(SNABB_STEG), 1800);
            calculateTimeline(); updateDash();
        });
    } catch(e){}
    return LN;
}
async function appNotisRita(){
    const LN = await appNotisForbered(); if (!LN) return;
    try { await LN.cancel({ notifications: [{ id: APP_NOTIS_ID }] }); } catch(e){}
    if (!snabbNotisPa) return;
    const s = byggDagSnapshot(null);
    const kr = n => lonKr(n);
    const mal = (s.mal || 0) + (s.boost || 0), kvar = Math.max(0, mal - s.salt);
    let rubrik, rad;
    if (!s.mal) { rubrik = 'SalesFlow · ' + s.datum; rad = s.salt > 0 ? kr(s.salt) + ' registrerat' : 'Inget mål i dag'; }
    else if (s.salt >= s.mal) { rubrik = '✓ Dagsmål klart · ' + kr(s.mal); rad = kr(s.salt) + (kvar > 0 ? ' · ' + kr(kvar) + ' kvar till boosten' : ' · ' + kr(s.salt - s.mal) + ' över målet'); }
    else { rubrik = 'Dagens mål · ' + kr(s.mal); rad = kr(s.salt) + ' · ' + Math.round(s.salt / s.mal * 100) + ' % · ' + kr(kvar) + ' kvar'; }
    try {
        await LN.schedule({ notifications: [{ id: APP_NOTIS_ID, title: rubrik, body: rad, channelId: 'sf-dag',
            actionTypeId: 'sf-dag', ongoing: true, autoCancel: false, smallIcon: 'ic_stat_notify' }] });
    } catch(e){}
}

async function lasSnapshotSida(){
    try {
        const c = await caches.open('sf-snapshot');
        const r = await c.match(SNAP_URL_SIDA);
        return r ? await r.json() : null;
    } catch(e) { return null; }
}

function byggDagSnapshot(tidigare){
    const k = getK(realToday);
    const o = db.d[k] || {};
    const dagar = ['Söndag','Måndag','Tisdag','Onsdag','Torsdag','Fredag','Lördag'];
    const man = ['jan','feb','mar','apr','maj','jun','jul','aug','sep','okt','nov','dec'];
    // Finns en kö är det NOTISENS summa som gäller. Sidans egen siffra kommer
    // från databasen, och den saknar just det som inte hunnit skrivas – att
    // bygga om från den skulle radera trycket.
    const koad = (tidigare && tidigare.k === k) ? (tidigare.osynkat || 0) : 0;
    return {
        pa: snabbNotisPa, k,
        datum: `${dagar[realToday.getDay()]} ${realToday.getDate()} ${man[realToday.getMonth()]}`,
        mal: Math.round(dayTarget(k)), boost: Math.round(boostFor(k)),
        salt: koad > 0 ? tidigare.salt : (o.s || 0), steg: SNABB_STEG,
        st: o.st || 'Arbete', abs: o.abs || null, raw: o.raw || '',
        fk_perc: o.fk_perc === undefined ? null : o.fk_perc,
        abs_hours: o.abs_hours === undefined ? null : o.abs_hours,
        eval: o.eval || null,
        // Ett tryck som gjordes utan nät ligger kvar tills det bevisligen är
        // skrivet. Att nollställa här skulle tappa det, för sidans egen
        // skrivning faller på samma nät.
        osynkat: koad
    };
}

// navigator.serviceWorker.ready löser sig ALDRIG om workern inte installeras.
// Ett oskyddat await på den kan därför hänga hela starten.
function swRedo(ms){
    return Promise.race([
        navigator.serviceWorker.ready.catch(() => null),
        new Promise(r => setTimeout(() => r(null), ms || 3000))
    ]);
}

// Lämnar över dagens läge till service workern, som ritar om notisen.
async function sparaDagSnapshot(){
    if (appNotiser()) return appNotisRita();
    if (!snabbNotisStods()) return;
    try {
        const reg = await swRedo();
        const snap = byggDagSnapshot(await lasSnapshotSida());
        if (reg && reg.active) reg.active.postMessage({ typ: 'sf-snapshot', snapshot: snap });
    } catch(e){}
}
window.sparaDagSnapshot = sparaDagSnapshot;

async function setSnabbNotis(pa){
    if (!snabbNotisStods()){ showToast('⚠️', 'Notiser stöds inte här', 2200); return; }
    if (pa && appNotiser()){
        let ok = false;
        try { const r = await appNotiser().requestPermissions(); ok = r && r.display === 'granted'; } catch(e){}
        if (!ok){
            snabbNotisPa = false;
            const el = document.getElementById('snabb-notis'); if (el) el.checked = false;
            showToast('🔕', 'Notiser är avstängda för appen', 2800);
            try { localStorage.setItem('sf_notis', '0'); } catch(e){}
            return;
        }
    } else if (pa){
        let lage = Notification.permission;
        if (lage === 'default') { try { lage = await Notification.requestPermission(); } catch(e){ lage = 'denied'; } }
        if (lage !== 'granted'){
            snabbNotisPa = false;
            const el = document.getElementById('snabb-notis'); if (el) el.checked = false;
            showToast('🔕', 'Notiser är avstängda för appen', 2800);
            try { localStorage.setItem('sf_notis', '0'); } catch(e){}
            return;
        }
    }
    snabbNotisPa = !!pa;
    try { localStorage.setItem('sf_notis', snabbNotisPa ? '1' : '0'); } catch(e){}
    await sparaDagSnapshot();
    showToast(snabbNotisPa ? '📲' : '🔕', snabbNotisPa ? 'Snabbnotisen är på' : 'Snabbnotisen avstängd', 2000);
}
window.setSnabbNotis = setSnabbNotis;

// ==========================================
//  PÅMINNELSE 10 MIN FÖRE VARJE PASS
//  Android-appens egna notiser, schemalagda på exakt tid. De ligger hos Android och
//  kommer även när appen är stängd. Planeras om varje gång schemat eller en frånvarodag
//  ändras, och när appen startar (Quinyx-schemat är ett rullande fönster).
// ==========================================
const PASS_NOTIS_MIN = 10;
const PASS_NOTIS_ID0 = 20000000, PASS_NOTIS_ID1 = 29999999;      // id = ååååmmdd
const PASS_NOTIS_DAGAR = 28;
let passNotisPa = true;
try { passNotisPa = localStorage.getItem('sf_passnotis') !== '0'; } catch(e){}
let passNotisKlar = false, passNotisKor = false, passNotisTimer = null;
async function passNotisForbered(){
    const LN = appNotiser(); if (!LN) return null;
    if (!passNotisKlar) {
        passNotisKlar = true;
        try { await LN.createChannel({ id: 'sf-pass', name: 'Påminnelse före pass', description: 'Stämpla in 10 minuter före passet', importance: 4, visibility: 1, vibration: true }); } catch(e){}
    }
    return LN;
}
async function passNotisTillstand(fraga){
    const LN = appNotiser(); if (!LN) return false;
    try {
        let r = await LN.checkPermissions();
        if (r && r.display === 'prompt' && fraga) r = await LN.requestPermissions();
        return !!(r && r.display === 'granted');
    } catch(e){ return false; }
}
async function exaktaAlarmOk(){
    const LN = appNotiser(); if (!LN || !LN.checkExactNotificationSetting) return true;
    try { const r = await LN.checkExactNotificationSetting(); return !r || r.exact_alarm === 'granted'; } catch(e){ return true; }
}
// Pass som ska ha påminnelse: dagar med pass i schemat, inte frånvaro eller ledig, som ännu inte börjat.
function kommandePass(nu){
    const ut = [], dag0 = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate());
    for (let i = 0; i < PASS_NOTIS_DAGAR; i++){
        const d = new Date(dag0); d.setDate(d.getDate() + i);
        const k = getK(d), q = db.q[k], o = db.d[k] || {};
        if (!q || !q.start) continue;
        if (o.abs || o.st === 'Ledig') continue;                       // frånvaro eller ledig dag: inget pass
        const hm = String(q.start).slice(0, 5).split(':').map(Number);
        if (hm.length < 2 || isNaN(hm[0]) || isNaN(hm[1])) continue;
        const start = new Date(d.getFullYear(), d.getMonth(), d.getDate(), hm[0], hm[1]);
        const at = new Date(start.getTime() - PASS_NOTIS_MIN * 60000);
        if (at.getTime() <= nu.getTime() + 15000) continue;            // redan förbi
        ut.push({ k, d, start, at, tid: String(q.start).slice(0, 5) });
    }
    return ut;
}
async function planeraPassPaminnelser(){
    if (passNotisKor) { passNotisTimer = setTimeout(planeraPassPaminnelser, 1500); return; }
    const LN = appNotiser(); if (!LN) return;
    if (!Object.keys(db.q || {}).length) return;                      // schemat ej inläst: rör inga befintliga påminnelser
    // första gången: fråga om tillstånd (notiser och exakta alarm) en gång
    let fragad = true; try { fragad = localStorage.getItem('sf_passnotis_fragad') === '1'; } catch(e){}
    if (passNotisPa && !fragad) { try { localStorage.setItem('sf_passnotis_fragad', '1'); } catch(e){} setTimeout(() => setPassNotis(true), 800); return; }
    passNotisKor = true;
    try {
        await passNotisForbered();
        // alltid rensa gamla påminnelser först, så inget blir kvar när ett pass flyttats eller tagits bort
        // Kommer schemat från reservfilen (Quinyx svarade inte) rensas bara det som reservfilen
        // faktiskt täcker. Dagar bortom filens slut behåller sina påminnelser tills live-schemat är tillbaka.
        const tackt = (scheduleSource === 'live' || !schemaTackning) ? null : schemaTackning.max;
        try {
            const pend = await LN.getPending();
            const gamla = ((pend && pend.notifications) || []).filter(n => {
                if (n.id < PASS_NOTIS_ID0 || n.id > PASS_NOTIS_ID1) return false;
                if (!tackt) return true;
                const t = String(n.id), dag = new Date(+t.slice(0, 4), +t.slice(4, 6) - 1, +t.slice(6, 8));
                return dag <= tackt;
            }).map(n => ({ id: n.id }));
            if (gamla.length) await LN.cancel({ notifications: gamla });
        } catch(e){}
        if (!passNotisPa) return;
        if (!(await passNotisTillstand(false))) return;
        const exakt = await exaktaAlarmOk();
        const lista = kommandePass(new Date());
        if (!lista.length) return;
        const notiser = lista.map(p => {
            const mal = Math.round(dayTarget(p.k) || 0);
            return { id: Number(p.k.split('-').map((x, i) => i ? String(x).padStart(2, '0') : x).join('')),
                title: 'Dags att stämpla in', body: `Passet börjar ${p.tid}${mal > 0 ? ' · mål ' + lonKr(mal) : ''}`,
                channelId: 'sf-pass', smallIcon: 'ic_stat_notify', extra: { k: p.k },
                schedule: { at: p.at, allowWhileIdle: true }, isExactNotification: exakt, isExactMandatory: false };
        });
        await LN.schedule({ notifications: notiser });
    } catch(e){ console.warn('Påminnelser kunde inte planeras:', e); }
    finally { passNotisKor = false; }
}
function paminnelseSen(){ clearTimeout(passNotisTimer); passNotisTimer = setTimeout(() => { planeraPassPaminnelser(); planeraVeckosumma(); }, 1500); }

// ---- Veckosummering: en notis måndag 08:00 med förra veckans resultat ----
// Innehållet räknas om vid varje ändring, så notisen visar det som gällde när du senast öppnade appen.
const VECKO_NOTIS_ID = 3001;
let veckoNotisPa = true; try { veckoNotisPa = localStorage.getItem('sf_veckonotis') !== '0'; } catch(e){}
let veckoNotisKlar = false, veckoNotisKor = false;
function veckoSammanfattning(nu){
    const mand = new Date(nu.getFullYear(), nu.getMonth(), nu.getDate(), 8, 0);
    mand.setDate(mand.getDate() + ((8 - (mand.getDay() || 7)) % 7));                 // närmaste måndag 08:00
    if (mand.getTime() <= nu.getTime() + 15000) mand.setDate(mand.getDate() + 7);
    const v0 = new Date(mand); v0.setDate(v0.getDate() - 7);                           // förra måndagen
    let salt = 0, pass = 0, basta = null;
    for (let i = 0; i < 7; i++){
        const d = new Date(v0); d.setDate(d.getDate() + i); const o = db.d[getK(d)] || {}, s = o.s || 0;
        salt += s; if (s > 0) pass++; if (s > 0 && (!basta || s > basta.s)) basta = { s, dow: d.getDay() };
    }
    const son = new Date(v0); son.setDate(son.getDate() + 6);                          // veckans söndag avgör vilken månad vi talar om
    const y = son.getFullYear(), m = son.getMonth() + 1, dim = new Date(y, m, 0).getDate();
    let msalt = 0, kvarPass = 0;
    for (let d = 1; d <= dim; d++){
        const k = `${y}-${m}-${d}`, dt = new Date(y, m - 1, d), o = db.d[k] || {}, q = db.q[k] || {};
        if (dt <= son) msalt += o.s || 0;
        else if (q.start && !o.abs && o.st !== 'Ledig') kvarPass++;
    }
    const mal = getBudgetForMonth(y, m);
    return { mand, v0, salt, pass, basta, y, m, msalt, kvarPass, mal };
}
async function planeraVeckosumma(){
    const LN = appNotiser(); if (!LN || veckoNotisKor) return;
    if (!Object.keys(db.d || {}).length) return;
    veckoNotisKor = true;
    try {
        if (!veckoNotisKlar){ veckoNotisKlar = true; try { await LN.createChannel({ id: 'sf-vecka', name: 'Veckosummering', description: 'Förra veckans resultat, måndag morgon', importance: 3, visibility: 1 }); } catch(e){} }
        try { await LN.cancel({ notifications: [{ id: VECKO_NOTIS_ID }] }); } catch(e){}
        if (!veckoNotisPa || !(await passNotisTillstand(false))) return;
        const v = veckoSammanfattning(new Date()), dag = ['sön','mån','tis','ons','tors','fre','lör'];
        const tkr = n => lonKr(Math.round(n));
        const snitt = v.pass ? v.salt / v.pass : 0;
        const rad1 = v.salt > 0 ? `${v.pass} pass · snitt ${tkr(snitt)}${v.basta ? ` · bäst ${dag[v.basta.dow]} ${tkr(v.basta.s)}` : ''}` : 'Ingen försäljning registrerad förra veckan';
        const pct = v.mal > 0 ? Math.round(v.msalt / v.mal * 100) : 0;
        const rad2 = v.kvarPass > 0 && v.mal > v.msalt ? `Månaden: ${pct} % av ${tkr(v.mal)} · krävs ${tkr((v.mal - v.msalt) / v.kvarPass)} per pass (${v.kvarPass} kvar)`
                   : v.mal > 0 ? `Månaden blev ${pct} % av ${tkr(v.mal)}` : '';
        const exakt = await exaktaAlarmOk();
        await LN.schedule({ notifications: [{ id: VECKO_NOTIS_ID, title: `Förra veckan: ${tkr(v.salt)}`, body: rad1 + (rad2 ? '\n' + rad2 : ''), largeBody: rad1 + (rad2 ? '\n' + rad2 : ''), summaryText: 'Veckosummering',
            channelId: 'sf-vecka', smallIcon: 'ic_stat_notify', schedule: { at: v.mand, allowWhileIdle: true }, isExactNotification: exakt, isExactMandatory: false }] });
    } catch(e){ console.warn('Veckosummering kunde inte planeras:', e); }
    finally { veckoNotisKor = false; }
}
async function setVeckoNotis(pa){
    if (!appNotiser()){ showToast('⚠️', 'Finns i Android-appen', 2400); const el = document.getElementById('vecko-notis'); if (el) el.checked = false; return; }
    if (pa && !(await passNotisTillstand(true))){ const el = document.getElementById('vecko-notis'); if (el) el.checked = false; veckoNotisPa = false; try { localStorage.setItem('sf_veckonotis', '0'); } catch(e){} showToast('🔕', 'Notiser är avstängda för appen', 2800); return; }
    veckoNotisPa = !!pa; try { localStorage.setItem('sf_veckonotis', pa ? '1' : '0'); } catch(e){}
    await planeraVeckosumma();
    showToast(pa ? '📅' : '🔕', pa ? 'Veckosummering varje måndag 08:00' : 'Veckosummeringen avstängd', 2200);
}
window.setVeckoNotis = setVeckoNotis;
// ---- Månadssammanställning: text att visa chefen eller skicka som sms ----
function byggManadsText(y, mo){
    const MAN = ['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'];
    const key = `${y}-${mo}`, rec = lonMonthly[key] || {}, spec = rec.cal_lonespec || null;
    const kr = n => lonKr(Math.round(n));
    const sales = getMonthlySales(y, mo), dim = new Date(y, mo, 0).getDate();
    let pass = 0; for (let d = 1; d <= dim; d++) { const o = db.d[`${y}-${mo}-${d}`]; if (o && o.s > 0) pass++; }
    const rader = [`Sammanställning ${MAN[mo-1]} ${y}`, '', `Försäljning: ${kr(sales)} (${pass} pass${pass ? ', snitt ' + kr(sales / pass) : ''})`];
    // frånvaro, sammanhängande perioder per typ
    const brk = getMonthAbsenceBreakdown(y, mo), per = {};
    brk.items.filter(i => i.reason !== 'Åtgärd krävs').forEach(i => { (per[i.reason.split(' ')[0]] = per[i.reason.split(' ')[0]] || []).push(i.d); });
    const dl = n => `${n} ${MAN[mo-1].slice(0, 3)}`;
    const fr = Object.keys(per).map(t => {
        const dgr = per[t].sort((a, b) => a - b), grp = []; let a = dgr[0], b = a;
        for (let i = 1; i <= dgr.length; i++) { if (dgr[i] === b + 1) { b = dgr[i]; continue; } grp.push(a === b ? dl(a) : `${a}–${dl(b)}`); a = dgr[i]; b = a; }
        return `${t} ${dgr.length} ${dgr.length === 1 ? 'dag' : 'dagar'} (${grp.join(', ')})`;
    });
    rader.push(fr.length ? 'Frånvaro: ' + fr.join('; ') : 'Frånvaro: ingen');
    // lättnad och nivåer
    const lat = bonusLattnad(y, mo), basT = lonTiersForMonth(mo, y).filter(t => +t.min > 0), adj = lonAdjustedTiers(y, mo).tiers.filter(t => +t.min > 0);
    if (lat.ratio > 0) rader.push(`Lättat mål: ${Math.round(lat.ratio * 100)} %${lat.manuell ? ' (eget val)' : lat.regel === 'vecka' ? ` (${lat.veckor} ${lat.veckor === 1 ? 'vecka' : 'veckor'} ledig, 25 % per vecka)` : ` (${lat.dagar} av ${lat.dim} dagar)`}`);
    const t12 = basT.find(t => +t.pct === 12), a12 = adj.find(t => +t.pct === 12);
    if (t12 && a12) rader.push(`Mål för 12 %: ${kr(t12.min)}${lat.ratio > 0 ? ' → ' + kr(a12.min) + ' efter lättnad' : ''}`);
    const nivaE = lonEgenNiva(y, mo); if (nivaE) rader.push(`Överenskommen nivå: ${nivaE.pct} % från ${kr(nivaE.min)}`);
    let pct = 0; adj.forEach(t => { if (sales >= +t.min) pct = +t.pct; });
    const avdr = +rec.avdrag || 0, bonusApp = sales * pct / 100 * (1 - avdr / 100);
    rader.push('', `Bonusnivå enligt uträkning: ${pct} %${avdr ? ', avdrag ' + avdr + ' %' : ''}`, `Bonus enligt uträkning: ${kr(bonusApp)}`);
    if (spec && spec.bonus != null) {
        // En spec kan innehålla bonus från månaden före: jämför månadens egen del
        const sb = spec.bonus_manad != null ? spec.bonus_manad : spec.bonus;
        rader.push(`Bonus enligt lönespec: ${kr(sb)}` + (spec.bonus_manad != null && Math.abs(spec.bonus - spec.bonus_manad) > 1 ? ` (specen betalar totalt ${kr(spec.bonus)} inklusive bonus från månaden före)` : ''));
        const diff = Math.round(bonusApp - sb);
        rader.push(Math.abs(diff) < 50 ? 'Stämmer med uträkningen.' : `Skillnad: ${diff > 0 ? '+' : '−'}${kr(Math.abs(diff))} ${diff > 0 ? '(uträkningen är högre än utbetalt)' : '(utbetalt är högre än uträkningen)'}`);
        if (sales > 0 && sb > 0) rader.push(`Utbetald bonus motsvarar ${(sb / sales * 100).toFixed(1).replace('.', ',')} % av försäljningen.`);
    }
    return rader.join('\n');
}
function delaManad(){
    const d = (typeof lonViewDate !== 'undefined' && lonViewDate) ? lonViewDate : viewDate;
    const text = byggManadsText(d.getFullYear(), d.getMonth() + 1);
    let el = document.getElementById('fx-delning');
    if (!el) {
        el = document.createElement('div'); el.id = 'fx-delning'; el.className = 'fx-sheet';
        el.innerHTML = `<div class="fx-panel"><div class="fx-grab"></div><div class="fx-ph"><b>Månadssammanställning</b></div>
          <textarea id="fx-delning-text" class="dl-text" readonly></textarea>
          <div class="dl-knappar"><button type="button" id="dl-kopiera" class="dl-pri">Kopiera</button><button type="button" id="dl-dela">Dela</button><button type="button" id="dl-stang">Stäng</button></div></div>`;
        document.body.appendChild(el);
        el.addEventListener('click', e => { if (e.target === el) el.classList.remove('open'); });
        el.querySelector('#dl-stang').onclick = () => el.classList.remove('open');
        el.querySelector('#dl-kopiera').onclick = async () => {
            const t = document.getElementById('fx-delning-text'); let ok = false;
            try { await navigator.clipboard.writeText(t.value); ok = true; } catch(e){ try { t.removeAttribute('readonly'); t.select(); ok = document.execCommand('copy'); t.setAttribute('readonly', ''); } catch(_){} }
            showToast(ok ? '📋' : '⚠️', ok ? 'Kopierat. Klistra in i sms eller mejl.' : 'Kunde inte kopiera. Markera texten och kopiera.', 2600);
        };
        el.querySelector('#dl-dela').onclick = async () => { try { await navigator.share({ title: 'Månadssammanställning', text: document.getElementById('fx-delning-text').value }); } catch(e){} };
    }
    document.getElementById('fx-delning-text').value = text;
    el.querySelector('#dl-dela').style.display = navigator.share ? '' : 'none';
    requestAnimationFrame(() => el.classList.add('open'));
}
window.delaManad = delaManad; window.byggManadsText = byggManadsText;
 window.planeraVeckosumma = planeraVeckosumma; window.veckoSammanfattning = veckoSammanfattning;
window.planeraPassPaminnelser = planeraPassPaminnelser; window.paminnelseSen = paminnelseSen;

async function setPassNotis(pa){
    if (!appNotiser()){ showToast('⚠️', 'Påminnelser finns i Android-appen', 2400); const el = document.getElementById('pass-notis'); if (el) el.checked = false; return; }
    if (pa){
        if (!(await passNotisTillstand(true))){
            const el = document.getElementById('pass-notis'); if (el) el.checked = false;
            passNotisPa = false; try { localStorage.setItem('sf_passnotis', '0'); } catch(e){}
            showToast('🔕', 'Notiser är avstängda för appen', 2800); return;
        }
        // exakta alarm: Android frågar en gång. Utan dem kan påminnelsen komma flera minuter fel.
        let fragad = false; try { fragad = localStorage.getItem('sf_exakt_fragad') === '1'; } catch(e){}
        if (!fragad && !(await exaktaAlarmOk())) {
            try { localStorage.setItem('sf_exakt_fragad', '1'); } catch(e){}
            showToast('⏰', 'Tillåt "Alarm och påminnelser" för exakt tid', 4500);
            try { await appNotiser().changeExactNotificationSetting(); } catch(e){}
        }
    }
    passNotisPa = !!pa; try { localStorage.setItem('sf_passnotis', pa ? '1' : '0'); } catch(e){}
    await planeraPassPaminnelser();
    showToast(pa ? '⏰' : '🔕', pa ? `Påminnelse ${PASS_NOTIS_MIN} min före varje pass` : 'Påminnelse före pass avstängd', 2200);
}
window.setPassNotis = setPassNotis;

// Testknapp: skickar en riktig notis om 10 sekunder och säger hur många påminnelser som är planerade.
async function testaPassNotis(ev){
    if (ev) { ev.preventDefault(); ev.stopPropagation(); }
    const LN = await passNotisForbered();
    if (!LN){ showToast('⚠️', 'Påminnelser finns i Android-appen', 2600); return; }
    if (!(await passNotisTillstand(true))){ showToast('🔕', 'Notiser är avstängda för appen. Slå på dem i telefonens inställningar.', 4500); return; }
    const exakt = await exaktaAlarmOk();
    // samma lista som planeras: pass som ännu inte börjat, inte frånvaro eller ledig
    const planerade = kommandePass(new Date()); let nasta = '';
    if (planerade.length){
        const d = planerade[0].at, dag = ['sön','mån','tis','ons','tors','fre','lör'][d.getDay()];
        nasta = `${dag} ${d.getDate()}/${d.getMonth()+1} kl ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`;
    }
    try {
        await LN.schedule({ notifications: [{ id: 4712, title: 'Test: dags att stämpla in', body: 'Så här ser påminnelsen ut 10 minuter före ett pass.', channelId: 'sf-pass',
            smallIcon: 'ic_stat_notify', schedule: { at: new Date(Date.now() + 10000), allowWhileIdle: true }, isExactNotification: exakt, isExactMandatory: false }] });
    } catch(e){ showToast('⚠️', 'Testet kunde inte skickas', 3000); return; }
    const rad = !passNotisPa ? 'Påminnelsen är avstängd just nu.' : planerade.length ? `${planerade.length} påminnelser planerade, nästa ${nasta}.` : 'Inga pass planerade ännu.';
    showToast('⏰', `Test kommer om 10 sekunder. ${rad}${exakt ? '' : ' Exakta alarm är av: tillåt "Alarm och påminnelser" för exakt tid.'}`, 7000);
}
window.testaPassNotis = testaPassNotis;

// Service workern har lagt på ett steg medan appen låg öppen. Skriv igenom det
// absoluta beloppet, så blir raden rätt även om workerns egen skrivning föll.
if (snabbNotisStods()){
    navigator.serviceWorker.addEventListener('message', (e) => {
        const d = e.data || {};
        if (d.typ !== 'sf-tillagt') return;
        pushMatrixSync(d.k, { s: d.salt });
        showToast('⚡', 'Registrerat ' + lonKr(d.steg), 1800);
    });
}

// Ett tryck som gjordes utan nät ligger kvar i ögonblicksbilden. Beloppet är
// absolut, så det kan skrivas igenom utan risk för dubbelräkning.
async function synkaSnabbnotis(){
    if (appNotiser()) { await appNotisForbered(); return appNotisRita(); }
    if (!snabbNotisStods()) return;
    const snap = await lasSnapshotSida();
    if (snap && snap.osynkat > 0 && snap.k === getK(realToday)){
        const belopp = snap.osynkat;
        // Skriv igenom och VÄNTA på svaret. Kön får bara tömmas när raden
        // bevisligen är uppe, annars tappas trycket helt om nätet är nere igen.
        db.d[snap.k] = Object.assign(db.d[snap.k] || {}, { s: snap.salt });
        let uppe = false;
        if (sb) {
            try {
                const { error } = await sb.from('sales_data').upsert({
                    date_key: snap.k, status: snap.st || 'Arbete', sales: snap.salt,
                    is_absent: snap.abs || null, raw_reason: snap.raw || '',
                    fk_perc: snap.fk_perc, abs_hours: snap.abs_hours, eval_data: snap.eval
                });
                uppe = !error;
            } catch(e) { uppe = false; }
        }
        if (uppe) {
            snap.osynkat = 0;
            try {
                const c = await caches.open('sf-snapshot');
                await c.put(SNAP_URL_SIDA, new Response(JSON.stringify(snap), { headers: { 'Content-Type': 'application/json' } }));
            } catch(e){}
            showToast('📲', lonKr(belopp) + ' från notisen synkat', 2800);
        }
        calculateTimeline(); updateDash(); updateDashboardView();
    }
    await sparaDagSnapshot();
}

// Genvägarna på appikonen (långtryck) landar här.
function hanteraGenvag(){
    let par;
    try { par = new URLSearchParams(location.search); } catch(e){ return; }
    const add = parseInt(par.get('add'), 10);
    const fokus = par.get('fokus');
    if (add > 0){
        const k = getK(realToday);
        const o = db.d[k] || {};
        pushMatrixSync(k, { s: (o.s || 0) + add, st: o.abs ? undefined : 'Arbete' });
        showToast('⚡', 'Registrerat ' + lonKr(add), 2200);
    }
    if (fokus === '1' && typeof openFocusMode2 === 'function') openFocusMode2();
    // Städa adressen, annars läggs samma belopp på igen vid omladdning.
    if (add > 0 || fokus) { try { history.replaceState({}, '', location.pathname); } catch(e){} }
}

async function init() {
    try {
        const savedTheme = localStorage.getItem('sf_theme') || 'light';
        if (document.body) { document.body.setAttribute('data-theme', savedTheme); }
    } catch(e) { console.warn('Theme init error', e); }

    // Lönekonfigen behövs redan i första ritningen: bonustrappan avgör
    // startsidans mål i månader utan egen budget.
    try { if (!lonCfg) lonLoad(); } catch(e){}
    try { await loadAllData(); } finally { /* skalet ska visas även om hämtningen fallerar */ }
    setMode('dash');
    // Läs lönedatan ur molnet direkt, inte först när lönefliken öppnas – då är
    // den färsk överallt, och uppladdningsspärren hinner släppa.
    lonSyncRemote();
    updateTopTitle();
    bindBoostBtn();
    hideBoot();
    // Kön först: allt annat bygger om ögonblicksbilden och skulle skriva över
    // ett tryck som gjordes utan nät. Kedjan får däremot aldrig hålla upp
    // resten av starten – fokusläget ska öppna sig direkt.
    synkaSnabbnotis().then(hanteraGenvag);
    const sn = document.getElementById('snabb-notis'); if (sn) sn.checked = snabbNotisPa;
    if (fmBorOppna()) openFocusMode2();
}

function openInlineNumpad() {
    if (!activeK) return;
    const o = db.d[activeK] || {s: 0};
    inlineNumpadValue = o.s > 0 ? String(o.s) : "";
    inlineNumpadJustOpened = true;
    updateInlineNumpadDisplay();
    const m = document.getElementById('dash-inline-numpad');
    if(m) m.classList.remove('opacity-0', 'pointer-events-none', 'translate-y-4');
}

function closeInlineNumpad() {
    const m = document.getElementById('dash-inline-numpad');
    if(m) m.classList.add('opacity-0', 'pointer-events-none', 'translate-y-4');
}

function updateInlineNumpadDisplay() {
    const disp = document.getElementById('inline-numpad-display');
    if(disp) {
        if(inlineNumpadValue === "") disp.innerText = "0 kr";
        else disp.innerText = Number(inlineNumpadValue).toLocaleString('sv-SE') + " kr";
    }
}

function inlinePress(key) {
    if (inlineNumpadJustOpened) {
        if (key === 'clear') { inlineNumpadValue = ""; }
        else if (key === 'back') { inlineNumpadValue = inlineNumpadValue.slice(0, -1); }
        else { inlineNumpadValue = key; }
        inlineNumpadJustOpened = false;
        updateInlineNumpadDisplay();
        return;
    }
    if (key === 'clear') { inlineNumpadValue = ""; }
    else if (key === 'back') { inlineNumpadValue = inlineNumpadValue.slice(0, -1); }
    else { if (inlineNumpadValue.length < 8) inlineNumpadValue += key; }
    updateInlineNumpadDisplay();
}



function inlineAdd(amount) {
    inlineNumpadJustOpened = false;
    let current = Number(inlineNumpadValue) || 0;
    current += amount;
    inlineNumpadValue = String(current);
    updateInlineNumpadDisplay();
}

function saveInlineNumpad() {
    if (!activeK) return;
    let val = Number(inlineNumpadValue) || 0;
    const ex = db.d[activeK] || {};
    if (ex.abs) { pushMatrixSync(activeK, { s: val }); }              // behåll frånvaro – siffror räknas ändå
    else { pushMatrixSync(activeK, { s: val, st: 'Arbete', abs: null }); }
    closeInlineNumpad();
}

function openNumpad(mode, defaultVal, title) {
    numpadTarget = mode;
    numpadValue = defaultVal > 0 ? String(defaultVal) : "";
    mainNumpadJustOpened = true;
    const np = document.getElementById('bottom-numpad-view');
    if(np) np.classList.remove('opacity-0', 'pointer-events-none');
    updateNumpadDisplay();
}

function closeNumpad() {
    numpadTarget = null;
    const np = document.getElementById('bottom-numpad-view');
    if(np) np.classList.add('opacity-0', 'pointer-events-none');
}

function updateNumpadDisplay() {
    const str = (numpadValue === "") ? "0 kr" : (Number(numpadValue).toLocaleString('sv-SE') + " kr");
    const dispEl = document.getElementById('numpad-display');
    if(dispEl) dispEl.innerText = str;
    if(numpadTarget === 'month') {
        const textEl = document.getElementById('month-sales-text');
        if(textEl) textEl.innerText = str;
    }
}

function numpadPress(key) {
    if (mainNumpadJustOpened) {
        if (key === 'clear') { numpadValue = ""; }
        else if (key === 'back') { numpadValue = numpadValue.slice(0, -1); }
        else { numpadValue = key; }
        mainNumpadJustOpened = false;
        updateNumpadDisplay();
        return;
    }
    if (key === 'clear') { numpadValue = ""; }
    else if (key === 'back') { numpadValue = numpadValue.slice(0, -1); }
    else { if (numpadValue.length < 8) numpadValue += key; }
    updateNumpadDisplay();
}

function numpadSave() {
    let val = Number(numpadValue) || 0;
    if (numpadTarget === 'month' && multiSelectKeys.size > 0) {
        multiSelectKeys.forEach(k => {
            const ex = db.d[k] || {};
            if (ex.abs) { pushMatrixSync(k, { s: val }); }            // behåll frånvaro – siffror räknas ändå
            else { pushMatrixSync(k, { s: val, st: 'Arbete', abs: null }); }
        });
        closeMonthEdit();
    }
    closeNumpad();
}

function closeFocusMode(force) { 
    currentFocusReason = null; 
    focusKeySet = null;
    document.body.classList.remove('focus-mode-active'); 
    document.querySelectorAll('.day-cell, .vp-cell').forEach(c => c.classList.remove('focus-highlight', 'active-focus'));
    const fl=document.getElementById('focus-info'); if(fl) fl.innerHTML='';
    if (viewMode === 'month') { renderCal(viewDate.getFullYear(), viewDate.getMonth() + 1); updateCalToolbar(); }
    updateDashboardView(); updateTopInfoBar(); 
}

function updateCalToolbar() {
    const bar = document.getElementById('cal-symbol-bar');
    const mText = document.getElementById('month-sales-text');
    const n = multiSelectKeys.size;
    if (bar) bar.classList.toggle('has-selection', n > 0);
    if (mText) {
        if (n === 1) { const o = db.d[Array.from(multiSelectKeys)[0]] || {}; mText.innerText = (o.s > 0 ? Number(o.s).toLocaleString('sv-SE') : '0') + ' kr'; }
        else if (n > 1) { mText.innerText = n + ' dagar'; }
        else { mText.innerText = '0 kr'; }
    }
    renderDayInfoBar();
}

// ============================================================
//  DAGINFO I BOTTENMENYN
//  Markerar du en dag i kalendern ska du slippa hoppa till dagskortet för att
//  se vad den innehåller. Så länge något är markerat byter navigeringen plats
//  med en textrad om markeringen; avmarkerar du kommer navigeringen tillbaka.
// ============================================================
function renderDayInfoBar(){
    const bar = document.getElementById('day-info-bar');
    if (!bar) return;
    const nycklar = Array.from(multiSelectKeys || []);
    // Bara i kalendervyn, och bara när något faktiskt är markerat.
    const visa = nycklar.length > 0 && viewMode === 'month'
                 && !document.body.classList.contains('focus-mode-active');
    document.body.classList.toggle('day-info-on', visa);
    if (!visa) return;

    const T = (id, txt, kl) => {
        const e = document.getElementById(id); if (!e) return;
        e.innerText = txt;
        e.className = e.className.split(' ').filter(c => !c.startsWith('is-')).join(' ');
        if (kl) e.classList.add(kl);
    };

    if (nycklar.length > 1){
        const summa = nycklar.reduce((s,k) => s + ((db.d[k]||{}).s || 0), 0);
        T('di-title', nycklar.length + ' dagar markerade');
        T('di-sub', 'Tryck för att avmarkera');
        T('di-val', summa > 0 ? lonKr(summa) : '—');
        T('di-meta', 'Totalt');
        return;
    }

    const k = nycklar[0];
    const o = db.d[k] || {}, q = db.q[k] || {};
    const p = k.split('-'); const d = new Date(+p[0], +p[1]-1, +p[2]);
    const dagar = ['Söndag','Måndag','Tisdag','Onsdag','Torsdag','Fredag','Lördag'];
    const man = ['jan','feb','mar','apr','maj','jun','jul','aug','sep','okt','nov','dec'];
    T('di-title', `${dagar[d.getDay()]} ${d.getDate()} ${man[d.getMonth()]}`);

    const tid = q.start && q.end ? `${q.start.substring(0,5)} — ${q.end.substring(0,5)}` : null;
    const state = getCellState(k);
    let rad;
    if (o.abs)                    rad = `${focusEmoji(o.abs)} ${o.abs}` + (o.abs_hours ? ` · ${String(o.abs_hours.toFixed(2)).replace('.00','')} tim` : ' · heldag');
    else if (state === 'ledig' ||
             state === 'unplanned') rad = 'Ledig';
    else if (isMeetingDay(k))     rad = tid ? `${tid} · Möte` : 'Möte';
    else                          rad = tid ? `${tid} · Arbetspass` : 'Arbetspass';
    T('di-sub', rad);

    const salt = o.s || 0, bas = dayTarget(k), boost = boostFor(k);
    T('di-val', salt > 0 ? lonKr(salt) : '—', salt > 0 && bas > 0 ? (salt >= bas ? 'is-klar' : 'is-under') : null);

    const niva = (boost > 0 && boostStep > 0) ? Math.round(boost/boostStep) : 0;
    if (bas > 0 && !isMeetingDay(k)){
        const klar = salt >= bas;
        T('di-meta', (klar ? '✓ mål ' : 'mål ') + lonKr(bas) + (niva ? ` · ⚡×${niva}` : ''), niva ? 'is-boost' : null);
    } else T('di-meta', niva ? `⚡×${niva}` : '—', niva ? 'is-boost' : null);
}
window.renderDayInfoBar = renderDayInfoBar;

function calApply(type) {
    if (!multiSelectKeys.size) { showToast('☝️', 'Markera dag(ar) i kalendern först'); return; }
    checkOverwriteFromPopup(type);
}



// "Försäljning"-knappen: hoppa till vald dag i dagsvyn (slider) där belopp m.m. kan ändras
function calToSales() {
    let k = null;
    if (multiSelectKeys && multiSelectKeys.size === 1) k = Array.from(multiSelectKeys)[0];
    else if (multiSelectKeys && multiSelectKeys.size > 1) { showToast('☝️', 'Välj en enstaka dag för att öppna dagsvyn', 2200); return; }
    else if (activeK) k = activeK;
    else k = getK(realToday);
    goToDayDash(k);
}
function goToDayDash(k) {
    if (multiSelectKeys) multiSelectKeys.clear();
    activeK = k;
    const p = k.split('-'); const d = new Date(+p[0], +p[1]-1, +p[2]);
    currentWeekStart = new Date(d); const sdo = currentWeekStart.getDay() || 7; currentWeekStart.setDate(currentWeekStart.getDate() - sdo + 1); currentWeekStart.setHours(0,0,0,0);
    viewDate = new Date(d); db.b = getBudgetForMonth(viewDate.getFullYear(), viewDate.getMonth() + 1);
    if (document.body.classList.contains('focus-mode-active') && typeof window.closeFocusMode === 'function') window.closeFocusMode(true);
    if (typeof window.closeActiveSheet === 'function') window.closeActiveSheet();
    setMode('dash');
    calculateTimeline(); renderWeekSlides(); updateDashboardView(); updateTopTitle(); updateTopInfoBar();
    setTimeout(() => { document.querySelectorAll('.vp-cell').forEach(c => c.classList.toggle('active-focus', c.dataset.key === k)); syncTodayBlue && syncTodayBlue(); }, 60);
}
window.calToSales = calToSales; window.goToDayDash = goToDayDash;

function closeMonthEdit() {
    multiSelectKeys.clear();
    document.querySelectorAll('.day-cell, .vp-cell').forEach(c => c.classList.remove('active-focus'));
    updateCalToolbar();
    updateTopInfoBar();
}

function openEvalModal() { 
    if (!activeK) return;
    const o = db.d[activeK] || {};
    
    if (o.eval) {
        evalState = typeof o.eval === 'string' ? JSON.parse(o.eval) : JSON.parse(JSON.stringify(o.eval));
        if(evalState.emoji) evalState = {}; 
    } else { evalState = {}; }
    
    renderEvalMetricsUI();
    const m = document.getElementById('eval-modal'); 
    if(m) { m.classList.remove('hidden'); setTimeout(() => m.classList.remove('opacity-0'), 10); } 
}

function closeEvalModal() { 
    const m = document.getElementById('eval-modal'); 
    if(m) { m.classList.add('opacity-0'); setTimeout(() => m.classList.add('hidden'), 300); } 
}

function setEvalScore(metricId, score) {
    evalState[metricId] = score;
    renderEvalMetricsUI();
}

function renderEvalMetricsUI() {
    const cont = document.getElementById('eval-metrics-container');
    if(!cont) return;
    const ord = ['Svag', 'Låg', 'Okej', 'Bra', 'Stark'];
    cont.innerHTML = evalMetrics.map(m => {
        const score = evalState[m.id] || 0;
        const knappar = [1,2,3,4,5].map(i => `<button type="button" class="${i === score ? 'on' : ''}" onclick="setEvalScore('${m.id}', ${i})" aria-label="${m.label} ${i} av 5">${i}</button>`).join('');
        return `<div class="sa-li ev-li"><span class="sa-t">${m.label}<small>${score ? ord[score-1] : 'inte satt'}</small></span><span class="sa-seg ev-seg">${knappar}</span></div>`;
    }).join('');
}

async function saveEvalModal() { 
    if (!activeK) return;
    if (!db.d[activeK]) db.d[activeK] = {s:0};
    db.d[activeK].eval = evalState;
    db.d[activeK].has_eval_saved = true;
    try { localStorage.setItem('sf_eval_obj_' + activeK, JSON.stringify(evalState)); } catch(e){}
    
    if (sb) {
        const merged = { date_key: activeK, status: db.d[activeK].st || 'Arbete', sales: db.d[activeK].s || 0, is_absent: db.d[activeK].abs || null, raw_reason: db.d[activeK].raw || null, fk_perc: db.d[activeK].fk_perc || null, abs_hours: db.d[activeK].abs_hours || null, eval_data: evalState };
        sb.from('sales_data').upsert(merged).then(({error}) => { if(error) console.warn("Supabase utvärdering fel:", error); });
    }
    closeEvalModal(); updateDashboardView();
}

function openSavedNotesModal() {
    const m = document.getElementById('saved-notes-modal');
    if (!m) return;
    try { renderNotes(); } catch (e) { console.warn('renderNotes', e); }
    if (typeof window.closeNotesModal === 'function') window.closeNotesModal();
    m.classList.remove('hidden');
    requestAnimationFrame(() => {
        m.classList.remove('opacity-0'); m.classList.add('opacity-100');
        if (m.children[0]) m.children[0].classList.remove('scale-95');
    });
    if (window.sfPushHist) window.sfPushHist();
}
window.openSavedNotesModal = openSavedNotesModal;

function closeSavedNotesModal() {
    const m = document.getElementById('saved-notes-modal');
    if(m) {
        m.classList.add('opacity-0');
        if(m.children[0]) m.children[0].classList.add('scale-95');
        setTimeout(() => {
            m.classList.add('hidden');
        }, 300);
    }
}

let currentEditId = null;

function openNotesModal() {
    const m = document.getElementById('notes-modal');
    if(m) { m.classList.remove('hidden'); m.classList.replace('opacity-0', 'opacity-100'); }
    try { renderNotes(); } catch(e){}
}

function closeNotesModal() {
    const modal = document.getElementById('notes-modal');
    if (modal) {
        modal.classList.replace('opacity-100', 'opacity-0');
        modal.classList.add('hidden');
        currentEditId = null;
        const submitBtn = document.getElementById('note-submit-btn');
        if(submitBtn) submitBtn.innerText = "Spara anteckning";
        ntStangForm();
        ['note-name', 'note-phone', 'note-order', 'note-text', 'note-due', 'note-prio'].forEach(id => {
            if(document.getElementById(id)) document.getElementById(id).value = '';
        });
    }
}

// ---- Anteckningar mot molnet ----
// Förut var molnet en återvändsgränd: nya anteckningar skickades upp, men
// ändringar, raderingar, datum och prio stannade på telefonen, och appen läste
// aldrig tillbaka det som låg i molnet. Ett telefonbyte tömde listan.
// Nu: telefonens lista är det du ser, varje ändring går upp via en kö som
// överlever att nätet är borta, och vid start slås molnet och telefonen ihop.
function lasNotes(){ try { return JSON.parse(localStorage.getItem('sf_notes_clean')) || []; } catch(e){ return []; } }
function sparaNotesLokalt(l){ try { localStorage.setItem('sf_notes_clean', JSON.stringify(l)); } catch(e){} }
function notesKo(){ try { return JSON.parse(localStorage.getItem('sf_notes_ko')) || {}; } catch(e){ return {}; } }   // id -> 'upp' | 'bort'
function sparaNotesKo(k){ try { localStorage.setItem('sf_notes_ko', JSON.stringify(k)); } catch(e){} }
function noteTillRad(n){ return { id: Number(n.id), customer_name: n.name || '', phone: n.phone || '', order_nr: n.order || '', note_text: n.text || '', due: n.due || null, prio: n.prio || null }; }
function radTillNote(r){ return { id: Number(r.id), name: r.customer_name || '', phone: r.phone || '', order: r.order_nr || '', text: r.note_text || '', due: r.due || '', prio: r.prio || '' }; }

function notesSkicka(id, typ){
    const nyckel = String(id);
    const ko = notesKo(); ko[nyckel] = typ; sparaNotesKo(ko);
    if (typeof sb === 'undefined' || !sb) return;
    // Kön töms bara när molnet bekräftat – och bara om inget nyare hunnit läggas i den.
    const klar = (svar) => { if (svar && svar.error) return; const k = notesKo(); if (k[nyckel] === typ) { delete k[nyckel]; sparaNotesKo(k); } };
    try {
        if (typ === 'bort') sb.from('notes').delete().eq('id', Number(id)).then(klar, () => {});
        else {
            const n = lasNotes().find(x => String(x.id) === nyckel);
            if (n) sb.from('notes').upsert(noteTillRad(n)).then(klar, () => {}); else klar({});
        }
    } catch(e){}
}

function synkaNotes(rader){
    if (!Array.isArray(rader)) return;
    const lokal = lasNotes();
    const ko = notesKo();
    let flyttad = false; try { flyttad = localStorage.getItem('sf_notes_v2') === '1'; } catch(e){}
    if (!flyttad){
        // Engångsflytt. Telefonens lista är det du sett hela tiden, så den är facit:
        // det som raderats här tidigare ligger fortfarande i molnet och ska bort,
        // och allt här ska upp med datum och prio. Är telefonen TOM raderas
        // ingenting – då är det en ny telefon, och listan hämtas från molnet.
        if (lokal.length > 0){
            const har = new Set(lokal.map(n => String(n.id)));
            rader.forEach(r => { if (!har.has(String(r.id))) ko[String(r.id)] = 'bort'; });
            lokal.forEach(n => { ko[String(n.id)] = 'upp'; });
        }
        try { localStorage.setItem('sf_notes_v2', '1'); } catch(e){}
    }
    // Molnet gäller, utom för det som fortfarande väntar i kön.
    const lokalMap = new Map(lokal.map(n => [String(n.id), n]));
    const ut = [], sett = new Set();
    rader.forEach(r => {
        const id = String(r.id); sett.add(id);
        if (ko[id] === 'bort') return;
        ut.push(ko[id] === 'upp' && lokalMap.has(id) ? lokalMap.get(id) : radTillNote(r));
    });
    // Finns bara på telefonen: hellre upp i molnet än bort.
    lokal.forEach(n => { const id = String(n.id); if (!sett.has(id) && ko[id] !== 'bort'){ ut.push(n); ko[id] = 'upp'; } });
    ut.sort((a, b) => Number(b.id) - Number(a.id));
    sparaNotesLokalt(ut);
    sparaNotesKo(ko);
    Object.keys(ko).forEach(id => notesSkicka(id, ko[id]));
    try { renderNotes(); } catch(e){}
}

// Anteckningarna kommer nu från molnet, och tabellen tar emot skrivningar från
// vem som helst med den publika nyckeln. Inget därifrån får tolkas som HTML.
function escHtml(v){ return String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }

function addNote() { 
    const nameEl = document.getElementById('note-name');
    const phoneEl = document.getElementById('note-phone');
    const orderEl = document.getElementById('note-order');
    const textEl = document.getElementById('note-text');
    const dueEl = document.getElementById('note-due');
    const prioEl = document.getElementById('note-prio');
    
    const name = nameEl ? nameEl.value.trim() : '';
    const phone = phoneEl ? phoneEl.value.trim() : '';
    const order = orderEl ? orderEl.value.trim() : '';
    const text = textEl ? textEl.value.trim() : '';
    const due = dueEl ? dueEl.value : '';
    const prio = prioEl ? prioEl.value : '';
    
    if(!text && !name) return; 

    let cleanNotes = [];
    try { cleanNotes = JSON.parse(localStorage.getItem('sf_notes_clean')) || []; } catch(e){}

    let sparadId;
    if (currentEditId) {
        const index = cleanNotes.findIndex(n => n.id === currentEditId);
        if (index !== -1) { cleanNotes[index] = { ...cleanNotes[index], name, phone, order, text, due, prio }; sparadId = currentEditId; }
        currentEditId = null;
        document.getElementById('note-submit-btn').innerText = "SPARA ANTECKNING";
    } else {
        const newNote = { id: Date.now(), name, phone, order, text, due, prio };
        cleanNotes.unshift(newNote);
        sparadId = newNote.id;
    }
    
    sparaNotesLokalt(cleanNotes);
    if (sparadId) notesSkicka(sparadId, 'upp');   // förut gick bara NYA anteckningar upp, och utan datum/prio
    
    if(nameEl) nameEl.value = ''; if(phoneEl) phoneEl.value = ''; if(orderEl) orderEl.value = ''; 
    if(textEl) textEl.value = ''; if(dueEl) dueEl.value = ''; if(prioEl) prioEl.value = ''; 
    
    ntStangForm(); renderNotes();
    showToast('✓', 'Anteckningen sparad', 1500);
}

function editNote(id) {
    let cleanNotes = [];
    try { cleanNotes = JSON.parse(localStorage.getItem('sf_notes_clean')) || []; } catch(e){}
    const note = cleanNotes.find(n => n.id === id);
    if(!note) return;

    document.getElementById('note-name').value = note.name || '';
    document.getElementById('note-phone').value = note.phone || '';
    document.getElementById('note-order').value = note.order || '';
    document.getElementById('note-text').value = note.text || '';
    document.getElementById('note-due').value = note.due || '';
    document.getElementById('note-prio').value = note.prio || '';

    currentEditId = id;
    document.getElementById('note-submit-btn').innerText = "Spara ändringar";
    ntOppnaForm(true);
}

function deleteNote(id) {
    if(!confirm("Vill du verkligen radera denna anteckning?")) return;
    let cleanNotes = [];
    try { cleanNotes = JSON.parse(localStorage.getItem('sf_notes_clean')) || []; } catch(e){}
    cleanNotes = cleanNotes.filter(n => n.id !== id);
    sparaNotesLokalt(cleanNotes);
    notesSkicka(id, 'bort');   // förut låg raden kvar i molnet för alltid
    if (currentEditId === id) { currentEditId = null; ntStangForm(); }
    renderNotes();
}

// Anteckningslistan är huvudvyn: sök, filter, och kort per kund.
let ntQ = '', ntF = 'alla';
function ntDagarKvar(due){ if (!due) return null; const d = new Date(due + 'T00:00:00'); return Math.round((d - realToday) / 86400000); }
function renderNotes() { 
    const c = document.getElementById('notes-list-container'); 
    if(!c) return;
    localStorage.removeItem('sf_notes');
    let alla = [];
    try { alla = JSON.parse(localStorage.getItem('sf_notes_clean')) || []; } catch(e){}
    checkUrgentNotes(alla);
    const cnt = document.getElementById('nt-count');
    if (cnt) cnt.innerText = alla.length ? `${alla.length} ${alla.length === 1 ? 'anteckning' : 'anteckningar'}` : 'Kunder & uppgifter';
    const q = ntQ.trim().toLowerCase();
    let lista = alla.filter(n => !q || [n.name, n.phone, n.order, n.text].some(v => String(v || '').toLowerCase().includes(q)));
    if (ntF === 'prio') lista = lista.filter(n => n.prio === '1');
    if (ntF === 'snart') lista = lista.filter(n => { const d = ntDagarKvar(n.due); return d !== null && d <= 7; });
    lista.sort((a, b) => (a.prio ? +a.prio : 9) - (b.prio ? +b.prio : 9) || (ntDagarKvar(a.due) ?? 999) - (ntDagarKvar(b.due) ?? 999) || Number(b.id) - Number(a.id));
    if (!lista.length) {
        c.innerHTML = alla.length
            ? `<div class="nt-tom"><b>Inget matchar</b><span>Prova en annan sökning eller ett annat filter.</span></div>`
            : `<div class="nt-tom"><b>Inga anteckningar än</b><span>Tryck ＋ Ny för att spara en kund, eller skanna en lapp med kameran.</span></div>`;
        return;
    }
    // en grupp med en rad per kund: initialer, namn, första raden av texten, förfallodatum
    c.innerHTML = `<div class="sa-grp">${lista.map(n => {
        const d = ntDagarKvar(n.due), sen = d !== null && d < 0;
        const namn = n.name || 'Utan namn';
        const init = namn.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase() || '?';
        const chip = d === null ? '' : `<span class="sa-chip ${sen ? 'bad' : d <= 7 ? 'am' : ''}">${sen ? Math.abs(d) + ' d sen' : d === 0 ? 'idag' : d === 1 ? 'imorgon' : 'om ' + d + ' d'}</span>`;
        const sub = n.text || [n.phone, n.order].filter(Boolean).join(' · ');
        return `<button type="button" class="sa-li nt-rad" onclick="editNote(${Number(n.id)})"><span class="sa-av${sen || n.prio === '1' ? ' bad' : ''}">${escHtml(init)}</span><span class="sa-t">${escHtml(namn)}${sub ? `<small>${escHtml(sub)}</small>` : ''}</span>${chip}</button>`;
    }).join('')}</div>`;
}
function ntSok(v){ ntQ = v || ''; renderNotes(); }
function ntFilter(f){ ntF = f; document.querySelectorAll('#nt-filter button').forEach(b => b.classList.toggle('is-on', b.getAttribute('data-f') === f)); renderNotes(); }
function ntPrio(p){ const s = document.getElementById('note-prio'); if (s) s.value = s.value === p ? '' : p; ntPrioRita(); }
function ntPrioRita(){ const v = (document.getElementById('note-prio') || {}).value || ''; document.querySelectorAll('#nt-prio button').forEach(b => b.classList.toggle('is-on', b.getAttribute('data-p') === v)); }
function ntDueRita(){ const v = (document.getElementById('note-due') || {}).value; const t = document.getElementById('nt-due-txt'); if (t) { if (v) { const d = new Date(v + 'T00:00:00'); t.innerText = `${d.getDate()} ${UI_MAN[d.getMonth()].slice(0,3)}`; } else t.innerText = 'Förfaller'; } const l = t && t.parentNode; if (l) l.classList.toggle('has', !!v); }
function ntOppnaForm(andra){
    const f = document.getElementById('nt-form'); if (!f) return;
    const m = document.getElementById('notes-modal'); if (m && m.classList.contains('hidden')) openNotesModal();
    const t = document.getElementById('nt-form-title'); if (t) t.innerText = andra ? 'Ändra anteckning' : 'Ny anteckning';
    const tb = document.getElementById('nt-ta-bort'); if (tb) tb.hidden = !andra;
    ntPrioRita(); ntDueRita(); f.classList.add('open');
}
function ntStangForm(){ const f = document.getElementById('nt-form'); if (f) f.classList.remove('open'); }
function ntNy(){
    currentEditId = null;
    ['note-name','note-phone','note-order','note-text','note-due','note-prio'].forEach(id => { const e = document.getElementById(id); if (e) e.value = ''; });
    const b = document.getElementById('note-submit-btn'); if (b) b.innerText = 'Spara anteckning';
    ntOppnaForm(false);
}
Object.assign(window, { ntSok, ntFilter, ntPrio, ntDueRita, ntOppnaForm, ntStangForm, ntNy });

function checkUrgentNotes(notes) {
    const penBtn = document.querySelector('[onclick="openNotesModal()"]') || document.getElementById('btn-notes');
    if(!penBtn) return;

    let hasUrgent = false;
    const today = new Date();
    today.setHours(0,0,0,0);

    for (let n of notes) {
        if (n.prio === '1' && n.due) {
            const dueDate = new Date(n.due);
            const diffDays = Math.ceil((dueDate.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
            if (diffDays <= 7 && diffDays >= -30) { hasUrgent = true; break; }
        }
    }

    if (hasUrgent) { penBtn.classList.add('urgent-note-blink'); } else { penBtn.classList.remove('urgent-note-blink'); }
}

function toggleSummaryView() {
    const stats = document.getElementById('summary-stats-view');
    const insights = document.getElementById('summary-insights-view');
    const title = document.getElementById('summary-modal-title');
    if (currentSummaryView === 'stats') {
        stats.classList.add('hidden'); insights.classList.remove('hidden'); currentSummaryView = 'insights'; title.innerText = "Insikter";
    } else {
        insights.classList.add('hidden'); stats.classList.remove('hidden'); currentSummaryView = 'stats'; title.innerText = "Sammanfattning";
    }
}

function calculateSummaryStats() {
    const cy = viewDate.getFullYear(); const cm = viewDate.getMonth() + 1; const daysM = new Date(cy, cm, 0).getDate();
    let wDays = 0, aDays = 0, bestS = 0, bestD = "--", worstS = Infinity, worstD = "--";
    let streak = 0, maxStreak = 0; let absCounts = {};
    let f_work = [], f_abs = [], f_green = [], f_boost = [], f_reasons = {}, f_bestKey = null, f_worstKey = null, weekKeyMap = {};
    let totalEvals = 0;
    let goodScores = { flow: 0, energy: 0, engagement: 0, closing: 0, upsell: 0 }; let goodCount = { flow: 0, energy: 0, engagement: 0, closing: 0, upsell: 0 };
    let badScores = { flow: 0, energy: 0, engagement: 0, closing: 0, upsell: 0 }; let badCount = { flow: 0, energy: 0, engagement: 0, closing: 0, upsell: 0 };
    
    for (let d=1; d<=daysM; d++) {
        const k = `${cy}-${cm}-${d}`; const o = db.d[k] || {s:0}; const tgt = dayTarget(k); const qData = db.q[k] || {};
        
        if ((o.s > 0) || (qData.start && !o.abs && o.st !== 'Ledig' && o.st !== 'Semester')) { wDays++; f_work.push(k); }
        // Samma definition av frånvaro som getMonthAbsenceBreakdown() och lönen använder.
        // 'Ledig' skrivs till o.abs av handleDashAction/checkOverwriteFromPopup men är
        // ingen frånvaro – utan filtret räknades lediga dagar in här men inte i Frånvaro-vyn.
        const isAbs = !!(o.abs && ABS_TYPES.some(a => o.abs.includes(a)));
        if (isAbs && !o.abs.includes('Semester') && o.abs !== 'Åtgärd krävs') { aDays++; let baseAbs = o.abs.split(' ')[0]; absCounts[baseAbs] = (absCounts[baseAbs] || 0) + 1; }
        if (isAbs && o.abs !== 'Åtgärd krävs') { f_abs.push(k); const full = o.abs; (f_reasons[full] = f_reasons[full] || []).push(k); }
        
        if (o.s > 0) {
            if (o.s > bestS) { bestS = o.s; bestD = `${d}/${cm}`; f_bestKey = k; }
            if (o.s < worstS) { worstS = o.s; worstD = `${d}/${cm}`; f_worstKey = k; }
        }
        
        if (tgt > 0 && o.s >= tgt) { streak++; if (streak > maxStreak) maxStreak = streak; f_green.push(k); } else if (tgt > 0 && o.s < tgt && !o.abs) { streak = 0; }
        if (boostFor(k) > 0) f_boost.push(k);        // dagar du själv höjde ribban

        if (o.eval) {
            totalEvals++; let ev = typeof o.eval === 'string' ? JSON.parse(o.eval) : o.eval;
            let isGood = tgt > 0 && o.s >= tgt; let isBad = tgt > 0 && o.s < tgt;
            evalMetrics.forEach(m => {
                let score = ev[m.id];
                if (score) {
                    if (isGood) { goodScores[m.id] += score; goodCount[m.id]++; }
                    if (isBad) { badScores[m.id] += score; badCount[m.id]++; }
                }
            });
        }
    }
    
    document.getElementById('sum-workdays').innerText = wDays; document.getElementById('sum-absdays').innerText = aDays;
    
    if (bestS > 0) { document.getElementById('sum-bestday-val').innerText = (bestS/1000).toFixed(1).replace(".", ",") + "k"; document.getElementById('sum-bestday-lbl').innerText = bestD; } else { document.getElementById('sum-bestday-val').innerText = "0k"; document.getElementById('sum-bestday-lbl').innerText = "--"; }
    if (worstS !== Infinity) { document.getElementById('sum-worstday-val').innerText = (worstS/1000).toFixed(1).replace(".", ",") + "k"; document.getElementById('sum-worstday-lbl').innerText = worstD; } else { document.getElementById('sum-worstday-val').innerText = "0k"; document.getElementById('sum-worstday-lbl').innerText = "--"; }
    
    document.getElementById('sum-streak').innerText = maxStreak;

    // Boost: dagar du höjde ribban själv, och hur mycket du sålt ÖVER basmålet.
    const bs = boostStats(cy, cm);
    const bRow = document.getElementById('sum-boost-row');
    if (bRow) {
        if (bs.dagar > 0 || bs.over > 0) {
            bRow.classList.remove('hidden');
            document.getElementById('sum-boost-val').innerText = bs.klarade + " / " + bs.dagar;
            document.getElementById('sum-boost-sub').innerText = bs.over > 0
                ? `${lonKr(Math.round(bs.over))} över målet`
                : 'klarade av satta';
            // Raden visas även när du bara sålt över målet utan att ha boostat.
            // Då finns inga dagar att markera, så lova det inte heller.
            const bHint = document.getElementById('sum-boost-hint');
            if (bHint) bHint.innerText = bs.dagar > 0 ? 'tryck för att markera' : 'inga boostade dagar';
            bRow.classList.toggle('sum-clickable', bs.dagar > 0);
        } else bRow.classList.add('hidden');
    }
    
    let weeklySalesMap = {};
    for (let d=1; d<=daysM; d++) {
        const k = `${cy}-${cm}-${d}`;
        const sales = db.d[k]?.s || 0;
        if (sales > 0) {
            let dObj = new Date(cy, cm-1, d);
            dObj = new Date(Date.UTC(dObj.getFullYear(), dObj.getMonth(), dObj.getDate()));
            let dayNum = dObj.getUTCDay() || 7; 
            dObj.setUTCDate(dObj.getUTCDate() + 4 - dayNum);
            let yearStart = new Date(Date.UTC(dObj.getUTCFullYear(),0,1));
            let weekNo = Math.ceil((((dObj - yearStart) / 86400000) + 1)/7);
            let weekKey = dObj.getUTCFullYear() + '-W' + weekNo;

            if (!weeklySalesMap[weekKey]) weeklySalesMap[weekKey] = 0;
            weeklySalesMap[weekKey] += sales;
            (weekKeyMap[weekKey] = weekKeyMap[weekKey] || []).push(k);
        }
    }

    let bestWk = 0; let bestWkLbl = "--"; let bestWkKey = null;
    for (const [wKey, wSum] of Object.entries(weeklySalesMap)) {
        if (wSum > bestWk) {
            bestWk = wSum;
            bestWkLbl = "vecka " + wKey.split('-W')[1];
            bestWkKey = wKey;
        }
    }
    document.getElementById('sum-bestweek-val').innerText = (bestWk/1000).toFixed(1).replace(".", ",") + "k"; document.getElementById('sum-bestweek-lbl').innerText = bestWkLbl;

    // Spara nyckelmängder för sammanfattningens fokusåtgärder
    summaryFocus = {
        work: f_work, abs: f_abs, green: f_green, boost: f_boost, reasons: f_reasons,
        best: f_bestKey ? [f_bestKey] : [], worst: f_worstKey ? [f_worstKey] : [],
        week: bestWkKey ? (weekKeyMap[bestWkKey] || []) : []
    };
    
    const absDetails = document.getElementById('sum-abs-details'); const absList = document.getElementById('sum-abs-list');
    if (Object.keys(f_reasons).length > 0) {
        absDetails.classList.remove('hidden'); let h = "";
        for (let a in f_reasons) {
            const cnt = f_reasons[a].length;
            const fg = /^VAB/i.test(a) ? '#d39b1f' : /^För/i.test(a) ? '#7c5ce0' : /^Sjuk/i.test(a) ? '#d8513f' : /^Semester/i.test(a) ? '#1f9d63' : '#8a93a3';
            h += `<button type="button" onclick="focusFromSummary('reason','${a.replace(/'/g,"\\'")}')" class="sa-li"><span class="sum-dot" style="background:${fg}"></span><span class="sa-t">${escHtml(a)}</span><span class="sa-v">${cnt} ${cnt === 1 ? 'dag' : 'dagar'}</span><span class="sa-chev material-symbols-rounded">chevron_right</span></button>`;
        }
        absList.innerHTML = h;
    } else { absDetails.classList.add('hidden'); }

    const insightCont = document.getElementById('insight-container');
    if (totalEvals === 0) {
        insightCont.innerHTML = `<div class="sa-grp"><div class="sa-li"><span class="sa-ic"><span class="material-symbols-rounded">lightbulb</span></span><span class="sa-t">Inga utvärderingar den här månaden<small>Utvärdera pass under Registrera → Verktyg</small></span></div></div>`;
    } else {
        const rader = (sum, cnt) => evalMetrics.filter(m => cnt[m.id] > 0).map(m => `<div class="sa-li"><span class="sa-t">${escHtml(m.label)}</span><span class="sa-v">${(sum[m.id] / cnt[m.id]).toFixed(1).replace('.', ',')}</span></div>`).join('');
        const g = rader(goodScores, goodCount), b = rader(badScores, badCount);
        insightCont.innerHTML = `<p class="sa-not" style="margin:0 6px 4px">Dina mönster från ${totalEvals} utvärderade pass</p>`
            + (g ? `<p class="sa-lbl ok">När du nått målet</p><div class="sa-grp utan-ic">${g}</div>` : '')
            + (b ? `<p class="sa-lbl bad">När du missat målet</p><div class="sa-grp utan-ic">${b}</div>` : '');
    }
}

function openSummaryModal(mode) { 
    calculateSummaryStats(); currentSummaryView = 'stats';
    document.getElementById('summary-stats-view').classList.remove('hidden'); document.getElementById('summary-insights-view').classList.add('hidden'); document.getElementById('summary-modal-title').innerText = "Sammanfattning";
    const m = document.getElementById('summary-modal'); if(m) { m.classList.remove('hidden'); setTimeout(() => m.classList.remove('opacity-0'), 10); } 
}

function closeSummaryModal() { const m = document.getElementById('summary-modal'); if(m) { m.classList.add('opacity-0'); setTimeout(() => m.classList.add('hidden'), 300); } }

function selectChild(name) { 
    closeChildModal();
    let absStr = pendingAbsenceType; if (absStr === 'VAB' || absStr === 'Föräldraledig') absStr += ' ' + name;
    if (pendingAbsenceSource === 'dash' && activeK) { pushMatrixSync(activeK, { abs: absStr, st: 'Arbete' }); } 
    else if (pendingAbsenceSource === 'month' && multiSelectKeys.size > 0) { multiSelectKeys.forEach(k => pushMatrixSync(k, { abs: absStr, st: 'Arbete' })); closeMonthEdit(); }
}
function closeChildModal() { const m = document.getElementById('child-select-modal'); if(m) m.classList.add('hidden'); }
function triggerChildSelection(type, source) { 
    pendingAbsenceType = type; pendingAbsenceSource = source;
    const m = document.getElementById('child-select-modal'); if(m) { document.getElementById('child-modal-title').innerText = type + ' GÄLLER VEM?'; m.classList.remove('hidden'); setTimeout(() => m.classList.remove('opacity-0'), 10); } 
}

function openBudgetModal() {
    const ver = document.getElementById('app-version'); if (ver) ver.innerText = 'SalesFlow ' + APP_VERSION;
    const fa = document.getElementById('focus-auto'); if (fa) fa.checked = focusAuto;
    const bs = document.getElementById('boost-step'); if (bs) bs.value = boostStep;
    const vn = document.getElementById('vecko-notis'); if (vn) { vn.checked = veckoNotisPa; const rad = vn.closest('label'); if (rad) rad.style.display = appNotiser() ? '' : 'none'; }
    const pn = document.getElementById('pass-notis'); if (pn) { pn.checked = passNotisPa; const rad = pn.closest('label'); if (rad) rad.style.display = appNotiser() ? '' : 'none'; }
    const bh = document.getElementById('boost-step-hint'); if (bh) bh.innerText = `Ett tryck lägger på ${lonKr(boostStep)}.`;
    stVisa('main');
    try { const m0 = document.getElementById('budget-modal'); [m0, m0 && m0.querySelector('.md-dialog')].forEach(e => { if (e) { e.scrollTop = 0; } }); } catch(e){}
    renderBudgetChoices();
    if (window.ckTemaRita) window.ckTemaRita();
    const m = document.getElementById('budget-modal'); if(m) m.classList.remove('hidden');
}
document.addEventListener('focusin', () => { const m = document.getElementById('budget-modal'); if (!m || m.classList.contains('hidden')) return; const d = m.querySelector('.md-dialog'); requestAnimationFrame(() => { m.scrollTop = 0; if (d) d.scrollTop = 0; }); });
document.addEventListener('scroll', e => { const t = e.target; if (t && t.id === 'budget-modal' || (t && t.classList && t.classList.contains('sa') && t.closest('#budget-modal'))) t.scrollTop = 0; }, true);
function stVisa(vy){
    const d = document.querySelector('#budget-modal .sa'); if (!d) return;
    d.querySelectorAll('.sa-pane').forEach(p => { p.hidden = p.dataset.pane !== vy; });
    d.classList.toggle('sa-sub', vy !== 'main');
    const t = document.getElementById('sa-titel'); if (t) t.innerText = vy === 'main' ? 'Inställningar' : 'Bonus';
}
window.stVisa = stVisa;
function closeBudgetModal() { const m = document.getElementById('budget-modal'); if(m) m.classList.add('hidden'); }
function closeNoteConfirmModal() { const m = document.getElementById('note-confirm-modal'); if(m) m.classList.add('hidden'); }

function checkOverwriteFromPopup(type) { 
    if (type === 'VAB' || type === 'Föräldraledig') { triggerChildSelection(type, 'month'); return; }
    if (type === 'delete') { multiSelectKeys.forEach(k => pushMatrixSync(k, { abs: null, st: 'Arbete' })); closeMonthEdit(); return; }
    multiSelectKeys.forEach(k => pushMatrixSync(k, { abs: type === 'Arbete' ? null : type, st: type })); closeMonthEdit(); 
}

function handleDashAction(type) { 
    if(!activeK) return;
    if (type === 'VAB' || type === 'Föräldraledig') { triggerChildSelection(type, 'dash'); return; }
    pushMatrixSync(activeK, { abs: type === 'Arbete' ? null : type, st: type }); 
}

function hideConfirm() { const box = document.getElementById('confirm-box'); if(box) box.style.display = 'none'; }






// Robust svep: en dokument-lyssnare som avgör kontext via vilket element som rördes
document.addEventListener('touchstart', function(e){ touchStartX = e.changedTouches[0].screenX; touchStartY = e.changedTouches[0].screenY; }, { passive: true });
document.addEventListener('touchend', function(e){
    const dx = e.changedTouches[0].screenX - touchStartX;
    const dy = e.changedTouches[0].screenY - touchStartY;
    if (Math.abs(dx) <= Math.abs(dy) || Math.abs(dx) < 40) return;   // endast tydliga horisontella svep
    const dir = dx > 0 ? -1 : 1;
    const t = e.target;
    // focus-mode-on = helskärmsläget, focus-mode-active = dagfokus i kalendern.
    if (document.body.classList.contains('focus-mode-on') ||
        document.body.classList.contains('focus-mode-active')) return;
    // Lön: svep var som helst på lönevyn → byt månad
    const lonSheet = document.getElementById('sheet-lon');
    if (lonSheet && lonSheet.classList.contains('is-open') && t.closest('#sheet-lon')) { if (typeof lonNavMonth === 'function') lonNavMonth(dir); return; }
    if (viewMode === 'month' && t.closest('#sheet-month')) { navCal(dir); return; }
    if (viewMode === 'absence' && t.closest('#sheet-absence')) { navCal(dir); return; }
    if (viewMode === 'dash') {
        if (t.closest('#slide-curr')) { navCal(dir); return; }        // slider → byt vecka
        if (t.closest('#dash-inner-card')) { navDay(dir); return; }    // dagskort → byt dag
    }
}, { passive: true });

const infoBar = document.getElementById('top-info-bar');
if (infoBar) {
    infoBar.addEventListener('click', () => {
        if (viewMode !== 'dash' && !multiSelectKeys.size) return;
        let cDate = new Date(realToday);
        for(let i=0; i<30; i++) {
            const k = getK(cDate); const qData = db.q[k] || {}; const state = getCellState(k);
            if (qData.start && state !== 'absent' && state !== 'ledig' && state !== 'semester') {
                if(!activeK) { goToDayFromMonth(k); }
                break;
            }
            cDate.setDate(cDate.getDate() + 1);
        }
    });
}

document.addEventListener('click', (e) => { 
    const mMenu = document.getElementById('month-edit-menu'); 
    if (mMenu && !mMenu.classList.contains('hidden') && !e.target.closest('#month-edit-menu') && !e.target.closest('.day-cell') && !e.target.closest('.vp-cell') && !e.target.closest('#bottom-numpad-view') && !e.target.closest('#top-info-bar')) { 
        multiSelectKeys.clear(); 
        document.querySelectorAll('.day-cell, .vp-cell').forEach(c => c.classList.remove('active-focus')); 
        closeMonthEdit(); 
        updateTopInfoBar(); 
    } 
});

// Fokuslägets knappar kopplas FÖRE init(). Låg anropet sist i init() blev de
// aldrig kopplade om datahämtningen hängde sig – och då satt man fast i en
// vy där ingenting svarade. fmBound-spärren gör anropet ofarligt att upprepa.
window.addEventListener('DOMContentLoaded', () => { bindFocusMode(); init(); });

if ("serviceWorker" in navigator) { navigator.serviceWorker.register("sw.js").catch(e => {}); }

// ============================================================
//  GRÄNSSNITT 2026 — STARTSIDAN: DAG ELLER MÅNAD
//  Mätaren överst visar antingen månaden (mot månadsmålet, med bonusnivåerna)
//  eller en dag (mot dagsmålet, med boosten). Under veckoraden ligger en
//  arbetsyta som byter innehåll med läget. Alla siffror kommer från samma
//  funktioner som förut: dayTarget, boostFor, malVy, getBudgetForMonth.
// ============================================================
let hemLage = 'manad';
try { hemLage = localStorage.getItem('sf_hemlage') === 'dag' ? 'dag' : 'manad'; } catch(e){}
const UI_MAN = ['januari','februari','mars','april','maj','juni','juli','augusti','september','oktober','november','december'];
const UI_DAG = ['Söndag','Måndag','Tisdag','Onsdag','Torsdag','Fredag','Lördag'];
const uiK = n => (Math.round(n / 100) / 10).toLocaleString('sv-SE', { minimumFractionDigits: 1, maximumFractionDigits: 1 }) + 'k';
const uiKr = n => Math.round(n).toLocaleString('sv-SE') + ' kr';
const uiEsc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c]));
function uiDatum(k){ const p = k.split('-'); return new Date(+p[0], +p[1]-1, +p[2]); }
function hemDag(){ return activeK || getK(realToday); }

function setHemLage(l){
    hemLage = l === 'dag' ? 'dag' : 'manad';
    try { localStorage.setItem('sf_hemlage', hemLage); } catch(e){}
    updateDash();               // återställer månadsmätaren innan dagläget skriver över
    ritaHem();
}
window.setHemLage = setHemLage;

// Passets tider för en dag, i minuter från midnatt.
function uiPass(k){
    const q = db.q[k] || {};
    if (!q.start) return null;
    const t = s => { const p = String(s).split(':'); return (+p[0]) * 60 + (+p[1] || 0); };
    const a = t(q.start), b = q.end ? t(q.end) : 19 * 60;
    return { a, b, start: q.start.slice(0,5), slut: (q.end || '19:00').slice(0,5) };
}
function uiTidKvar(k){
    const p = uiPass(k); if (!p) return null;
    const d = uiDatum(k), nu = new Date();
    if (d.getTime() !== realToday.getTime()) return d > realToday ? (p.b - p.a) : 0;
    const m = nu.getHours() * 60 + nu.getMinutes();
    return Math.max(0, p.b - Math.max(m, p.a));
}

function ritaHem(){
    document.querySelectorAll('.hl-seg button').forEach(b => b.classList.toggle('is-on', b.getAttribute('data-hl') === hemLage));
    document.body.classList.toggle('hl-dag', hemLage === 'dag');
    const dagStats = document.getElementById('ck-stats-dag'), manStats = document.querySelector('.ck-stats-man');
    if (dagStats) dagStats.hidden = hemLage !== 'dag';
    if (manStats) manStats.hidden = hemLage === 'dag';
    if (hemLage === 'dag') ritaHemMatareDag();
    ritaArbetsyta();
}
window.ritaHem = ritaHem;

function ritaHemMatareDag(){
    const k = hemDag(), d = uiDatum(k), vy = malVy(k);
    const set = (id, t) => { const e = document.getElementById(id); if (e) e.innerText = t; };
    const lbl = document.getElementById('top-month-lbl');
    if (lbl) lbl.innerText = `${UI_DAG[d.getDay()].toUpperCase()} ${d.getDate()} ${UI_MAN[d.getMonth()].toUpperCase()}`;
    const rp = document.getElementById('d-relief-toggle'); if (rp) rp.classList.add('hidden');
    const skala = vy.bas > 0 ? vy.bas + (vy.boost || 0) : 0;
    const f = skala > 0 ? Math.min(1, vy.salt / skala) : 0;
    set('h-main-val', uiK(vy.salt));
    const of = document.querySelector('.ck-of');
    if (of) of.classList.toggle('is-tom', !(vy.bas > 0));
    set('d-budget-val', vy.bas > 0 ? uiKr(vy.bas) : '');
    set('h-perc-val', vy.bas > 0 ? Math.round(vy.salt / vy.bas * 100) + '%' : '');
    const st = document.getElementById('d-status');
    if (st) {
        const txt = !(vy.bas > 0) ? (vy.salt > 0 ? 'REGISTRERAT' : 'INGET MÅL') : vy.lage === 'jagar' ? 'JAGAR' : vy.lage === 'boost' ? 'BOOST' : 'KLART';
        st.innerText = txt;
        st.style.color = vy.lage === 'jagar' ? 'var(--ck-cy)' : vy.lage === 'boost' ? 'var(--ck-am)' : 'var(--ck-ok)';
    }
    set('g-max-lbl', skala > 0 ? Math.round(skala / 1000) : '');
    const c = document.getElementById('h-circle-prog');
    if (c) {
        c.style.strokeDashoffset = 326.7 - f * 326.7 * 0.75;
        const klar = vy.bas > 0 && vy.salt >= vy.bas;
        c.style.stroke = klar ? 'var(--pos)' : 'var(--ck-cy)';
    }
    // streck vid dagsmålet när en boost ligger ovanpå
    const g = document.getElementById('g-tiers');
    if (g) {
        let h = '';
        if (vy.boost > 0 && skala > 0) {
            const a = (135 + 270 * (vy.bas / skala)) * Math.PI / 180;
            h = `<line class="g-tier" x1="${(65 + 47 * Math.cos(a)).toFixed(2)}" y1="${(65 + 47 * Math.sin(a)).toFixed(2)}" x2="${(65 + 57 * Math.cos(a)).toFixed(2)}" y2="${(65 + 57 * Math.sin(a)).toFixed(2)}"/>`;
        }
        g.innerHTML = h;
    }
    const tl = document.getElementById('g-tier-lbl');
    if (tl) tl.innerHTML = vy.bas > 0
        ? `<span class="in">Dagsmål <b>${uiK(vy.bas)}</b></span>` + (vy.boost > 0 ? `<span class="in">Boost <b>+${uiK(vy.boost)}</b></span>` : '')
        : `<span>Ingen budget den här dagen</span>`;
    // de fyra raderna för dagen
    const tid = uiTidKvar(k), kvar = Math.max(0, vy.bas - vy.salt);
    set('hd-mal', vy.bas > 0 ? uiK(vy.bas) : '—');
    set('hd-mal-s', vy.boost > 0 ? `+${uiK(vy.boost)} boost` : (dashRelief ? 'lättat' : 'ordinarie'));
    set('hd-kvar', vy.bas > 0 ? (kvar > 0 ? uiK(kvar) : '✓') : '—');
    set('hd-kvar-s', vy.bas > 0 && kvar <= 0 ? `+${uiK(vy.salt - vy.bas)} över` : 'till dagsmålet');
    set('hd-tim', tid && kvar > 0 ? Math.round(kvar / (tid / 60)).toLocaleString('sv-SE') : '—');
    set('hd-tid', tid == null ? '—' : tid >= 60 ? `${Math.floor(tid / 60)} h ${String(tid % 60).padStart(2,'0')}` : `${tid} min`);
    const p = uiPass(k); set('hd-tid-s', p ? `${p.start}–${p.slut}` : 'inget pass');
}

// ------------------------------------------------------------
//  ARBETSYTAN under veckoraden
// ------------------------------------------------------------
function ritaArbetsyta(){
    const ws = document.getElementById('ws'); if (!ws) return;
    ws.innerHTML = hemLage === 'dag' ? arbetsytaDag() : arbetsytaManad();
}

const UI_STATUS = [
    { t: 'Arbete', i: 'work' }, { t: 'Ledig', i: 'weekend' }, { t: 'Semester', i: 'beach_access' },
    { t: 'Sjuk', i: 'sick' }, { t: 'VAB', i: 'child_care' }, { t: 'Föräldraledig', i: 'stroller', n: 'Föräldraledig' }
];
function arbetsytaDag(){
    const k = hemDag(), d = uiDatum(k), o = db.d[k] || {}, p = uiPass(k), vy = malVy(k);
    const arIdag = d.getTime() === realToday.getTime();
    // tidslinjen
    let tl = '';
    if (p) {
        const nu = new Date(), m = nu.getHours() * 60 + nu.getMinutes();
        const f = arIdag ? Math.max(0, Math.min(1, (m - p.a) / (p.b - p.a))) : (d < realToday ? 1 : 0);
        tl = `<div class="ws-tl"><div class="ws-tl-bar"><i style="width:${(f*100).toFixed(1)}%"></i>${arIdag && f > 0 && f < 1 ? `<em style="left:${(f*100).toFixed(1)}%"></em>` : ''}</div>
              <div class="ws-tl-lab"><span>${p.start}</span><span>${arIdag && f > 0 && f < 1 ? 'nu ' + String(nu.getHours()).padStart(2,'0') + ':' + String(nu.getMinutes()).padStart(2,'0') : ((p.b - p.a) / 60).toFixed(1).replace('.', ',') + ' h'}</span><span>${p.slut}</span></div></div>`;
    } else {
        tl = `<div class="ws-tl ws-tl-tom">Inget pass i schemat</div>`;
    }
    const aktiv = o.abs ? (o.abs.split(' ')[0]) : (o.st === 'Ledig' ? 'Ledig' : 'Arbete');
    const chips = UI_STATUS.map(s => `<button class="ws-chip${aktiv === s.t ? ' is-on' : ''}" onclick="uiStatus('${s.t}')"><span class="material-symbols-rounded">${s.i}</span>${s.n || s.t}</button>`).join('');
    const franvaro = o.abs ? `<em class="ws-abs">${uiEsc(o.abs)}${o.abs_hours ? ' · ' + fkTid(o.abs_hours) : ''}</em>` : '';
    return `<div class="ws-dag">
      <div class="ws-head">
        <div class="ws-title"><b>${UI_DAG[d.getDay()]} ${d.getDate()} ${UI_MAN[d.getMonth()]}</b><span>${arIdag ? 'Idag' : (d < realToday ? 'Avslutad' : 'Kommande')}${franvaro}</span></div>
        <div class="ws-tools">
          <button class="ws-tool" onclick="uiBoost()" title="Höj ribban"><span class="material-symbols-rounded">bolt</span></button>
          <button class="ws-tool" onclick="uiEval()" title="Utvärdera passet"><span class="material-symbols-rounded">rate_review</span></button>
          <button class="ws-tool" onclick="openFocusMode2()" title="Fokusläge"><span class="material-symbols-rounded">center_focus_strong</span></button>
        </div>
      </div>
      ${tl}
      <div class="ws-reg">
        <button class="ws-amt" onclick="uiBelopp()"><b>${uiKr(vy.salt)}</b><span>${vy.bas > 0 ? (vy.salt < vy.bas ? uiKr(vy.bas - vy.salt).replace(' kr', '') + ' kvar · tryck för belopp' : 'Dagsmålet nått · tryck för belopp') : 'Tryck för att skriva belopp'}</span></button>
        <div class="ws-pm">
          <button class="ws-step" onclick="uiLagg(-500)" aria-label="Minska 500">−</button>
          <button class="ws-step ws-add" onclick="uiLagg(500)" aria-label="Öka 500">+</button>
        </div>
      </div>
      <div class="ws-quick">
        <button onclick="uiLagg(1000)">+1 000</button><button onclick="uiLagg(2500)">+2 500</button><button onclick="uiLagg(5000)">+5 000</button>
        <button onclick="document.getElementById('gm-camera-input').click()" title="Skanna GM-rapport">📷 GM</button>
      </div>
      <div class="ws-chips">${chips}</div>
    </div>`;
}

function uiSattDag(){ const k = hemDag(); if (activeK !== k) activeK = k; return k; }
function uiLagg(delta){
    const k = uiSattDag(), o = db.d[k] || {};
    const s = Math.max(0, (o.s || 0) + delta);
    if (o.abs) pushMatrixSync(k, { s }); else pushMatrixSync(k, { s, st: 'Arbete', abs: null });
    showToast(delta > 0 ? '⚡' : '↩︎', (delta > 0 ? '+' : '−') + uiKr(Math.abs(delta)) + ' · ' + uiKr(s), 1400);
}
function uiBelopp(){ uiSattDag(); openInlineNumpad(); }
function uiStatus(t){ uiSattDag(); handleDashAction(t); }
function uiBoost(){ addBoost(uiSattDag()); ritaHem(); }
function uiEval(){ uiSattDag(); openEvalModal(); }
Object.assign(window, { uiLagg, uiBelopp, uiStatus, uiBoost, uiEval });

function arbetsytaManad(){
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1, dim = new Date(cy, cm, 0).getDate();
    let salt = 0, max = 1;
    const dagar = [];
    for (let d = 1; d <= dim; d++) {
        const k = `${cy}-${cm}-${d}`, o = db.d[k] || {}, mal = dayTarget(k), dt = new Date(cy, cm-1, d);
        salt += o.s || 0;
        max = Math.max(max, o.s || 0, mal);
        dagar.push({ d, k, s: o.s || 0, mal, abs: o.abs, fram: dt >= realToday, idag: dt.getTime() === realToday.getTime() });
    }
    const staplar = dagar.map(x => {
        const h = x => Math.max(2, Math.round(x / max * 100));
        let cls = 'f', hh = 3;
        if (x.abs && !x.s) { cls = 'a'; hh = 10; }
        else if (x.s > 0) { cls = x.mal > 0 && x.s >= x.mal ? 'h' : 'm'; hh = h(x.s); }
        else if (x.fram && x.mal > 0) { cls = 'p'; hh = h(x.mal); }
        const tick = x.mal > 0 ? `<em style="bottom:${h(x.mal)}%"></em>` : '';
        return `<div class="ws-b${x.idag ? ' idag' : ''}" onclick="goToDayDash('${x.k}');setHemLage('dag')"><i class="${cls}" style="height:${hh}%"></i>${tick}</div>`;
    }).join('');
    // bonusstegen
    const ratio = getMonthlyBonusReliefRatio(cy, cm), lattat = dashRelief && ratio > 0;
    let steg = [];
    try { steg = (lattat ? lonAdjustedTiers(cy, cm).tiers : lonTiersForMonth(cm, cy)).filter(t => +t.min > 0).sort((a, b) => a.min - b.min); } catch(e){}
    const stege = steg.map(t => {
        const nadd = salt >= t.min;
        return `<div class="ws-step-row${nadd ? ' is-in' : ''}"><span class="ws-pct">${t.pct} %</span><span class="ws-min">${uiKr(t.min)}</span><span class="ws-left">${nadd ? '✓ nådd' : uiK(t.min - salt) + ' kvar'}</span></div>`;
    }).join('');
    const bonusNu = (steg.filter(t => salt >= t.min).pop() || {}).pct;
    return `<div class="ws-man">
      <div class="ws-head">
        <div class="ws-title"><b>${UI_MAN[cm-1][0].toUpperCase() + UI_MAN[cm-1].slice(1)} dag för dag</b><span>${uiKr(salt)} sålt · ${bonusNu ? bonusNu + ' % bonus nu' : 'under bonusnivå'}</span></div>
        ${ratio > 0 ? `<button class="ws-relief${lattat ? ' is-on' : ''}" onclick="toggleReliefMode()">${lattat ? 'Lättat' : 'Ordinarie'} · −${Math.round(ratio * 100)} %</button>` : ''}
      </div>
      <div class="ws-bars">${staplar}</div>
      <div class="ws-axis"><span>1</span><span>${Math.ceil(dim/2)}</span><span>${dim}</span></div>
      <div class="ws-legend"><span><i class="h"></i>mål nått</span><span><i class="m"></i>under</span><span><i class="a"></i>frånvaro</span><span><i class="p"></i>kommande mål</span></div>
      <div class="ws-ladder">${stege}</div>
    </div>`;
}

// Kopplas in efter de befintliga ritfunktionerna, så allt som redan ritar om
// startsidan också ritar om arbetsytan och dagmätaren.
(function(){
    const ud = updateDash;
    updateDash = function(){ ud.apply(this, arguments); if (hemLage === 'dag' && viewMode === 'dash') ritaHemMatareDag(); };
    const udv = updateDashboardView;
    updateDashboardView = function(){ udv.apply(this, arguments); ritaHem(); };
    const sd = selectDay;
    selectDay = function(k, el, e){
        sd.apply(this, arguments);
        if (viewMode !== 'month' && !document.body.classList.contains('focus-mode-active')) {
            if (activeK) { hemLage = 'dag'; try { localStorage.setItem('sf_hemlage', 'dag'); } catch(x){} }
            updateDash(); ritaHem();
        }
    };
})();
setInterval(() => { if (viewMode === 'dash' && hemLage === 'dag' && !document.hidden) ritaHem(); }, 60000);

// ============================================================
//  GRÄNSSNITT 2026 — FRÅNVARO
//  Visas som PERIODER (sammanhängande dagar med samma frånvaro), med en
//  remsa över månaden överst. Läggs in i ett ark i tre steg: typ → barn →
//  dagar. Allt skrivs med pushMatrixSync, precis som kalendern gör.
// ============================================================
const FV_TYPER = [
    { t: 'Semester', i: '✈️', c: 'sem' }, { t: 'Sjuk', i: '🤒', c: 'sjuk' },
    { t: 'VAB', i: '👶', c: 'vab', barn: true }, { t: 'Föräldraledig', i: '🍼', c: 'fl', barn: true },
    { t: 'Tjänstledig', i: '🏢', c: 'tl' },
    { t: 'Sen/tidig', i: '⏱️', c: 'sen' }
];
function fvTyp(abs){
    if (!abs) return null;
    if (abs.includes('Åtgärd')) return { t: 'Åtgärd krävs', i: '⚠️', c: 'atg' };
    return FV_TYPER.find(x => abs.startsWith(x.t)) || { t: abs, i: '•', c: 'tl' };
}
const fvKort = d => `${d.getDate()} ${UI_MAN[d.getMonth()].slice(0,3)}`;
let fvOppen = null;

function fvPerioder(y, m){
    const dim = new Date(y, m, 0).getDate(), ut = [];
    let cur = null;
    const stang = () => { if (cur) { ut.push(cur); cur = null; } };
    for (let d = 1; d <= dim; d++) {
        const k = `${y}-${m}-${d}`, o = db.d[k] || {};
        if (!o.abs || o.abs === 'Ledig') { stang(); continue; }
        if (cur && cur.abs === o.abs) { cur.dagar.push(k); continue; }
        stang(); cur = { abs: o.abs, dagar: [k] };
    }
    stang();
    // Perioder som fortsätter in i grannmånaden visar hela sin längd
    const steg = (k, dir) => { const d = uiDatum(k); d.setDate(d.getDate() + dir); return getK(d); };
    ut.forEach(p => {
        let a = p.dagar[0], b = p.dagar[p.dagar.length - 1], fore = 0, efter = 0, x;
        while ((db.d[x = steg(a, -1)] || {}).abs === p.abs && fore < 60) { a = x; fore++; }
        while ((db.d[x = steg(b, 1)] || {}).abs === p.abs && efter < 60) { b = x; efter++; }
        p.fran = a; p.till = b; p.ovrigt = fore + efter;
    });
    return ut;
}

renderAbsence = function(){
    const pane = document.getElementById('pane-absence'); if (!pane) return;
    const cy = viewDate.getFullYear(), cm = viewDate.getMonth() + 1, dim = new Date(cy, cm, 0).getDate();
    const per = fvPerioder(cy, cm);
    // remsan
    let remsa = '';
    for (let d = 1; d <= dim; d++) {
        const k = `${cy}-${cm}-${d}`, o = db.d[k] || {}, t = o.abs && o.abs !== 'Ledig' ? fvTyp(o.abs) : null;
        const idag = new Date(cy, cm-1, d).getTime() === realToday.getTime();
        remsa += `<i class="${t ? 'fv-' + t.c : ''}${idag ? ' idag' : ''}${o.abs_hours && !isWholeDayAbsence(k) ? ' del' : ''}"></i>`;
    }
    // summering
    const sum = {}; per.forEach(p => { const t = fvTyp(p.abs).t; sum[t] = (sum[t] || 0) + p.dagar.length; });
    const latt = bonusLattnad(cy, cm).dagar;
    const sumHtml = Object.keys(sum).map(t => { const x = fvTyp(t); return `<span class="fv-sum-c fv-${x.c}-t">${x.i} ${t === 'Föräldraledig' ? 'FL' : t} <b>${sum[t]}</b></span>`; }).join('')
        + (latt > 0 ? `<span class="fv-sum-c fv-latt">Lättnad <b>${latt} dgr</b></span>` : '');
    // åtgärd krävs först, sedan perioderna
    const atg = per.filter(p => fvTyp(p.abs).c === 'atg');
    const vanliga = per.filter(p => fvTyp(p.abs).c !== 'atg');
    const atgHtml = atg.length ? `<div class="fv-atg"><div><b>⚠️ ${atg.reduce((n, p) => n + p.dagar.length, 0)} dagar behöver en typ</b><span>${atg.map(p => fvKort(uiDatum(p.dagar[0])) + (p.dagar.length > 1 ? '–' + fvKort(uiDatum(p.dagar[p.dagar.length-1])) : '')).join(', ')}</span></div>
        <button onclick="fvStart(${JSON.stringify(atg.flatMap(p => p.dagar)).replace(/"/g, '&quot;')})">Välj typ</button></div>` : '';
    const kort = vanliga.map((p, i) => {
        const t = fvTyp(p.abs), a = uiDatum(p.fran), b = uiDatum(p.till);
        const langd = p.dagar.length + p.ovrigt;
        const delar = p.dagar.filter(k => (db.d[k] || {}).abs_hours && !isWholeDayAbsence(k));
        const timmar = delar.reduce((n, k) => n + (+db.d[k].abs_hours || 0), 0);
        const ger = (t.c === 'sem' || t.c === 'fl') && p.dagar.some(k => lattnadPeriod(uiDatum(k)) >= LATTNAD_MIN_DAGAR);
        const barn = p.abs.includes(' ') ? p.abs.split(' ').slice(1).join(' ') : '';
        const id = p.dagar[0], oppen = fvOppen === id;
        return `<div class="fv-card${oppen ? ' open' : ''}" onclick="fvToggla('${id}')">
          <div class="fv-ico fv-${t.c}">${t.i}</div>
          <div class="fv-main"><b>${t.t === 'Föräldraledig' ? 'Föräldraledig' : t.t}${barn ? ' · ' + uiEsc(barn) : ''}</b>
            <span>${fvKort(a)}${p.fran !== p.till ? ' – ' + fvKort(b) : ''}${delar.length ? ' · ' + String(Math.round(timmar * 100) / 100).replace('.', ',') + ' h' : ''}</span>
            <div class="fv-tags">${ger ? '<i class="ok">ger lättnad</i>' : ''}${p.ovrigt ? `<i>${p.ovrigt} dgr i grannmånad</i>` : ''}</div></div>
          <div class="fv-n"><b>${p.dagar.length}</b><span>${p.dagar.length === 1 ? 'dag' : 'dagar'}</span></div>
          <div class="fv-act" onclick="event.stopPropagation()">
            <button onclick="fvStart(${JSON.stringify(p.dagar).replace(/"/g, '&quot;')})">Ändra</button>
            <button onclick="goToDayDash('${p.dagar[0]}');setHemLage('dag')">Visa dag</button>
            <button class="del" onclick="fvTaBort(this, ${JSON.stringify(p.dagar).replace(/"/g, '&quot;')})">Ta bort</button>
          </div>
        </div>`;
    }).join('');
    pane.innerHTML = `<div class="fv">
        <div class="fv-remsa">${remsa}</div>
        <div class="fv-axis"><span>1</span><span>${Math.ceil(dim/2)}</span><span>${dim}</span></div>
        ${sumHtml ? `<div class="fv-sum">${sumHtml}</div>` : ''}
        ${atgHtml}
        <div class="fv-list">${kort || '<div class="fv-tom"><b>Ingen frånvaro i ' + UI_MAN[cm-1] + '</b><span>Lägg in semester, sjukdag, VAB eller föräldraledighet med knappen nedan.</span></div>'}</div>
        <button class="fv-add" onclick="fvStart()"><span>＋</span> Lägg in frånvaro</button>
    </div>`;
};
function fvToggla(id){ fvOppen = fvOppen === id ? null : id; renderAbsence(); }
function fvTaBort(btn, dagar){
    if (!btn.classList.contains('sure')) { btn.classList.add('sure'); btn.innerText = 'Säker?'; setTimeout(() => { btn.classList.remove('sure'); btn.innerText = 'Ta bort'; }, 3000); return; }
    dagar.forEach(k => pushMatrixSync(k, { abs: null, st: 'Arbete', abs_hours: null }));
    fvOppen = null; renderAbsence(); showToast('🗑️', 'Frånvaron borttagen', 1800);
}

// ---------------- inläggningsarket ----------------
let fv = null;
function fvStart(forval){
    fv = { steg: 1, typ: null, barn: null, a: null, b: null, hel: true, tim: '', man: new Date(viewDate.getFullYear(), viewDate.getMonth(), 1) };
    if (Array.isArray(forval) && forval.length) {
        const s = forval.slice().sort((x, y) => uiDatum(x) - uiDatum(y));
        fv.a = s[0]; fv.b = s[s.length - 1];
        const o = db.d[s[0]] || {}, t = fvTyp(o.abs);
        if (t && t.c !== 'atg') { fv.typ = t.t; if (o.abs.includes(' ')) fv.barn = o.abs.split(' ').slice(1).join(' '); }
        fv.man = new Date(uiDatum(s[0]).getFullYear(), uiDatum(s[0]).getMonth(), 1);
    }
    let el = document.getElementById('fv-sheet');
    if (!el) { el = document.createElement('div'); el.id = 'fv-sheet'; el.className = 'ui-sheet'; document.body.appendChild(el); el.addEventListener('click', e => { if (e.target === el) fvStang(); }); }
    el.classList.add('open'); fvRita();
}
function fvStang(){ const el = document.getElementById('fv-sheet'); if (el) el.classList.remove('open'); fv = null; }
function fvValjTyp(t){ fv.typ = t; fv.barn = null; fv.steg = FV_TYPER.find(x => x.t === t).barn ? 2 : 3; fvRita(); }
function fvValjBarn(b){ fv.barn = b; fv.steg = 3; fvRita(); }
function fvSteg(n){ fv.steg = n; fvRita(); }
function fvMan(dir){ fv.man.setMonth(fv.man.getMonth() + dir); fvRita(); }
function fvDag(k){
    fv.lista = null;
    if (!fv.a || (fv.a && fv.b && fv.a !== fv.b)) { fv.a = k; fv.b = k; }
    else { const x = uiDatum(fv.a), y = uiDatum(k); if (y < x) { fv.b = fv.a; fv.a = k; } else fv.b = k; }
    fvRita();
}
function fvDagar(){
    if (!fv.a) return [];
    if (fv.lista) return fv.lista.slice();   // utvalda dagar som inte ligger i följd
    const ut = [], d = uiDatum(fv.a), slut = uiDatum(fv.b || fv.a);
    while (d <= slut && ut.length < 120) { ut.push(getK(d)); d.setDate(d.getDate() + 1); }
    return ut;
}
function fvRita(){
    const el = document.getElementById('fv-sheet'); if (!el || !fv) return;
    const prick = n => `<div class="fv-dots">${[1,2,3].map(i => `<i class="${i <= n ? 'on' : ''}"></i>`).join('')}</div>`;
    let body = '';
    if (fv.steg === 1) {
        body = `<h3>Vad gäller det?</h3><div class="fv-typer">${FV_TYPER.map(x => `<button class="fv-typ fv-${x.c}${fv.typ === x.t ? ' is-on' : ''}" onclick="fvValjTyp('${x.t}')"><span>${x.i}</span>${x.t}</button>`).join('')}</div>`;
    } else if (fv.steg === 2) {
        body = `<h3>Vem gäller det?</h3><div class="fv-barn">
            <button onclick="fvValjBarn('Belma')"><span>👶</span>Belma</button>
            <button onclick="fvValjBarn('Wilma')"><span>👧</span>Wilma</button></div>
            <button class="fv-back" onclick="fvSteg(1)">‹ Byt typ</button>`;
    } else {
        const y = fv.man.getFullYear(), m = fv.man.getMonth() + 1, dim = new Date(y, m, 0).getDate();
        const forsta = (new Date(y, m-1, 1).getDay() || 7) - 1;
        const valda = new Set(fvDagar());
        let cal = ['M','T','O','T','F','L','S'].map(x => `<span>${x}</span>`).join('') + '<i class="tom"></i>'.repeat(forsta);
        for (let d = 1; d <= dim; d++) {
            const k = `${y}-${m}-${d}`, o = db.d[k] || {}, t = o.abs && o.abs !== 'Ledig' ? fvTyp(o.abs) : null;
            const cls = [valda.has(k) ? 'val' : '', k === fv.a ? 'start' : '', k === fv.b ? 'slut' : '', t ? 'har fv-' + t.c + '-d' : '', (db.q[k] || {}).start ? 'pass' : '', new Date(y, m-1, d).getTime() === realToday.getTime() ? 'idag' : ''].join(' ');
            cal += `<button class="${cls}" onclick="fvDag('${k}')">${d}</button>`;
        }
        const n = valda.size, absStr = fv.typ + (fv.barn ? ' ' + fv.barn : '');
        const t = FV_TYPER.find(x => x.t === fv.typ);
        body = `<h3><span class="fv-ico fv-${t.c}">${t.i}</span> ${uiEsc(absStr)}</h3>
          <div class="fv-calhead"><button onclick="fvMan(-1)">‹</button><b>${UI_MAN[m-1]} ${y}</b><button onclick="fvMan(1)">›</button></div>
          <div class="fv-cal">${cal}</div>
          <p class="fv-hint">${n ? `${n} ${n === 1 ? 'dag' : 'dagar'} · ${fvKort(uiDatum(fv.a))}${fv.a !== fv.b ? ' – ' + fvKort(uiDatum(fv.b)) : ''}` : 'Tryck första dagen, sedan sista.'}</p>
          <div class="fv-hel"><button class="${fv.hel ? 'is-on' : ''}" onclick="fv.hel=true;fvRita()">Hel dag</button><button class="${!fv.hel ? 'is-on' : ''}" onclick="fv.hel=false;fvRita()">Del av dag</button>
          ${fv.hel ? '' : `<input id="fv-tim" type="number" inputmode="decimal" min="0.25" max="12" step="0.25" placeholder="timmar" value="${uiEsc(fv.tim)}" oninput="fv.tim=this.value">`}</div>
          <div class="fv-foot"><button class="fv-back" onclick="fvSteg(${t.barn ? 2 : 1})">‹ Tillbaka</button><button class="fv-save" ${n ? '' : 'disabled'} onclick="fvSpara()">Spara ${n ? n + (n === 1 ? ' dag' : ' dagar') : ''}</button></div>`;
    }
    el.innerHTML = `<div class="ui-panel"><div class="ui-grab"></div><div class="fv-top"><b>Lägg in frånvaro</b>${prick(fv.steg)}<button class="ui-x" onclick="fvStang()">✕</button></div>${body}</div>`;
}
function fvSpara(){
    const dagar = fvDagar(); if (!dagar.length) return;
    const absStr = fv.typ + (fv.barn ? ' ' + fv.barn : '');
    const barnTyp = FV_TYPER.find(x => x.t === fv.typ).barn;
    const tim = fv.hel ? null : (parseFloat(String(fv.tim).replace(',', '.')) || null);
    dagar.forEach(k => pushMatrixSync(k, { abs: absStr, st: barnTyp ? 'Arbete' : fv.typ, abs_hours: tim, raw: '' }));
    showToast('✓', `${absStr} · ${dagar.length} ${dagar.length === 1 ? 'dag' : 'dagar'}`, 2200);
    fvStang(); renderAbsence();
}
Object.assign(window, { fvStart, fvStang, fvValjTyp, fvValjBarn, fvSteg, fvMan, fvDag, fvSpara, fvToggla, fvTaBort });

// Sparade anteckningar är nu huvudvyn i anteckningarna – den gamla dialogen används inte.
openSavedNotesModal = function(){ openNotesModal(); };
window.openSavedNotesModal = openSavedNotesModal;

// ============================================================
//  GRÄNSSNITT 2026 — KALENDERN: månadens summa överst
// ============================================================
(function(){
    const rc = renderCal;
    renderCal = function(y, m){
        rc.apply(this, arguments);
        const el = document.getElementById('cal-sum'); if (!el) return;
        const dim = new Date(y, m, 0).getDate();
        let salt = 0, pass = 0, fr = 0;
        for (let d = 1; d <= dim; d++) { const k = `${y}-${m}-${d}`, o = db.d[k] || {}; salt += o.s || 0; if (o.s > 0) pass++; if (o.abs && o.abs !== 'Ledig') fr++; }
        const mal = getBudgetForMonth(y, m), r = getMonthlyBonusReliefRatio(y, m);
        el.innerHTML = `<div><b>${uiK(salt)}</b><span>av ${uiK(mal)}</span></div><div><b>${pass}</b><span>pass sålt</span></div><div><b>${fr}</b><span>frånvaro</span></div><div><b>${r > 0 ? '−' + Math.round(r * 100) + ' %' : '—'}</b><span>lättnad</span></div>`;
    };
})();


// ============================================================
// FIRANDE — konfetti och en svart bricka när dagsmålet nås (via kollaFirande)
// eller när månadens försäljning passerar en ny bonusnivå. Bara vid själva
// övergången efter en registrering, aldrig när man bläddrar.
// ============================================================
function sfFest(rubrik, under){
    try { if (navigator.vibrate) navigator.vibrate([14, 60, 22]); } catch(e){}
    let pill = document.getElementById('sf-fest-pill');
    if (!pill){ pill = document.createElement('div'); pill.id = 'sf-fest-pill'; document.body.appendChild(pill); }
    pill.innerHTML = '<span>🎉 ' + escHtml(rubrik) + '</span>' + (under ? '<small>' + escHtml(under) + '</small>' : '');
    requestAnimationFrame(() => pill.classList.add('on'));
    clearTimeout(sfFest._t); sfFest._t = setTimeout(() => pill.classList.remove('on'), 2600);
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const c = document.createElement('canvas'); c.id = 'sf-fest';
    const dpr = Math.min(2, window.devicePixelRatio || 1), W = innerWidth, H = innerHeight;
    c.width = W * dpr; c.height = H * dpr; c.style.width = W + 'px'; c.style.height = H + 'px';
    document.body.appendChild(c);
    const x = c.getContext('2d'); x.scale(dpr, dpr);
    const farg = ['#0e1116', '#0b84c6', '#c78600', '#0d9b6a', '#e3434a', '#6a56cf', '#f4b89a'];
    const bitar = Array.from({ length: 110 }, (_, i) => ({
        x: W / 2 + (Math.random() - .5) * 60, y: H * .32,
        vx: (Math.random() - .5) * 11, vy: -Math.random() * 12 - 4,
        r: Math.random() * Math.PI, vr: (Math.random() - .5) * .35,
        w: 5 + Math.random() * 6, h: 8 + Math.random() * 8, f: farg[i % farg.length]
    }));
    const t0 = performance.now();
    (function ram(t){
        const dt = t - t0; x.clearRect(0, 0, W, H);
        bitar.forEach(b => {
            b.vy += .32; b.vx *= .985; b.x += b.vx; b.y += b.vy; b.r += b.vr;
            x.save(); x.translate(b.x, b.y); x.rotate(b.r); x.globalAlpha = Math.max(0, 1 - dt / 2200);
            x.fillStyle = b.f; x.fillRect(-b.w / 2, -b.h / 2, b.w, b.h * Math.abs(Math.cos(b.r * 2))); x.restore();
        });
        if (dt < 2200) requestAnimationFrame(ram); else c.remove();
    })(t0);
}
window.sfFest = sfFest;

(function(){
    const _push = window.pushMatrixSync;
    if (typeof _push !== 'function') return;
    const manadSalt = (y, m) => { const dim = new Date(y, m, 0).getDate(); let s = 0; for (let d = 1; d <= dim; d++) s += (db.d[`${y}-${m}-${d}`] || {}).s || 0; return s; };
    const niva = (y, m, salt) => {
        let steg = [];
        try { if (!lonCfg) lonLoad(); steg = (lonAdjustedTiers(y, m).tiers || []).filter(t => Number(t.min) > 0); } catch(e){ return null; }
        let bast = null; steg.forEach(t => { if (salt >= t.min && (!bast || t.pct > bast.pct)) bast = t; }); return bast;
    };
    window.pushMatrixSync = pushMatrixSync = function(k, o){
        const del = String(k).split('-').map(Number), y = del[0], m = del[1];
        const fore = y && m ? niva(y, m, manadSalt(y, m)) : null;
        const ut = _push.apply(this, arguments);
        try {
            if (y && m && o && o.s !== undefined){
                const efter = niva(y, m, manadSalt(y, m));
                if (efter && (!fore || efter.pct > fore.pct)) setTimeout(() => sfFest('Ny bonusnivå: ' + efter.pct + ' %', UI_MAN[m - 1] + ' · ' + uiKr(manadSalt(y, m))), 400);
            }
        } catch(e){}
        return ut;
    };
})();


// ============================================================
// Veckoraden: emojis byts mot små färgprickar (lugnare, mer professionellt).
// Körs efter varje omritning av raden.
// ============================================================
(function(){
    const el = document.getElementById('slide-curr'); if (!el) return;
    const KARTA = [['👶', 'vab'], ['🍼', 'fl'], ['⚠️', 'atg'], ['⚠', 'atg'], ['🤒', 'sjuk'], ['✈️', 'sem'], ['✈', 'sem'], ['🏠', 'ledig'], ['🏢', 'tl']];
    let pa = false;
    const stada = () => {
        if (pa) return; pa = true;
        el.querySelectorAll('.vp-val').forEach(v => {
            const t = (v.textContent || '').trim();
            if (!t || /[0-9A-Za-zÅÄÖåäö]/.test(t)) return;
            const typ = (KARTA.find(([e]) => t.includes(e)) || [null, 'annat'])[1];
            v.innerHTML = `<i class="vp-dot vp-dot-${typ}"></i>`;
        });
        pa = false;
    };
    new MutationObserver(stada).observe(el, { childList: true, subtree: true });
    stada();
})();
