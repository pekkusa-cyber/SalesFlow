/* fxbilaga.js – bilagor i anteckningar.
   En rad "Bilagor" i anteckningen: tryck för att lägga till bild (kamera eller galleri),
   PDF eller textfil. Bilderna krymps så att texten fortfarande går att läsa men filen blir liten.
   Allt sparas först på telefonen (IndexedDB) och skickas sedan till molnet (tabellen note_files);
   svarar inte molnet ligger bilagan kvar på telefonen och skickas när det går igen.
   Tryck på en bilaga för att se den i helskärm (nyp för att zooma) eller ta bort den. */
(function () {
  'use strict';
  var DBN = 'sf-bilagor', ST = 'f', IDX = 'sf_bil_idx', MAXSIDA = 1600, MAXFIL = 4 * 1024 * 1024;
  var nya = [];            // bilagor i en NY anteckning som ännu inte sparats
  var visadNot = null;     // anteckningen vars bilagor visas i formuläret (null = ny)
  var aktivOv = null;      // öppen helskärmsvy
  // Registreras innan appens egen bakåt-hanterare (index.html) och hinner därför stoppa händelsen
  // så att bara bilden stängs.
  window.addEventListener('popstate', function (e) { if (aktivOv) { e.stopImmediatePropagation(); aktivOv.remove(); aktivOv = null; } });

  // ---------- IndexedDB ----------
  var dbP = null;
  function idb() {
    if (dbP) return dbP;
    dbP = new Promise(function (ok, fel) {
      try {
        var r = indexedDB.open(DBN, 1);
        r.onupgradeneeded = function () { var s = r.result.createObjectStore(ST, { keyPath: 'id' }); s.createIndex('note', 'note_id'); };
        r.onsuccess = function () { ok(r.result); };
        r.onerror = function () { fel(r.error); };
      } catch (e) { fel(e); }
    });
    return dbP;
  }
  function tx(lage, fn) {
    return idb().then(function (db) {
      return new Promise(function (ok, fel) {
        var t = db.transaction(ST, lage), s = t.objectStore(ST), res;
        res = fn(s);
        t.oncomplete = function () { ok(res && 'result' in res ? res.result : res); };
        t.onerror = function () { fel(t.error); };
      });
    });
  }
  function allaLokala() { return tx('readonly', function (s) { return s.getAll(); }); }
  function sparaLokal(f) { return tx('readwrite', function (s) { s.put(f); }); }
  function tabortLokal(id) { return tx('readwrite', function (s) { s.delete(id); }); }
  function hamtaLokal(id) { return tx('readonly', function (s) { return s.get(id); }); }

  // ---------- hjälp ----------
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function storlek(n) { return n > 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' kB'; }
  function arBild(m) { return /^image\//.test(m || ''); }
  function ikon(m) { return arBild(m) ? 'image' : /pdf/.test(m) ? 'picture_as_pdf' : /^text\//.test(m) ? 'description' : 'attach_file'; }
  function nyttId() { return 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function lasIdx() { try { return JSON.parse(localStorage.getItem(IDX)) || {}; } catch (e) { return {}; } }
  function sparaIdx(x) { try { localStorage.setItem(IDX, JSON.stringify(x)); } catch (e) {} }
  function moln() { return typeof sb !== 'undefined' && sb; }
  function toast(ik, t) { if (typeof showToast === 'function') showToast(ik, t, 3000); }

  function lasFil(file) {
    return new Promise(function (ok, fel) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = function () { fel(r.error); }; r.readAsDataURL(file); });
  }
  // Bilder krymps till högst 1600 px på längsta sidan som JPEG. Text på ett fotat papper eller en
  // skärm är fortfarande skarp, men filen blir ~10 gånger mindre än originalet.
  function forbered(file) {
    if (arBild(file.type) && !/gif|svg/.test(file.type)) {
      return lasFil(file).then(function (url) {
        return new Promise(function (ok) {
          var img = new Image();
          img.onload = function () {
            var k = Math.min(1, MAXSIDA / Math.max(img.naturalWidth, img.naturalHeight));
            var c = document.createElement('canvas'); c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
            var g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
            var ut = c.toDataURL('image/jpeg', 0.78);
            ok({ data: ut, mime: 'image/jpeg', size: Math.round(ut.length * 0.75) });
          };
          img.onerror = function () { ok({ data: url, mime: file.type, size: file.size }); };
          img.src = url;
        });
      });
    }
    if (file.size > MAXFIL) return Promise.reject(new Error('stor'));
    return lasFil(file).then(function (url) { return { data: url, mime: file.type || 'application/octet-stream', size: file.size }; });
  }

  // ---------- molnet ----------
  var tomning = null;
  function tom() {
    if (tomning || !moln()) return tomning || Promise.resolve();
    tomning = allaLokala().then(async function (alla) {
      for (var f of alla) {
        if (f.note_id === 0) continue;                         // hör till en ny anteckning som inte sparats än
        try {
          if (f.deleted) {
            var r1 = await sb.from('note_files').delete().eq('id', f.id);
            if (!r1.error) await tabortLokal(f.id); else break;
          } else if (!f.synced) {
            var r2 = await sb.from('note_files').upsert({ id: f.id, note_id: f.note_id, name: f.name, mime: f.mime, size: f.size, data: f.data });
            if (!r2.error) { f.synced = true; await sparaLokal(f); } else break;
          }
        } catch (e) { break; }
      }
    }).catch(function () {}).finally(function () { tomning = null; rita(); });
    return tomning;
  }
  window.sfBilagorTom = tom;

  // Molnets lista (utan själva filerna) – håller räknaren per anteckning aktuell på alla enheter.
  var senastMeta = 0;
  function hamtaMeta(tvinga) {
    if (!moln() || (!tvinga && Date.now() - senastMeta < 20000)) return Promise.resolve(null);
    senastMeta = Date.now();
    return sb.from('note_files').select('id,note_id,name,mime,size').then(function (r) {
      if (r.error || !Array.isArray(r.data)) return null;
      return allaLokala().then(function (lok) {
        var idx = {}, lokId = {};
        lok.forEach(function (f) { lokId[f.id] = f; });
        r.data.forEach(function (m) { var l = lokId[m.id]; if (l && l.deleted) return; idx[m.note_id] = (idx[m.note_id] || 0) + 1; });
        lok.forEach(function (f) { if (!f.synced && !f.deleted && f.note_id) idx[f.note_id] = (idx[f.note_id] || 0) + 1; });
        sparaIdx(idx); markeraLista();
        return r.data;
      });
    }, function () { return null; });
  }

  // Alla bilagor för en anteckning: telefonens + molnets, utan dubbletter.
  function bilagorFor(noteId) {
    if (noteId == null) return Promise.resolve(nya.slice());
    return allaLokala().then(function (lok) {
      var egna = lok.filter(function (f) { return f.note_id === noteId; });
      var ids = {}; egna.forEach(function (f) { ids[f.id] = 1; });
      var lista = egna.filter(function (f) { return !f.deleted; });
      if (!moln()) return lista;
      return sb.from('note_files').select('id,note_id,name,mime,size,created_at').eq('note_id', noteId).then(function (r) {
        if (!r.error && Array.isArray(r.data)) r.data.forEach(function (m) { if (!ids[m.id]) lista.push(Object.assign({ synced: true, utanData: true }, m)); });
        return lista;
      }, function () { return lista; });
    }).catch(function () { return []; });
  }
  function hamtaData(f) {
    if (f.data) return Promise.resolve(f);
    return hamtaLokal(f.id).then(function (l) {
      if (l && l.data) return l;
      if (!moln()) return f;
      return sb.from('note_files').select('data').eq('id', f.id).maybeSingle().then(function (r) {
        if (r.data && r.data.data) { var full = Object.assign({}, f, { data: r.data.data, synced: true }); delete full.utanData; sparaLokal(full).catch(function () {}); return full; }
        return f;
      });
    }).catch(function () { return f; });
  }

  // ---------- formuläret ----------
  function sakerstall() {
    var falt = document.querySelector('#nt-form .nt-f-text');
    if (!falt) return null;
    var el = document.getElementById('nt-bil');
    if (el) return el;
    el = document.createElement('div');
    el.id = 'nt-bil'; el.className = 'nt-bil';
    el.innerHTML = '<div class="nt-bil-top"><span>Bilagor</span><button type="button" class="nt-bil-add" data-testid="bilaga-lagg-till"><span class="material-symbols-rounded">attach_file</span>Lägg till</button></div>' +
      '<div class="nt-bil-lista"></div><input type="file" id="nt-bil-fil" accept="image/*,application/pdf,text/plain" multiple hidden>';
    falt.parentNode.insertBefore(el, falt.nextSibling);
    var inp = el.querySelector('#nt-bil-fil');
    el.querySelector('.nt-bil-add').onclick = function () { inp.value = ''; inp.click(); };
    inp.onchange = function () { laggTill([].slice.call(inp.files || [])); };
    return el;
  }

  function laggTill(filer) {
    if (!filer.length) return;
    var noteId = visadNot;
    Promise.all(filer.map(function (file) {
      return forbered(file).then(function (p) {
        var f = { id: nyttId(), note_id: noteId == null ? 0 : noteId, name: file.name || 'Bilaga', mime: p.mime, size: p.size, data: p.data, synced: false };
        if (noteId == null) { nya.push(f); return sparaLokal(f).catch(function () {}); }
        return sparaLokal(f);
      }, function () { toast('⚠️', (file.name || 'Filen') + ' är för stor (max 4 MB)'); });
    })).then(function () {
      if (noteId != null) { var idx = lasIdx(); idx[noteId] = (idx[noteId] || 0) + filer.length; sparaIdx(idx); tom(); }
      rita();
    });
  }

  function rita() {
    var el = sakerstall(); if (!el) return;
    var lista = el.querySelector('.nt-bil-lista'), noteId = visadNot;
    bilagorFor(noteId).then(function (filer) {
      if (noteId !== visadNot) return;
      el.classList.toggle('har', filer.length > 0);
      lista.innerHTML = filer.map(function (f) {
        var tum = arBild(f.mime) && f.data ? '<img alt="" src="' + f.data + '">' : '<span class="material-symbols-rounded">' + ikon(f.mime) + '</span>';
        return '<button type="button" class="nt-bil-f' + (f.synced ? '' : ' vantar') + '" data-id="' + esc(f.id) + '" title="' + esc(f.name) + '">' + tum + '<em>' + esc(f.name) + '</em></button>';
      }).join('');
      [].forEach.call(lista.querySelectorAll('.nt-bil-f'), function (b) {
        var f = filer.find(function (x) { return x.id === b.getAttribute('data-id'); });
        b.onclick = function () { visa(f); };
        if (f && arBild(f.mime) && !f.data) hamtaData(f).then(function (full) { if (full.data) { f.data = full.data; b.innerHTML = '<img alt="" src="' + full.data + '"><em>' + esc(f.name) + '</em>'; } });
      });
    });
  }

  // ---------- helskärm ----------
  function visa(f) {
    if (!f) return;
    var ov = document.createElement('div'); ov.className = 'nt-bil-ov';
    ov.innerHTML = '<div class="nt-bil-ov-top"><b>' + esc(f.name) + '</b><small>' + storlek(f.size || 0) + '</small>' +
      '<button type="button" class="nt-bil-ov-x" aria-label="Stäng">✕</button></div>' +
      '<div class="nt-bil-ov-kropp"><div class="md-spinner"></div></div>' +
      '<div class="nt-bil-ov-knappar"><button type="button" data-a="dela"><span class="material-symbols-rounded">ios_share</span>Spara / dela</button>' +
      '<button type="button" data-a="bort" class="bort"><span class="material-symbols-rounded">delete</span>Ta bort</button></div>';
    document.body.appendChild(ov);
    // Telefonens bakåtknapp ska stänga bilden – inte anteckningen under (se lyssnaren längst ned).
    var harHist = false;
    try { history.pushState({ bil: 1 }, ''); harHist = true; } catch (e) {}
    aktivOv = ov;
    var stangKnapp = function () { if (harHist && history.state && history.state.bil) history.back(); else { ov.remove(); aktivOv = null; } };
    ov.querySelector('.nt-bil-ov-x').onclick = stangKnapp;
    hamtaData(f).then(function (full) {
      var k = ov.querySelector('.nt-bil-ov-kropp');
      if (!full.data) { k.innerHTML = '<p class="nt-bil-fel">Bilagan kunde inte hämtas. Kontrollera nätet och försök igen.</p>'; return; }
      if (arBild(full.mime)) k.innerHTML = '<img alt="" src="' + full.data + '">';
      else if (/^text\//.test(full.mime)) {
        var txt = ''; try { txt = decodeURIComponent(escape(atob(full.data.split(',')[1] || ''))); } catch (e) { try { txt = atob(full.data.split(',')[1] || ''); } catch (e2) {} }
        k.innerHTML = '<pre>' + esc(txt) + '</pre>';
      } else k.innerHTML = '<div class="nt-bil-doc"><span class="material-symbols-rounded">' + ikon(full.mime) + '</span><p>' + esc(full.name) + '</p><small>Tryck på Spara / dela för att öppna filen.</small></div>';
      ov.querySelector('[data-a=dela]').onclick = function () { delaFil(full); };
    });
    ov.querySelector('[data-a=bort]').onclick = function () {
      if (!confirm('Ta bort bilagan "' + f.name + '"?')) return;
      if (f.note_id === 0 || visadNot == null) { nya = nya.filter(function (x) { return x.id !== f.id; }); tabortLokal(f.id).catch(function () {}); }
      else {
        sparaLokal({ id: f.id, note_id: f.note_id, name: f.name, mime: f.mime, size: f.size, deleted: true }).then(tom);
        var idx = lasIdx(); if (idx[f.note_id]) { idx[f.note_id]--; if (!idx[f.note_id]) delete idx[f.note_id]; sparaIdx(idx); }
      }
      stangKnapp(); rita(); markeraLista();
    };
  }
  function delaFil(f) {
    try {
      var b64 = f.data.split(',')[1] || '', bin = atob(b64), u = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
      var namn = f.name || 'bilaga'; if (f.mime === 'image/jpeg' && !/\.jpe?g$/i.test(namn)) namn = namn.replace(/\.[a-z0-9]+$/i, '') + '.jpg';
      var fil = new File([u], namn, { type: f.mime });
      if (navigator.canShare && navigator.canShare({ files: [fil] })) { navigator.share({ files: [fil], title: namn }).catch(function () {}); return; }
      var url = URL.createObjectURL(fil), a = document.createElement('a');
      a.href = url; a.download = namn; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 30000);
    } catch (e) { toast('⚠️', 'Kunde inte öppna filen'); }
  }

  // ---------- listan: gem-ikon på anteckningar som har bilagor ----------
  function markeraLista() {
    var idx = lasIdx();
    [].forEach.call(document.querySelectorAll('#notes-list-container .nt-rad'), function (b) {
      var m = (b.getAttribute('onclick') || '').match(/editNote\((\d+)\)/); if (!m) return;
      var n = idx[m[1]] || 0, g = b.querySelector('.nt-gem');
      if (!n) { if (g) g.remove(); return; }
      if (!g) { g = document.createElement('span'); g.className = 'nt-gem'; var t = b.querySelector('.sa-t'); (t && t.nextSibling) ? b.insertBefore(g, t.nextSibling) : b.appendChild(g); }
      g.innerHTML = '<span class="material-symbols-rounded">attach_file</span>' + (n > 1 ? n : '');
    });
  }

  // ---------- koppla in i anteckningarna ----------
  if (typeof ntOppnaForm === 'function') {
    var oppna0 = ntOppnaForm;
    ntOppnaForm = window.ntOppnaForm = function (andra) {
      visadNot = andra && typeof currentEditId !== 'undefined' && currentEditId != null ? Number(currentEditId) : null;
      if (visadNot == null) { nya.forEach(function (f) { tabortLokal(f.id).catch(function () {}); }); nya = []; }
      var r = oppna0.apply(this, arguments);
      rita();
      return r;
    };
  }
  if (typeof addNote === 'function') {
    var spara0 = addNote;
    addNote = window.addNote = function () {
      var vantande = nya.slice(), var_ny = visadNot == null, fore = 0;
      try { fore = (JSON.parse(localStorage.getItem('sf_notes_clean')) || []).length; } catch (e) {}
      nya = [];
      var r = spara0.apply(this, arguments);
      var notes = []; try { notes = JSON.parse(localStorage.getItem('sf_notes_clean')) || []; } catch (e) {}
      if (var_ny && vantande.length) {
        if (notes.length > fore && notes[0]) {
          var id = Number(notes[0].id), idx = lasIdx();
          Promise.all(vantande.map(function (f) { f.note_id = id; return sparaLokal(f); })).then(tom);
          idx[id] = (idx[id] || 0) + vantande.length; sparaIdx(idx);
        } else nya = vantande;          // inget sparades (tomt namn och text) – behåll bilagorna i formuläret
      }
      setTimeout(markeraLista, 0);
      return r;
    };
  }
  if (typeof deleteNote === 'function') {
    var bort0 = deleteNote;
    deleteNote = window.deleteNote = function (id) {
      var fore = 0; try { fore = (JSON.parse(localStorage.getItem('sf_notes_clean')) || []).length; } catch (e) {}
      var r = bort0.apply(this, arguments);
      var efter = fore; try { efter = (JSON.parse(localStorage.getItem('sf_notes_clean')) || []).length; } catch (e) {}
      if (efter < fore) {
        var nid = Number(id);
        bilagorFor(nid).then(function (filer) {
          return Promise.all(filer.map(function (f) { return sparaLokal({ id: f.id, note_id: nid, name: f.name, mime: f.mime, size: f.size, deleted: true }); }));
        }).then(tom);
        var idx = lasIdx(); delete idx[nid]; sparaIdx(idx);
      }
      return r;
    };
  }
  if (typeof renderNotes === 'function') {
    var lista0 = renderNotes;
    renderNotes = window.renderNotes = function () {
      var r = lista0.apply(this, arguments);
      markeraLista(); hamtaMeta(false);
      return r;
    };
  }

  // ---------- stil ----------
  var css = document.createElement('style');
  css.textContent = [
    '.nt-bil{display:flex;flex-direction:column;gap:8px;background:var(--ck-panel);border:1px solid var(--ck-line);border-radius:14px;padding:8px 12px 10px;flex-shrink:0}',
    '.nt-bil-top{display:flex;align-items:center;justify-content:space-between;gap:8px}',
    '.nt-bil-top>span{font:500 10px var(--f-mono);letter-spacing:.08em;text-transform:uppercase;color:var(--ck-mu)}',
    'html body .nt-bil-add{display:inline-flex;align-items:center;gap:4px;height:30px;padding:0 12px;border-radius:999px;border:1px solid var(--ck-line)!important;background:transparent!important;color:var(--ck-tx)!important;font:600 12px var(--f-ui);box-shadow:none!important}',
    '.nt-bil-add .material-symbols-rounded{font-size:17px}',
    // med bilagor får textrutan ge plats så att allt ryms utan att arket scrollar
    'html body .nt-form-panel:has(.nt-bil.har) .nt-f textarea{min-height:72px!important}',
    '.nt-bil-lista{display:flex;gap:8px;overflow-x:auto;scrollbar-width:none}',
    '.nt-bil:not(.har) .nt-bil-lista{display:none}',
    'html body .nt-bil-f{position:relative;flex:0 0 auto;width:64px;height:64px;border-radius:10px;overflow:hidden;border:1px solid var(--ck-line)!important;background:var(--ck-bg)!important;padding:0!important;display:flex;align-items:center;justify-content:center;color:var(--ck-mu)!important;box-shadow:none!important}',
    '.nt-bil-f img{width:100%;height:100%;object-fit:cover}',
    '.nt-bil-f em{position:absolute;left:0;right:0;bottom:0;font:600 8px/1.3 var(--f-ui);font-style:normal;padding:2px 3px;background:rgba(0,0,0,.55);color:#fff;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}',
    '.nt-bil-f.vantar::after{content:"";position:absolute;top:4px;right:4px;width:7px;height:7px;border-radius:50%;background:#c9a24a;box-shadow:0 0 0 2px var(--ck-bg)}',
    '.nt-gem{display:inline-flex;align-items:center;gap:1px;color:var(--ck-mu);font:600 11px var(--f-ui);margin-left:auto;flex-shrink:0}',
    '.nt-gem .material-symbols-rounded{font-size:16px;transform:rotate(45deg)}',
    '.nt-gem+.sa-chip{margin-left:6px}',
    '.nt-bil-ov{position:fixed;inset:0;z-index:9999;background:#0b0b0c;display:flex;flex-direction:column;color:#f2efe8;padding:env(safe-area-inset-top,0) 0 env(safe-area-inset-bottom,0)}',
    '.nt-bil-ov-top{display:flex;align-items:center;gap:8px;padding:12px 14px}',
    '.nt-bil-ov-top b{font:600 15px var(--f-ui);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}',
    '.nt-bil-ov-top small{font:500 11px var(--f-ui);opacity:.6;flex-shrink:0}',
    'html body .nt-bil-ov-x{margin-left:auto;width:38px;height:38px;border-radius:50%;background:rgba(255,255,255,.1)!important;color:#fff!important;border:0!important;font-size:16px;flex-shrink:0}',
    '.nt-bil-ov-kropp{flex:1;overflow:auto;display:flex;align-items:center;justify-content:center;touch-action:pinch-zoom pan-x pan-y}',
    '.nt-bil-ov-kropp img{max-width:100%;max-height:100%;object-fit:contain}',
    '.nt-bil-ov-kropp pre{align-self:flex-start;width:100%;margin:0;padding:16px;white-space:pre-wrap;word-break:break-word;font:500 14px/1.5 var(--f-mono,monospace);color:#f2efe8}',
    '.nt-bil-doc{text-align:center;opacity:.85}.nt-bil-doc .material-symbols-rounded{font-size:56px}.nt-bil-doc p{margin:8px 0 4px;font:600 14px var(--f-ui)}.nt-bil-doc small{opacity:.6}',
    '.nt-bil-fel{padding:24px;text-align:center;opacity:.8}',
    '.nt-bil-ov-knappar{display:flex;gap:10px;padding:12px 14px 16px}',
    'html body .nt-bil-ov-knappar button{flex:1;height:46px;border-radius:14px;border:0!important;background:rgba(255,255,255,.1)!important;color:#fff!important;font:600 14px var(--f-ui);display:flex;align-items:center;justify-content:center;gap:6px;box-shadow:none!important}',
    'html body .nt-bil-ov-knappar button.bort{color:#ff8a7a!important}'
  ].join('\n');
  document.head.appendChild(css);

  window.addEventListener('online', tom);
  document.addEventListener('visibilitychange', function () { if (!document.hidden) tom(); });
  setInterval(tom, 60000);
  setTimeout(function () {
    // rester från nya anteckningar som aldrig sparades
    allaLokala().then(function (a) { a.forEach(function (f) { if (f.note_id === 0) tabortLokal(f.id).catch(function () {}); }); }).catch(function () {});
    tom(); hamtaMeta(true);
  }, 3000);
})();
