/* ============================================================
   SalesFlow — UPPDATERING AV ANDROID-APPEN
   Webbdelen uppdaterar sig själv. Det här gäller själva APK-filen: appen frågar GitHub efter
   senaste releasen (apk-<byggnummer>), jämför med installerad versionskod och visar en banner
   när en nyare finns. "Uppdatera" hämtar filen och öppnar Androids installationsfönster.
   Fungerar bara i Android-appen med pluginen AppUpdate; i webbläsaren visas inget.
   ============================================================ */
(function () {
  'use strict';
  const REPO = 'pekkusa-cyber/SalesFlow', TTL = 4 * 3600e3;
  const $ = id => document.getElementById(id);
  const ic = n => `<span class="material-symbols-rounded">${n}</span>`;
  const nativ = () => { try { return !!(window.Capacitor && Capacitor.isNativePlatform && Capacitor.isNativePlatform()); } catch (e) { return false; } };
  const P = () => { try { return window.Capacitor && Capacitor.Plugins && Capacitor.Plugins.AppUpdate; } catch (e) { return null; } };
  const lag = (k, v) => { try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, v); } catch (e) {} return null; };
  // status: tom | soker | aktuell | hittad | hamtar | installerar | behover | fel
  const S = { hamtadKod: 0, status: 'tom', nu: 0, nuNamn: '', ny: 0, nyNamn: '', url: '', mb: 0, pct: 0, fel: '', dold: false };
  let sokPagar = false;

  function mb(n) { return n ? (n / 1e6).toLocaleString('sv-SE', { maximumFractionDigits: 1 }) + ' MB' : ''; }

  async function kolla(manuellt) {
    if (!nativ() || !P() || sokPagar) { render(); return; }
    if (!manuellt && Date.now() - (+lag('sf_upd_tid') || 0) < TTL && S.status !== 'tom') return;
    sokPagar = true; if (manuellt) { S.status = 'soker'; render(); }
    try {
      const info = await P().getInfo();
      S.nu = +info.versionCode || 0; S.nuNamn = info.versionName || '';
      const r = await fetch('https://api.github.com/repos/' + REPO + '/releases/latest', { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
      if (!r.ok) throw new Error('GitHub svarade ' + r.status);
      const j = await r.json();
      const kod = parseInt(String(j.tag_name || '').replace(/\D/g, ''), 10) || 0;
      const fil = (j.assets || []).find(a => a.name === 'salesflow.apk');
      if (!kod || !fil) throw new Error('Ingen APK i senaste releasen');
      S.ny = kod; S.nyNamn = '1.' + kod; S.url = fil.browser_download_url; S.mb = fil.size || 0;
      lag('sf_upd_tid', String(Date.now()));
      if (S.status !== 'hamtar' && S.status !== 'installerar' && S.status !== 'behover') {
        S.status = kod > S.nu ? 'hittad' : 'aktuell';
        S.dold = S.status === 'hittad' && lag('sf_upd_dold') === String(kod) && !manuellt;
      }
    } catch (e) {
      if (manuellt) { S.status = 'fel'; S.fel = e.message || 'Kunde inte söka'; }
      else if (S.status === 'soker') S.status = S.ny ? (S.ny > S.nu ? 'hittad' : 'aktuell') : 'tom';
    }
    sokPagar = false; render();
  }

  async function uppdatera() {
    const p = P(); if (!p || !['hittad', 'fel', 'behover', 'installerar'].includes(S.status) || !S.url) return;
    const harFil = S.hamtadKod === S.ny && S.ny > 0;          // redan hämtad: gå direkt till installationen
    if (!harFil) { S.status = 'hamtar'; S.pct = 0; }
    S.fel = ''; S.dold = false; render();
    let lyss = null;
    try {
      if (!harFil) {
        try { lyss = await p.addListener('progress', e => { S.pct = e.pct || 0; render(true); }); } catch (e) {}
        await p.download({ url: S.url });
        S.hamtadKod = S.ny; S.pct = 100; render(true);
      }
      const r = await p.install();
      S.status = r && r.behovertillstand ? 'behover' : 'installerar';
    } catch (e) { S.status = 'fel'; S.fel = (e && e.message) || 'Hämtningen misslyckades'; }
    try { lyss && lyss.remove && lyss.remove(); } catch (e) {}
    render();
  }

  function senare() { S.dold = true; lag('sf_upd_dold', String(S.ny)); render(); }

  // ---------- banner ----------
  function banner() {
    let el = $('sf-upd');
    const visa = nativ() && ['hittad', 'hamtar', 'installerar', 'behover', 'fel'].includes(S.status) && !(S.dold && S.status === 'hittad') && !(S.status === 'fel' && !S.ny);
    if (!visa) { if (el) el.classList.remove('open'); return; }
    if (!el) { el = document.createElement('div'); el.id = 'sf-upd'; el.className = 'sf-upd'; document.body.appendChild(el);
      el.addEventListener('click', e => { const b = e.target.closest('[data-u]'); if (!b) return; if (b.dataset.u === 'upp') uppdatera(); else if (b.dataset.u === 'senare') senare(); }); }
    const t = {
      hittad: ['Ny version tillgänglig', `Version ${S.nyNamn}${S.mb ? ' · ' + mb(S.mb) : ''} (du har ${S.nuNamn || S.nu})`],
      hamtar: ['Hämtar uppdatering', `${S.pct} %`],
      installerar: ['Klar att installera', 'Följ Androids fönster. Avbröt du kan du trycka Installera igen. Appen startar om.'],
      behover: ['Tillåt installation', 'Slå på "Tillåt från den här källan" i inställningarna som öppnades. Gå sedan tillbaka och tryck Uppdatera.'],
      fel: ['Uppdateringen gick inte', `${S.fel}. Försök igen.`]
    }[S.status];
    const knappar = S.status === 'hittad' ? `<button data-u="senare">Senare</button><button data-u="upp" class="pri">Uppdatera</button>`
                  : S.status === 'installerar' ? `<button data-u="upp" class="pri">Installera</button>`
                  : S.status === 'behover' || S.status === 'fel' ? `<button data-u="upp" class="pri">Uppdatera</button>` : '';
    el.innerHTML = `<div class="u-i">${ic('system_update')}</div><div class="u-t"><b>${t[0]}</b><small>${t[1]}</small></div><div class="u-b">${knappar}</div>${S.status === 'hamtar' ? `<i class="u-bar"><span style="width:${S.pct}%"></span></i>` : ''}`;
    requestAnimationFrame(() => el.classList.add('open'));
  }

  // ---------- rad i Inställningar + prick på Mer ----------
  function rad() {
    const r = $('upd-rad'); if (!r) return;
    r.hidden = !nativ() || !P();
    const sub = $('upd-sub'); if (!sub) return;
    sub.textContent = ({
      tom: 'Tryck för att söka', soker: 'Söker …', aktuell: `Du har senaste versionen (${S.nuNamn || S.nu})`,
      hittad: `Ny version ${S.nyNamn} finns · tryck för att uppdatera`, hamtar: `Hämtar ${S.pct} %`, installerar: 'Klar att installera',
      behover: 'Tillåt installation och tryck igen', fel: S.fel || 'Något gick fel'
    })[S.status];
    r.classList.toggle('ny', S.status === 'hittad');
    const mer = document.querySelector('#fx-nav [data-n=mer]'); if (mer) mer.classList.toggle('har-upd', S.status === 'hittad');
  }

  function render(lugn) {
    if (lugn && S.status === 'hamtar') { const f = document.querySelector('#sf-upd .u-bar span'), s = document.querySelector('#sf-upd .u-t small'); if (f && s) { f.style.width = S.pct + '%'; s.textContent = S.pct + ' %'; rad(); return; } }
    banner(); rad();
  }

  window.sfUppdat = {
    kolla, uppdatera, status: () => ({ ...S }),
    rad() { if (S.status === 'hittad' || S.status === 'behover' || S.status === 'fel' || S.status === 'installerar') { if (S.url) return uppdatera(); } kolla(true).then(() => { if (S.status === 'aktuell' && window.showToast) showToast('✓', 'Du har senaste versionen', 1800); }); }
  };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') kolla(false); });
  window.addEventListener('load', () => { rad(); setTimeout(() => kolla(false), 6000); });
})();
