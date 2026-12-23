/* Inventario de casa: plano interactivo + búsqueda. Sin servidor; datos vía InvStore. */
(function () {
  'use strict';

  var T = window.InvText, Store = window.InvStore, Seed = window.InvSeed, Plano = window.InvPlano;
  // Escaleras, porche y zonas de fuera: se dibujan para orientarse, pero no son habitaciones.
  var FIXTURES = Seed.fixtures();
  var VB_W = 100, VB_H = 60, MIN_SIZE = 4;
  var SVGNS = 'http://www.w3.org/2000/svg';

  var state = null;
  // view: '3d' (principal) o '2d'; all3d: en 3D, toda la casa en vez de una planta aislada.
  var ui = { floorId: null, roomId: null, query: '', edit: false, focusRoomId: null, view: '3d', all3d: true };
  var drag = null;
  var v3 = null;
  var storageInfo = { persisted: null };
  // Modo nube (Supabase): solo en la versión publicada con js/config.js. Si no, todo es local como siempre.
  var cloud = !!(Store.mode && Store.mode() === 'cloud');
  var remoteDirty = false; // llegó un cambio de otro dispositivo durante un arrastre: se pinta al soltar
  var MIGRATED_KEY = 'inventario-casa:migrado';

  function $(s) { return document.querySelector(s); }
  function uid(p) { return p + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
  function byName(a, b) { return a.name.localeCompare(b.name, 'es'); }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

  function floorsSorted() { return state.floors.slice().sort(function (a, b) { return a.order - b.order; }); }
  function floorById(id) { return state.floors.find(function (f) { return f.id === id; }); }
  function roomById(id) { return state.rooms.find(function (r) { return r.id === id; }); }
  function roomsOf(fid) { return state.rooms.filter(function (r) { return r.floorId === fid; }); }
  function itemsIn(rid) { return state.items.filter(function (i) { return i.roomId === rid; }).sort(byName); }
  function itemsOnFloor(fid) {
    var ids = roomsOf(fid).map(function (r) { return r.id; });
    return state.items.filter(function (i) { return ids.indexOf(i.roomId) !== -1; });
  }

  // Altura de cada planta en la vista 3D. Los datos antiguos no la tienen: se deduce.
  var SEED_LEVELS = { pb: 0, p1: 1, bc: 2, sot: -1 };
  function floorPlace(f) {
    if (f.outdoor) return { level: 0, outdoor: true };
    if (typeof f.level === 'number') return { level: f.level, outdoor: false };
    if (f.id === 'ext') return { level: 0, outdoor: true };
    if (f.id in SEED_LEVELS) return { level: SEED_LEVELS[f.id], outdoor: false };
    var n = T.norm(f.name);
    if (/exterior|jardin|anexo/.test(n)) return { level: 0, outdoor: true };
    if (/sotano|bodega/.test(n)) return { level: -1, outdoor: false };
    if (/baja/.test(n)) return { level: 0, outdoor: false };
    return { level: Math.max(0, (f.order || 1) - 1), outdoor: false };
  }

  function is3d() { return ui.view === '3d' && !!v3 && !ui.edit; }

  // Plantas donde se guardan cosas (el exterior solo con dibujos no cuenta).
  function floorsWithRooms() { return floorsSorted().filter(function (f) { return roomsOf(f.id).length; }); }
  // Al abrir: la planta baja (aunque el sótano vaya antes en las pestañas).
  function defaultFloorId() {
    var fs = floorsSorted();
    var pb = fs.find(function (f) { var p = floorPlace(f); return !p.outdoor && p.level === 0 && roomsOf(f.id).length; });
    return pb ? pb.id : (fs[0] ? fs[0].id : null);
  }

  function persist() {
    if (!state) return Promise.resolve();
    state.updatedAt = new Date().toISOString();
    return Store.save(state).catch(function (err) {
      toast(err && err.userMessage ? err.userMessage : 'No se ha podido guardar en este navegador.');
    });
  }

  function joinEs(list) {
    return list.length <= 1 ? list.join('') : list.slice(0, -1).join(', ') + ' y ' + list[list.length - 1];
  }
  function conflictText(name, fields) {
    return '«' + name + '» lo cambió otra persona a la vez; se queda su cambio de ' + joinEs(fields) + '.';
  }
  function goneText(name) { return '«' + name + '» se ha eliminado en otro dispositivo; no se ha guardado el cambio.'; }

  // ---------- DOM helpers (sin innerHTML: todo el texto va por textContent) ----------
  function el(tag, props, children) {
    var n = document.createElement(tag);
    if (props) Object.keys(props).forEach(function (k) {
      if (k === 'text') n.textContent = props[k];
      else if (k === 'class') n.className = props[k];
      else if (k.slice(0, 2) === 'on') n.addEventListener(k.slice(2), props[k]);
      else n.setAttribute(k, props[k]);
    });
    (children || []).forEach(function (c) { if (c) n.append(c); });
    return n;
  }
  function sv(tag, attrs) {
    var n = document.createElementNS(SVGNS, tag);
    Object.keys(attrs || {}).forEach(function (k) { n.setAttribute(k, attrs[k]); });
    return n;
  }

  var toastTimer = null;
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, ms || 2600);
  }

  // ---------- Plano oficial (croquis de la tasación) ----------
  // Los dibujos de orientación solo encajan con el plano nuevo: con el antiguo no se pintan.
  function fixturesOn() { return !!state && !Plano.hasOldRooms(state); }
  function fixturesOf(fid) { return fixturesOn() ? FIXTURES.filter(function (f) { return f.floorId === fid; }) : []; }

  // «Almacén (Planta baja)»: adonde van las cosas cuya habitación desaparece.
  function almacenText(a) { var f = floorById(a.floorId); return a.name + (f ? ' (' + f.name + ')' : ''); }
  function toAlmacenText(n, a) {
    return (n === 1 ? '1 cosa se ha movido' : n + ' cosas se han movido') + ' a ' + almacenText(a) + '.';
  }

  function applyOfficialPlan(already) {
    var res = Plano.upgrade(state);
    state = res.state;
    ui.roomId = null; ui.focusRoomId = null;
    if (!floorById(ui.floorId)) ui.floorId = null;
    persist();
    render();
    var n = res.stored + (already || 0), a = Plano.almacen(state);
    toast('Plano actualizado con el croquis oficial. ' + (n && a
      ? toAlmacenText(n, a) + ' Su habitación ya no existe en el plano nuevo.'
      : 'Todas las cosas siguen en su habitación.'), 8000);
  }

  // Al cargar: el plano antiguo sin tocar se actualiza solo; uno editado a mano no se toca.
  // Los datos de versiones anteriores con la habitación de migración pasan antes sus cosas al Almacén.
  function checkPlan() {
    if (!state) return;
    var lost = Plano.dropLost(state), n = lost.moved;
    var changed = JSON.stringify(lost.state) !== JSON.stringify(state);
    state = lost.state;
    var st = Plano.status(state);
    if (st === 'legacy') { applyOfficialPlan(n); return; }
    if (changed) {
      persist();
      render();
      var a = Plano.almacen(state);
      if (n && a) toast(toAlmacenText(n, a), 8000);
    }
    if (st === 'custom' && Plano.hasLegacyRooms(state)) {
      toast('Hay un plano nuevo, el del croquis oficial. Para usarlo: «Editar plano» → «Usar el plano oficial».', 8000);
    }
  }

  function askOfficialPlan() {
    if (!confirm('Se cambia el plano por el del croquis oficial. Cada cosa pasa a su habitación nueva; las de habitaciones ' +
      'que ya no existen van al Almacén (Planta baja). No se borra ninguna cosa. ¿Continuar?')) return;
    applyOfficialPlan();
  }

  function countText(n) { return n === 1 ? '1 cosa' : n + ' cosas'; }

  // Cosas de habitaciones que se borran: al Almacén, apuntando de dónde venían.
  function moveToAlmacen(roomIds, a) {
    var n = 0;
    state.items.forEach(function (it) {
      if (roomIds.indexOf(it.roomId) === -1) return;
      var r = roomById(it.roomId), was = r ? 'Antes en «' + r.name + '».' : '';
      if (was && String(it.notes || '').indexOf(was) === -1) it.notes = it.notes ? was + ' ' + it.notes : was;
      it.roomId = a.id;
      n++;
    });
    return n;
  }

  // ---------- Búsqueda ----------
  function search(q) {
    var toks = T.tokens(q);
    if (!toks.length) return [];
    var out = [];
    state.items.forEach(function (it) {
      var r = roomById(it.roomId), f = r && floorById(r.floorId);
      var name = T.norm(it.name), tags = T.norm((it.tags || []).join(' '));
      var rest = T.norm([it.spot, it.notes, r && r.name, f && f.name].join(' '));
      var score = 0;
      for (var i = 0; i < toks.length; i++) {
        var t = toks[i];
        if (name.indexOf(t) !== -1) score += 3;
        else if (tags.indexOf(t) !== -1) score += 2;
        else if (rest.indexOf(t) !== -1) score += 1;
        else return;
      }
      if (name.indexOf(toks[0]) === 0) score += 1;
      out.push({ item: it, room: r, floor: f, score: score });
    });
    out.sort(function (a, b) { return b.score - a.score || byName(a.item, b.item); });
    return out;
  }

  function currentResults() { return ui.query ? search(ui.query) : null; }

  // ---------- Render ----------
  function render() {
    if (!state) return;
    if (!floorById(ui.floorId)) ui.floorId = defaultFloorId();
    if (ui.roomId && !roomById(ui.roomId)) ui.roomId = null;
    var results = currentResults();
    renderFloors(results);
    renderMap(results);
    render3d(results);
    renderPanel(results);
    $('#btnOfficialPlan').hidden = !ui.edit || Plano.status(state) === 'official';
    document.querySelector('.layout').classList.toggle('searching', !!results);
    var sel = document.querySelector('#floors [aria-selected="true"]');
    if (sel && sel.scrollIntoView) sel.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function renderFloors(results) {
    var nav = $('#floors');
    nav.replaceChildren();
    floorsSorted().forEach(function (f) {
      var hits = results ? results.filter(function (r) { return r.floor && r.floor.id === f.id; }).length : 0;
      var b = el('button', {
        type: 'button', role: 'tab', 'aria-selected': String(f.id === ui.floorId && !(is3d() && ui.all3d)), 'data-floor': f.id,
        onclick: function () { showFloor(f.id); }
      }, [document.createTextNode(f.name)]);
      if (hits) b.append(el('span', { class: 'badge', text: String(hits), 'aria-label': hits + ' resultados' }));
      nav.append(b);
    });
  }

  // Tamaño de letra que cabe en la habitación; los nombres largos en cajas estrechas van en dos líneas.
  // Hueco para el nombre: por debajo de una escalera pegada a la pared de arriba de la habitación.
  function labelBox(r, fx) {
    var top = r.y;
    fx.forEach(function (f) {
      if (f.kind !== 'stairs') return;
      var overlapX = f.x < r.x + r.w && r.x < f.x + f.w;
      if (overlapX && f.y <= r.y + 2 && f.y + f.h > top && f.y + f.h < r.y + r.h - 6) top = f.y + f.h;
    });
    return { x: r.x, y: top, w: r.w, h: r.y + r.h - top, name: r.name };
  }

  function labelLines(r) {
    var fit = function (len, rows) { return Math.min(r.h / (3 + rows), (r.w - 2) / Math.max(4, len * 0.56)); };
    var one = fit(r.name.length, 1);
    var sp = r.name.indexOf(' ', Math.floor(r.name.length / 2) - 3);
    if (one < 2.2 && r.name.indexOf(' ') !== -1) {
      if (sp === -1) sp = r.name.lastIndexOf(' ');
      var a = r.name.slice(0, sp), b = r.name.slice(sp + 1), two = fit(Math.max(a.length, b.length), 2);
      if (two > one) return { text: [a, b], fs: clamp(two, 1.4, 3) };
    }
    return { text: [r.name], fs: clamp(one, 1.4, 3) };
  }

  function renderMap(results) {
    var m = $('#map');
    m.replaceChildren();
    m.classList.toggle('editing', ui.edit);
    var hl = {};
    if (results) results.forEach(function (r) { if (r.room) hl[r.room.id] = true; });
    if (ui.focusRoomId) { hl = {}; hl[ui.focusRoomId] = true; }

    // Debajo de las habitaciones: zonas de fuera, contornos y el porche (solo orientación, no se tocan).
    var fx = fixturesOf(ui.floorId);
    m.setAttribute('viewBox', viewBoxOf(fx));
    var ON_TOP = ['stairs', 'well', 'door', 'open', 'part'];
    fx.filter(function (f) { return ON_TOP.indexOf(f.kind) === -1; }).forEach(function (f) {
      if (f.kind === 'car') { m.append(carIcon(f)); return; }
      var g = sv('g', { class: 'fixture ' + f.kind + (f.tone ? ' ' + f.tone : ''), 'data-fixture': f.name, 'aria-hidden': 'true' });
      var kidney = f.shape === 'kidney';
      if (kidney) g.append(sv('path', { d: kidneyPath(f) }));
      else g.append(sv('rect', { x: f.x, y: f.y, width: f.w, height: f.h, rx: f.kind === 'area' ? 1.2 : 0 }));
      if (f.kind === 'area' || f.label) {
        var t = sv('text', kidney ? { x: f.x + f.w / 2, y: f.y + f.h / 2 - 1, 'text-anchor': 'middle' } : { x: f.x + 1.6, y: f.y + 3.2 });
        t.textContent = f.name;
        g.append(t);
      }
      m.append(g);
    });

    var onTopLabels = []; // nombres de las habitaciones bajo una escalera: se pintan encima de los peldaños
    roomsOf(ui.floorId).forEach(function (r) {
      var n = itemsIn(r.id).length;
      var cls = 'room' + (r.guess ? ' guess' : '') + (r.id === ui.roomId ? ' sel' : '') + (hl[r.id] ? ' hl' : '');
      var g = sv('g', { class: cls, 'data-room': r.id, tabindex: '0', role: 'button', 'aria-label': r.name + ', ' + countText(n) });
      // Trozos más de la habitación (el Dormitorio 2 en L): mismo relleno y, encima, la junta tapada (sin tabique).
      var parts = partsOf(r, fx), joints = [];
      g.append(sv('rect', { class: 'box', x: r.x, y: r.y, width: r.w, height: r.h, rx: parts.length ? 0 : 0.8 }));
      parts.forEach(function (p) {
        g.append(sv('rect', { class: 'box', x: p.x, y: p.y, width: p.w, height: p.h, rx: 0 }));
        joints.push(p.joint);
      });
      joints.forEach(function (j) { g.append(sv('line', { class: 'joint', x1: j.x1, y1: j.y1, x2: j.x2, y2: j.y2 })); });
      var lb = labelBox(r, fx), lines = labelLines(lb);
      var fs = lines.fs, cx = lb.x + lb.w / 2, top = lb.y + lb.h / 2 - fs * (0.55 + (lines.text.length - 1) * 0.55);
      var t1 = sv('text', { x: cx, y: top, 'font-size': fs, class: 'name' });
      lines.text.forEach(function (line, i) {
        var ts = sv('tspan', { x: cx, dy: i ? fs * 1.1 : 0 });
        ts.textContent = line;
        t1.append(ts);
      });
      var t2 = sv('text', { x: cx, y: top + fs * (1.3 + (lines.text.length - 1) * 1.1), 'font-size': fs * 0.8, class: 'count' });
      t2.textContent = countText(n);
      g.append(t1, t2);
      if (underStairs(r, fx)) onTopLabels.push({ cls: cls, texts: [t1, t2] });
      if (ui.edit) g.append(sv('rect', { class: 'handle', x: r.x + r.w - 2.4, y: r.y + r.h - 2.4, width: 2.4, height: 2.4, rx: 0.4, 'data-handle': '1' }));
      g.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onRoomActivate(r.id); }
      });
      m.append(g);
    });

    // Encima, sin recibir toques: el paso abierto entre cocina y salón (sin tabique), las
    // escaleras (peldaños cada ~30 cm y una flecha «sube») y la puerta con su giro.
    fx.filter(function (f) { return f.kind === 'open'; }).forEach(function (f) {
      var g = sv('g', { class: 'fixture open', 'data-fixture': f.name, 'aria-hidden': 'true' });
      var ln = { x1: f.x, y1: f.y, x2: f.x + f.w, y2: f.y + f.h };
      g.append(sv('line', Object.assign({ class: 'gap' }, ln)), sv('line', Object.assign({ class: 'seam' }, ln)));
      m.append(g);
    });
    fx.filter(function (f) { return f.kind === 'stairs'; }).forEach(function (f) {
      var g = sv('g', { class: 'fixture stairs', 'data-fixture': f.name, 'data-up': f.up || 'right', 'aria-hidden': 'true' });
      g.append(sv('rect', { x: f.x, y: f.y, width: f.w, height: f.h }));
      var along = f.w >= f.h, len = along ? f.w : f.h, n = Math.max(3, Math.round(len / 2.4));
      for (var i = 1; i < n; i++) {
        var k = len * i / n;
        g.append(sv('line', along ? { x1: f.x + k, y1: f.y, x2: f.x + k, y2: f.y + f.h } : { x1: f.x, y1: f.y + k, x2: f.x + f.w, y2: f.y + k }));
      }
      g.append(stairsArrow(f));
      m.append(g);
    });
    // Hueco de escalera (donde llega una escalera de otra planta): solo el contorno y su nombre.
    fx.filter(function (f) { return f.kind === 'well'; }).forEach(function (f) {
      var g = sv('g', { class: 'fixture well', 'data-fixture': f.name, 'aria-hidden': 'true' });
      g.append(sv('rect', { x: f.x, y: f.y, width: f.w, height: f.h }));
      var cx = f.x + f.w / 2, cy = f.y + f.h / 2, t = sv('text', { x: cx, y: cy, 'text-anchor': 'middle' });
      if (f.h > f.w) t.setAttribute('transform', 'rotate(90 ' + cx + ' ' + cy + ')');
      t.textContent = f.name;
      g.append(t);
      m.append(g);
    });
    onTopLabels.forEach(function (o) {
      var g = sv('g', { class: 'toplabel' + (/ hl/.test(o.cls) ? ' hl' : ''), 'aria-hidden': 'true' });
      o.texts.forEach(function (t) { g.append(t); });
      m.append(g);
    });
    fx.filter(function (f) { return f.kind === 'door'; }).forEach(function (f) {
      var g = sv('g', { class: 'fixture door' + (f.interior ? ' inner' : '') + (f.guess ? ' guess' : ''), 'data-fixture': f.name, 'aria-hidden': 'true' });
      var d = doorGeom(f);
      g.append(sv('line', Object.assign({ class: 'gap' }, d.opening)), sv('line', Object.assign({ class: 'leaf' }, d.leaf)),
        sv('path', { class: 'swing', d: d.swing }));
      m.append(g);
    });

    var f = floorById(ui.floorId);
    var note = f && f.note ? f.note + ' ' : '';
    $('#mapnote').textContent = note + 'Borde discontinuo = sitio o tamaño aproximado.';
  }

  // Los fixtures 'part' de una habitación que siguen pegados a ella (si se mueve a mano, dejan de dibujarse),
  // cada uno con su junta: el tramo de borde que comparten, un poco más corto para no comerse las esquinas.
  function partsOf(r, fx) {
    return fx.filter(function (p) { return p.kind === 'part' && p.roomId === r.id; }).map(function (p) {
      var j = sharedEdge(r, p);
      return j ? Object.assign({ joint: j }, p) : null;
    }).filter(Boolean);
  }
  function sharedEdge(a, b) {
    var e = 0.2, lo, hi;
    if (a.x + a.w === b.x || b.x + b.w === a.x) {
      lo = Math.max(a.y, b.y); hi = Math.min(a.y + a.h, b.y + b.h);
      var x = a.x + a.w === b.x ? b.x : a.x;
      return hi - lo > 2 * e ? { x1: x, y1: lo + e, x2: x, y2: hi - e } : null;
    }
    if (a.y + a.h === b.y || b.y + b.h === a.y) {
      lo = Math.max(a.x, b.x); hi = Math.min(a.x + a.w, b.x + b.w);
      var y = a.y + a.h === b.y ? b.y : a.y;
      return hi - lo > 2 * e ? { x1: lo + e, y1: y, x2: hi - e, y2: y } : null;
    }
    return null;
  }

  function underStairs(r, fx) {
    return fx.some(function (f) { return f.kind === 'stairs' && r.x >= f.x && r.y >= f.y && r.x + r.w <= f.x + f.w && r.y + r.h <= f.y + f.h; });
  }

  // Lo que se ve: la cuadrícula de 100 x 60 y, en el exterior, también las zonas que salen de ella.
  function viewBoxOf(fx) {
    var x0 = 0, y0 = 0, x1 = VB_W, y1 = VB_H;
    fx.forEach(function (f) {
      if (f.x < 0) x0 = Math.min(x0, f.x - 1);
      if (f.y < 0) y0 = Math.min(y0, f.y - 1);
      if (f.x + f.w > VB_W) x1 = Math.max(x1, f.x + f.w + 1);
      if (f.y + f.h > VB_H) y1 = Math.max(y1, f.y + f.h + 1);
    });
    return [x0, y0, x1 - x0, y1 - y0].join(' ');
  }

  // El coche visto desde arriba, a lo largo de y: ruedas, carrocería, parabrisas, techo, luneta,
  // faros delante y pilotos rojos detrás (front: 'down' = el morro en y + h). No recibe toques.
  function carIcon(f) {
    var g = sv('g', { class: 'fixture car', 'data-fixture': f.name, 'aria-hidden': 'true' });
    var down = f.front !== 'up', L = f.h, W = f.w;
    var at = function (t) { return down ? f.y + L - t : f.y + t; }; // t: distancia desde el morro
    var span = function (t0, t1) { return { y: Math.min(at(t0), at(t1)), height: Math.abs(t1 - t0) }; };
    var rect = function (cls, x, w, t0, t1, rx) { return sv('rect', Object.assign({ class: cls, x: x, width: w, rx: rx || 0 }, span(t0, t1))); };
    var trap = function (cls, t0, t1, in0, in1) {
      var p = [[f.x + in0, at(t0)], [f.x + W - in0, at(t0)], [f.x + W - in1, at(t1)], [f.x + in1, at(t1)]];
      return sv('path', { class: cls, d: 'M ' + p.map(function (q) { return q[0].toFixed(2) + ' ' + q[1].toFixed(2); }).join(' L ') + ' Z' });
    };
    // Vista de arriba a escala (f.w x f.h): ruedas pequeñas que asoman un poco, la carrocería redondeada,
    // la cabina más estrecha con su luna delantera y trasera, y faros y pilotos diminutos.
    [L * 0.2, L * 0.81].forEach(function (a) {
      g.append(rect('wheel', f.x - 0.25, 1.3, a - 2.4, a + 2.4, 0.4), rect('wheel', f.x + W - 1.05, 1.3, a - 2.4, a + 2.4, 0.4));
    });
    g.append(rect('body', f.x, W, 0, L, 2.4),
      trap('glass', L * 0.29, L * 0.4, 1.4, 2.2),
      rect('roof', f.x + 2.2, W - 4.4, L * 0.4, L * 0.84, 1),
      trap('glass', L * 0.84, L * 0.92, 2.2, 1.7),
      rect('head', f.x + 1.4, 2.2, 0.3, 0.9, 0.3), rect('head', f.x + W - 3.6, 2.2, 0.3, 0.9, 0.3),
      rect('tail', f.x + 1.4, 2, L - 0.9, L - 0.3, 0.2), rect('tail', f.x + W - 3.4, 2, L - 0.9, L - 0.3, 0.2));
    var t = sv('text', { class: 'tag', x: f.x + W / 2, y: at(L * 0.64), 'text-anchor': 'middle' });
    t.textContent = f.name;
    g.append(t);
    return g;
  }

  // Piscina con forma de alubia: la curva suave por su contorno (seed.js, outline), la misma que en la 3D.
  function kidneyPath(f) {
    var c = Seed.smoothOutline(f), n = function (v) { return v.toFixed(2); };
    return 'M ' + c.start.map(n).join(' ') + c.segs.map(function (s) { return ' C ' + s.map(n).join(' '); }).join('') + ' Z';
  }

  // Flecha «sube» pegada al borde de arriba de la escalera, hacia donde sube (up: 'left' = hacia x);
  // la palabra «sube», en la cola de la flecha.
  function stairsArrow(f) {
    var g = sv('g', { class: 'up' });
    var along = f.w >= f.h, left = (f.up || 'right') === 'left', a = 0.8, head, t;
    if (along) {
      var my = f.y + 1, tail = left ? f.x + f.w - 1 : f.x + 1;
      var from = left ? tail - 4.6 : tail + 4.6, to = left ? f.x + 1.2 : f.x + f.w - 1.2, s = left ? 1 : -1;
      g.append(sv('line', { x1: from, y1: my, x2: to, y2: my }));
      head = [to + s * a * 1.4, my - a, to, my, to + s * a * 1.4, my + a];
      t = sv('text', { x: tail, y: my, 'text-anchor': left ? 'end' : 'start' });
    } else {
      var mx = f.x + 1, tl = left ? f.y + f.h - 1 : f.y + 1;
      var fr = f.down ? tl : left ? tl - 2.4 : tl + 2.4, tt = left ? f.y + 1.2 : f.y + f.h - 1.2, s2 = left ? 1 : -1;
      g.append(sv('line', { x1: mx, y1: fr, x2: mx, y2: tt }));
      head = [mx - a, tt + s2 * a * 1.4, mx, tt, mx + a, tt + s2 * a * 1.4];
      t = f.down ? sv('text', { x: f.x + f.w / 2 + 0.8, y: f.y + f.h / 2, 'text-anchor': 'middle',
        transform: 'rotate(90 ' + (f.x + f.w / 2 + 0.8) + ' ' + (f.y + f.h / 2) + ')' }) : sv('text', { x: mx + 1, y: tl });
    }
    g.append(sv('polyline', { points: head.join(' ') }));
    t.textContent = f.down ? 'baja al sótano' : 'sube';
    g.append(t);
    return g;
  }
  // Puerta: hueco en la pared, hoja abierta hacia dentro y el arco de su giro (geometría en InvSeed.doorGeom).
  function doorGeom(f) {
    var d = Seed.doorGeom(f), h = d.hinge, e = d.end, l = d.leaf, q = d.gap;
    // Sentido del arco de la hoja al hueco: horario en pantalla (sweep 1) si el giro es positivo con y hacia abajo.
    var sweep = (l[0] - h[0]) * (e[1] - h[1]) - (l[1] - h[1]) * (e[0] - h[0]) > 0 ? 1 : 0;
    return {
      opening: { x1: q.x, y1: q.y, x2: q.x + q.w, y2: q.y + q.h },
      leaf: { x1: h[0], y1: h[1], x2: l[0], y2: l[1] },
      swing: 'M ' + l[0] + ' ' + l[1] + ' A ' + d.r + ' ' + d.r + ' 0 0 ' + sweep + ' ' + e[0] + ' ' + e[1]
    };
  }

  // Vista 3D: se genera de las mismas plantas y habitaciones que el plano 2D.
  function render3d(results) {
    var on = is3d();
    $('#view3d').hidden = !on;
    $('#map').toggleAttribute('hidden', on); // en SVG, .hidden no es una propiedad
    $('#viewbar').hidden = ui.edit;
    $('#btnAll').hidden = !on;
    $('#btnAll').setAttribute('aria-pressed', String(on && ui.all3d));
    $('#btnView3d').setAttribute('aria-pressed', String(ui.view === '3d'));
    $('#btnView2d').setAttribute('aria-pressed', String(ui.view === '2d'));
    if (!v3) return;
    v3.setVisible(on);
    if (!on) return;
    var counts = {};
    state.items.forEach(function (i) { counts[i.roomId] = (counts[i.roomId] || 0) + 1; });
    var hl = [];
    if (ui.focusRoomId) hl = [ui.focusRoomId];
    else if (results) results.forEach(function (r) { if (r.room && hl.indexOf(r.room.id) === -1) hl.push(r.room.id); });
    var focus = ui.all3d ? null : (ui.focusRoomId || (results && results[0] && results[0].room.id) || ui.roomId);
    v3.sync({
      floors: floorsSorted().map(function (f) { var p = floorPlace(f); return { id: f.id, name: f.name, level: p.level, outdoor: p.outdoor }; }),
      rooms: state.rooms, fixtures: fixturesOn() ? FIXTURES : [], counts: counts, mode: ui.all3d ? 'all' : 'floor', floorId: ui.floorId,
      selRoomId: ui.roomId, hlRoomIds: hl, focusRoomId: focus
    });
    var f = floorById(ui.floorId);
    var hint = 'Arrastra para girar; rueda o pellizco para acercar; clic derecho o dos dedos para desplazar. Toca una habitación para ver qué hay.';
    $('#mapnote').textContent = !ui.all3d && f && f.note ? f.note + ' ' + hint : hint + ' Las plantas salen del croquis oficial; el exterior es aproximado.';
  }

  function showFloor(id) {
    ui.floorId = id; ui.all3d = false; ui.roomId = null; ui.focusRoomId = null;
    render();
  }

  function setView(v) {
    if (v === '3d' && !v3) { toast('Este navegador no puede mostrar la vista 3D. Se muestra el plano.'); v = '2d'; }
    ui.view = v;
    render();
  }

  function itemRow(it, showWhere) {
    var r = roomById(it.roomId), f = r && floorById(r.floorId);
    var thumb;
    if (it.photo) thumb = el('img', { class: 'thumb', src: it.photo, alt: '' });
    else if (it.photoPath && Store.photoUrl) {
      // Foto en el cubo privado: se pide con la sesión y se muestra como URL local (blob:).
      thumb = el('img', { class: 'thumb', alt: '' });
      Store.photoUrl(it.photoPath).then(function (u) { if (u) thumb.src = u; });
    } else thumb = el('span', { class: 'thumb empty', text: '📦', 'aria-hidden': 'true' });
    var body = el('div', null, [el('div', { class: 'name', text: it.name })]);
    if (showWhere) {
      var where = el('div', { class: 'where' }, [document.createTextNode('📍 ')]);
      where.append(el('b', { text: f ? f.name : '¿?' }), document.createTextNode(' › '), el('b', { text: r ? r.name : '¿?' }));
      if (it.spot) where.append(document.createTextNode(' › ' + it.spot));
      body.append(where);
    } else if (it.spot) {
      body.append(el('div', { class: 'where', text: '📍 ' + it.spot }));
    }
    if ((it.tags && it.tags.length) || it.notes) {
      var extra = el('div', { class: 'extra' });
      (it.tags || []).forEach(function (t) { extra.append(el('span', { class: 'chip', text: t })); });
      if (it.notes) extra.append(document.createTextNode(it.notes));
      body.append(extra);
    }
    var li = el('li', { tabindex: '0', 'data-item': it.id }, [thumb, body, el('span', { text: '›', 'aria-hidden': 'true' })]);
    li.addEventListener('click', function () { openItem(it.id); });
    li.addEventListener('keydown', function (e) { if (e.key === 'Enter') openItem(it.id); });
    return li;
  }

  function renderPanel(results) {
    var p = $('#panel');
    p.replaceChildren();

    if (results) {
      var n = results.length;
      p.append(el('h2', { text: n ? (n === 1 ? '1 resultado' : n + ' resultados') : 'Sin resultados' }));
      if (!n) {
        p.append(el('p', { class: 'muted', text: 'No encuentro «' + ui.query + '». Prueba con otra palabra o guárdalo con «＋ Guardar algo».' }));
        return;
      }
      var top = results[0];
      var ans = 'Está en ' + top.floor.name + ' › ' + top.room.name + (top.item.spot ? ' › ' + top.item.spot : '') + '.';
      p.append(el('p', { class: 'muted answer', text: n === 1 ? ans : 'El primero: ' + ans }));
      var ul = el('ul', { class: 'list results' });
      results.forEach(function (r) {
        var li = itemRow(r.item, true);
        li.addEventListener('mouseenter', function () { showRoom(r.room.id, true); }, { once: false });
        ul.append(li);
      });
      p.append(ul);
      return;
    }

    if (ui.roomId) {
      var room = roomById(ui.roomId), fl = floorById(room.floorId), items = itemsIn(room.id);
      p.append(el('button', { type: 'button', class: 'backlink', text: '‹ ' + fl.name, onclick: function () { ui.roomId = null; render(); } }));
      p.append(el('h2', { text: room.name }));
      p.append(el('p', { class: 'muted', text: countText(items.length) + (room.guess ? ' · sitio aproximado en el plano' : '') }));
      if (items.length) {
        var ul2 = el('ul', { class: 'list' });
        items.forEach(function (it) { ul2.append(itemRow(it, false)); });
        p.append(ul2);
      } else {
        p.append(el('p', { class: 'muted', text: 'Aquí aún no hay nada guardado.' }));
      }
      p.append(el('button', { type: 'button', class: 'primary addhere', text: '＋ Guardar algo aquí', onclick: function () { openItem(null, room.id); } }));
      return;
    }

    if (is3d() && ui.all3d && state.floors.length) {
      p.append(el('h2', { text: 'Toda la casa' }));
      var nf = floorsWithRooms().length;
      p.append(el('p', { class: 'muted', text: countText(state.items.length) + ' en ' + nf + (nf === 1 ? ' planta' : ' plantas') + '. Toca una planta o una habitación para ver qué hay.' }));
      var ulf = el('ul', { class: 'list' });
      floorsWithRooms().forEach(function (fl) {
        var li = el('li', { class: 'roomrow', tabindex: '0', 'data-floorrow': fl.id }, [
          el('span', { class: 'name', text: fl.name }), el('span', { class: 'n', text: countText(itemsOnFloor(fl.id).length) })
        ]);
        li.addEventListener('click', function () { showFloor(fl.id); });
        li.addEventListener('keydown', function (e) { if (e.key === 'Enter') showFloor(fl.id); });
        ulf.append(li);
      });
      p.append(ulf);
      return;
    }

    var f = floorById(ui.floorId);
    if (!f) { p.append(el('p', { class: 'muted', text: 'No hay plantas. Crea una con «Editar plano».' })); return; }
    var rooms = roomsOf(f.id).slice().sort(byName);
    p.append(el('h2', { text: f.name }));
    if (!rooms.length && fixturesOf(f.id).length) {
      p.append(el('p', { class: 'muted', text: 'Aquí no se guardan cosas: el jardín, la piscina y el aparcamiento se dibujan solo para orientarse.' }));
      return;
    }
    p.append(el('p', { class: 'muted', text: countText(itemsOnFloor(f.id).length) + ' en ' + rooms.length + (rooms.length === 1 ? ' habitación' : ' habitaciones') + '. Toca una habitación para ver qué hay.' }));
    var ul3 = el('ul', { class: 'list' });
    rooms.forEach(function (r) {
      var li = el('li', { class: 'roomrow', tabindex: '0', 'data-roomrow': r.id }, [
        el('span', { class: 'name', text: r.name }), el('span', { class: 'n', text: countText(itemsIn(r.id).length) })
      ]);
      li.addEventListener('click', function () { selectRoom(r.id); });
      li.addEventListener('keydown', function (e) { if (e.key === 'Enter') selectRoom(r.id); });
      ul3.append(li);
    });
    p.append(ul3);
  }

  function selectRoom(id) {
    var room = roomById(id);
    if (room) ui.floorId = room.floorId;
    ui.all3d = false;
    ui.roomId = id;
    ui.focusRoomId = null;
    if (ui.query) { ui.query = ''; $('#q').value = ''; }
    render();
    if (window.matchMedia('(max-width: 760px)').matches) $('#panel').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function showRoom(roomId, keepQuery) {
    var r = roomById(roomId);
    if (!r) return;
    if (ui.floorId !== r.floorId || ui.focusRoomId !== roomId) {
      ui.floorId = r.floorId;
      ui.all3d = false;
      ui.focusRoomId = roomId;
      if (keepQuery) { var res = currentResults(); renderFloors(res); renderMap(res); render3d(res); }
      else render();
    }
  }

  function onRoomActivate(id) {
    if (ui.edit) openRoom(id); else selectRoom(id);
  }

  // ---------- Búsqueda en vivo ----------
  function onSearch() {
    ui.query = $('#q').value.trim();
    ui.focusRoomId = null;
    ui.roomId = null;
    var res = currentResults();
    if (res && res.length) {
      var onThis = res.some(function (r) { return r.floor.id === ui.floorId; });
      if (!onThis || res[0].floor.id !== ui.floorId) ui.floorId = res[0].floor.id;
      ui.all3d = false;
    }
    render();
  }

  // ---------- Edición del plano (arrastrar / redimensionar) ----------
  function svgPoint(evt) {
    var m = $('#map'), pt = m.createSVGPoint();
    pt.x = evt.clientX; pt.y = evt.clientY;
    return pt.matrixTransform(m.getScreenCTM().inverse());
  }

  function onMapDown(e) {
    var g = e.target.closest && e.target.closest('.room');
    if (!g) return;
    if (!ui.edit) return; // fuera de edición, el toque lo gestiona el evento click
    var r = roomById(g.getAttribute('data-room'));
    e.preventDefault();
    var p = svgPoint(e);
    drag = { id: r.id, mode: e.target.getAttribute('data-handle') ? 'resize' : 'move', sx: p.x, sy: p.y,
      ox: r.x, oy: r.y, ow: r.w, oh: r.h, moved: false, pid: e.pointerId };
    $('#map').setPointerCapture(e.pointerId);
  }

  function onMapMove(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    var r = roomById(drag.id), p = svgPoint(e);
    var dx = p.x - drag.sx, dy = p.y - drag.sy;
    if (Math.abs(dx) + Math.abs(dy) > 0.8) drag.moved = true;
    if (!drag.moved) return;
    if (drag.mode === 'move') {
      r.x = clamp(Math.round(drag.ox + dx), 0, VB_W - r.w);
      r.y = clamp(Math.round(drag.oy + dy), 0, VB_H - r.h);
    } else {
      r.w = clamp(Math.round(drag.ow + dx), MIN_SIZE, VB_W - r.x);
      r.h = clamp(Math.round(drag.oh + dy), MIN_SIZE, VB_H - r.y);
    }
    renderMap(currentResults());
  }

  function onMapUp(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    var d = drag;
    drag = null;
    if (d.moved) persist();
    if (remoteDirty) { remoteDirty = false; render(); }
    if (!d.moved) openRoom(d.id);
  }

  function setEdit(on) {
    ui.edit = on;
    $('#btnEdit').setAttribute('aria-pressed', String(on));
    $('#editbar').hidden = !on;
    render();
  }

  // ---------- Diálogo de cosa ----------
  // itemOrig: lo que mostraba el diálogo al abrirse; al guardar solo se escriben los campos tocados (D6).
  var editingItemId = null, pendingPhoto = '', pendingPhotoPath = '', photoJob = 0, previewJob = 0, itemOrig = null;

  function photoBusy(on) {
    var b = $('#itemSave');
    b.disabled = on;
    b.textContent = on ? 'Preparando foto…' : 'Guardar';
  }

  // withRooms: solo plantas con habitaciones (al guardar una cosa no se ofrece el exterior de dibujos).
  function fillFloorSelect(sel, selected, withRooms) {
    sel.replaceChildren();
    (withRooms ? floorsWithRooms() : floorsSorted()).forEach(function (f) {
      var o = el('option', { value: f.id, text: f.name });
      if (f.id === selected) o.selected = true;
      sel.append(o);
    });
  }
  function fillRoomSelect(sel, floorId, selected) {
    sel.replaceChildren();
    roomsOf(floorId).slice().sort(byName).forEach(function (r) {
      var o = el('option', { value: r.id, text: r.name });
      if (r.id === selected) o.selected = true;
      sel.append(o);
    });
  }
  // src: foto como data: URL (nueva o local); path: foto ya guardada en la nube.
  function setPhoto(src, path) {
    pendingPhoto = src || '';
    pendingPhotoPath = path || '';
    var img = $('#photoPreview'), job = ++previewJob;
    var has = !!(pendingPhoto || pendingPhotoPath);
    img.hidden = !has;
    if (pendingPhoto) img.src = pendingPhoto;
    else {
      img.removeAttribute('src');
      if (pendingPhotoPath && Store.photoUrl) Store.photoUrl(pendingPhotoPath).then(function (u) { if (u && job === previewJob) img.src = u; });
    }
    $('#photoRemove').hidden = !has;
  }

  function itemFields(it) {
    return { name: it.name, roomId: it.roomId, spot: it.spot || '', notes: it.notes || '', tags: JSON.stringify(it.tags || []),
      photo: it.photo || '', photoPath: it.photoPath || '' };
  }

  function openItem(id, roomId) {
    if (!state.rooms.length) { toast('Primero crea una habitación con «Editar plano».'); return; }
    var it = id ? state.items.find(function (i) { return i.id === id; }) : null;
    editingItemId = it ? it.id : null;
    var rid = it ? it.roomId : (roomId || ui.roomId || ui.focusRoomId || (roomsOf(ui.floorId)[0] || state.rooms[0]).id);
    var r = roomById(rid) || state.rooms[0];
    var f = $('#itemForm');
    $('#itemTitle').textContent = it ? 'Editar' : 'Guardar algo';
    f.elements.name.value = it ? it.name : '';
    f.elements.spot.value = it ? (it.spot || '') : '';
    f.elements.tags.value = it ? (it.tags || []).join(', ') : '';
    f.elements.notes.value = it ? (it.notes || '') : '';
    fillFloorSelect(f.elements.floor, r.floorId, true);
    fillRoomSelect(f.elements.room, r.floorId, r.id);
    setPhoto(it ? it.photo : '', it ? it.photoPath : '');
    itemOrig = it ? itemFields(it) : null;
    photoJob++;
    photoBusy(false);
    $('#photoInput').value = '';
    $('#itemDelete').hidden = !it;
    $('#itemDlg').showModal();
    f.elements.name.focus();
  }

  function saveItem() {
    var f = $('#itemForm');
    var name = f.elements.name.value.trim();
    if (!name || !f.elements.room.value) return false;
    var now = new Date().toISOString();
    var data = {
      name: name, roomId: f.elements.room.value, spot: f.elements.spot.value.trim(), notes: f.elements.notes.value.trim(),
      tags: f.elements.tags.value.split(',').map(function (s) { return s.trim(); }).filter(Boolean),
      photo: pendingPhoto, updatedAt: now
    };
    if (cloud) data.photoPath = pendingPhotoPath;
    var lost = [], it = null;
    if (editingItemId) {
      it = state.items.find(function (i) { return i.id === editingItemId; });
      if (!it) { render(); toast(goneText(name)); return false; }
      // Solo los campos que cambió el usuario; si otro los cambió mientras tanto, se queda lo suyo.
      var o = itemOrig || itemFields(it), cur = itemFields(it);
      var form = { name: data.name, roomId: data.roomId, spot: data.spot, notes: data.notes, tags: JSON.stringify(data.tags),
        photo: data.photo, photoPath: cloud ? data.photoPath : o.photoPath };
      [['name', 'nombre'], ['roomId', 'habitación'], ['spot', 'sitio'], ['notes', 'notas'], ['tags', 'etiquetas'], ['photo', 'foto']].forEach(function (fd) {
        var k = fd[0], changed, remote;
        if (k === 'photo') {
          changed = form.photo !== o.photo || form.photoPath !== o.photoPath;
          // Misma foto local con ruta nueva = nuestra propia subida, no un cambio de otro.
          remote = cur.photo !== o.photo || (cur.photoPath !== o.photoPath && !(cur.photo && cur.photo === o.photo));
        } else {
          changed = form[k] !== o[k];
          remote = cur[k] !== o[k];
        }
        if (!changed) return;
        if (remote) { lost.push(fd[1]); return; }
        if (k === 'photo') { it.photo = data.photo; if (cloud) it.photoPath = data.photoPath; }
        else if (k === 'tags') it.tags = data.tags;
        else it[k] = data[k];
      });
      it.updatedAt = now;
    } else {
      data.id = uid('it'); data.createdAt = now;
      state.items.push(data);
      it = data;
    }
    var r = roomById(it.roomId);
    persist();
    if (!ui.query) { ui.floorId = r.floorId; ui.roomId = r.id; }
    render();
    toast(lost.length ? conflictText(it.name, lost) : 'Guardado en ' + floorById(r.floorId).name + ' › ' + r.name + '.');
    return true;
  }

  function resizePhoto(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file), img = new Image();
      img.onload = function () {
        var max = 1024, s = Math.min(1, max / Math.max(img.width, img.height));
        var c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.75));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('imagen')); };
      img.src = url;
    });
  }

  // ---------- Diálogo de habitación ----------
  var editingRoomId = null, roomOrig = null;

  function openRoom(id) {
    var r = roomById(id);
    editingRoomId = id;
    roomOrig = { name: r.name, floorId: r.floorId, guess: !!r.guess };
    var f = $('#roomForm');
    f.elements.name.value = r.name;
    fillFloorSelect(f.elements.floor, r.floorId);
    f.elements.guess.checked = !!r.guess;
    $('#roomDlg').showModal();
    f.elements.name.focus();
  }

  function addRoom() {
    if (!ui.floorId) { toast('Crea antes una planta.'); return; }
    var r = { id: uid('room'), floorId: ui.floorId, name: 'Nueva habitación', x: 40, y: 22, w: 20, h: 16, guess: true };
    state.rooms.push(r);
    persist();
    render();
    openRoom(r.id);
  }

  // ---------- Diálogo de planta ----------
  var editingFloorId = null, floorOrig = null;

  function levelValue(f) { var p = floorPlace(f); return p.outdoor ? 'ext' : String(clamp(p.level, -2, 4)); }

  function openFloor(id) {
    var f = id ? floorById(id) : null;
    editingFloorId = f ? f.id : null;
    floorOrig = f ? { name: f.name, note: f.note || '', order: f.order, level: levelValue(f) } : null;
    var form = $('#floorForm');
    $('#floorTitle').textContent = f ? 'Planta' : 'Nueva planta';
    form.elements.name.value = f ? f.name : '';
    form.elements.note.value = f ? (f.note || '') : '';
    form.elements.order.value = f ? f.order : (state.floors.reduce(function (m, x) { return Math.max(m, x.order); }, 0) + 1);
    var place = f ? floorPlace(f) : { level: state.floors.reduce(function (m, x) { var p = floorPlace(x); return p.outdoor ? m : Math.max(m, p.level + 1); }, 0), outdoor: false };
    form.elements.level.value = place.outdoor ? 'ext' : String(clamp(place.level, -2, 4));
    $('#floorDelete').hidden = !f;
    $('#floorDlg').showModal();
    form.elements.name.focus();
  }

  // ---------- Exportar / importar ----------
  function exportJson() {
    var data = JSON.parse(JSON.stringify(state));
    if (!cloud) { downloadJson(data); return; }
    // En la nube las fotos están en el cubo privado: se descargan para que la copia sea completa.
    toast('Preparando la copia…');
    Promise.all(data.items.map(function (i) {
      var p = i.photoPath;
      delete i.photoPath;
      if (i.photo || !p) return null;
      return Store.photoDataUrl(p).then(function (u) { i.photo = u || ''; });
    })).then(function () { downloadJson(data); });
  }

  function downloadJson(data) {
    data.app = 'inventario-casa';
    data.version = 1;
    data.exportedAt = new Date().toISOString();
    var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    var a = el('a', { href: URL.createObjectURL(blob), download: 'inventario-casa-' + data.exportedAt.slice(0, 10) + '.json' });
    document.body.append(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    toast('Copia exportada.');
  }

  function str(v, max) { return typeof v === 'string' ? v.slice(0, max) : ''; }
  function num(v, lo, hi, d) { v = Number(v); return isFinite(v) ? clamp(v, lo, hi) : d; }

  // Valida y limpia un JSON importado. Devuelve el estado o lanza un Error con el motivo.
  function cleanImport(d) {
    if (!d || !Array.isArray(d.floors) || !Array.isArray(d.rooms) || !Array.isArray(d.items)) throw new Error('El archivo no es una copia de este inventario.');
    var floors = d.floors.filter(function (f) { return f && typeof f.id === 'string' && typeof f.name === 'string'; })
      .map(function (f, i) {
        var o = { id: str(f.id, 80), name: str(f.name, 60), order: num(f.order, 0, 999, i + 1), note: str(f.note, 400) };
        if (typeof f.level === 'number' && isFinite(f.level)) o.level = Math.round(clamp(f.level, -2, 4));
        if (typeof f.outdoor === 'boolean') o.outdoor = f.outdoor;
        return o;
      });
    var fids = floors.map(function (f) { return f.id; });
    var rooms = d.rooms.filter(function (r) { return r && typeof r.id === 'string' && typeof r.name === 'string' && fids.indexOf(r.floorId) !== -1; })
      .map(function (r) {
        var w = num(r.w, MIN_SIZE, VB_W, 20), h = num(r.h, MIN_SIZE, VB_H, 16);
        return { id: str(r.id, 80), floorId: r.floorId, name: str(r.name, 60), x: num(r.x, 0, VB_W - w, 0), y: num(r.y, 0, VB_H - h, 0), w: w, h: h, guess: !!r.guess };
      });
    var rids = rooms.map(function (r) { return r.id; });
    var items = d.items.filter(function (i) { return i && typeof i.id === 'string' && typeof i.name === 'string' && rids.indexOf(i.roomId) !== -1; })
      .map(function (i) {
        var photo = typeof i.photo === 'string' && /^data:image\/(jpeg|png|webp|gif);base64,/.test(i.photo) ? i.photo : '';
        return {
          id: str(i.id, 80), name: str(i.name, 120), roomId: i.roomId, spot: str(i.spot, 120), notes: str(i.notes, 1000),
          tags: Array.isArray(i.tags) ? i.tags.filter(function (t) { return typeof t === 'string'; }).map(function (t) { return t.slice(0, 40); }) : [],
          photo: photo, demo: !!i.demo, createdAt: str(i.createdAt, 40), updatedAt: str(i.updatedAt, 40)
        };
      });
    if (!floors.length) throw new Error('La copia no tiene plantas.');
    var dropped = (d.items.length - items.length) + (d.rooms.length - rooms.length);
    return { state: { app: 'inventario-casa', version: 1, updatedAt: new Date().toISOString(), floors: floors, rooms: rooms, items: items }, dropped: dropped };
  }

  function importFile(file) {
    var reader = new FileReader();
    reader.onload = function () {
      var res;
      try { res = cleanImport(JSON.parse(reader.result)); }
      catch (err) { toast(err instanceof SyntaxError ? 'El archivo no es un JSON válido.' : err.message); return; }
      var s = res.state;
      var what = cloud ? 'todo el inventario compartido (lo que ven los otros móviles y Alexa)' : 'todo lo de este navegador';
      if (!confirm('Esto sustituye ' + what + ' por la copia (' + s.items.length + ' cosas, ' + s.rooms.length + ' habitaciones). ¿Continuar?')) return;
      state = s;
      ui.roomId = null; ui.focusRoomId = null;
      persist().then(function () {
        render();
        toast('Copia importada' + (res.dropped ? ' (' + res.dropped + ' entradas incompletas ignoradas)' : '') + '.');
        checkPlan();
      });
    };
    reader.readAsText(file);
  }

  // ---------- Eventos ----------
  function wire() {
    var q = $('#q');
    q.addEventListener('input', onSearch);
    q.addEventListener('keydown', function (e) { if (e.key === 'Escape') { q.value = ''; onSearch(); } });

    var m = $('#map');
    m.addEventListener('click', function (e) {
      var g = !ui.edit && e.target.closest && e.target.closest('.room');
      if (g) selectRoom(g.getAttribute('data-room'));
    });
    m.addEventListener('pointerdown', onMapDown);
    m.addEventListener('pointermove', onMapMove);
    m.addEventListener('pointerup', onMapUp);
    m.addEventListener('pointercancel', function () { drag = null; render(); });

    $('#btnEdit').addEventListener('click', function () { setEdit(!ui.edit); });
    $('#btnDoneEdit').addEventListener('click', function () { setEdit(false); });
    $('#btnAddRoom').addEventListener('click', addRoom);
    $('#btnAddFloor').addEventListener('click', function () { openFloor(null); });
    $('#btnOfficialPlan').addEventListener('click', askOfficialPlan);
    $('#btnEditFloor').addEventListener('click', function () { if (ui.floorId) openFloor(ui.floorId); });
    $('#fab').addEventListener('click', function () { openItem(null); });
    $('#btnMenu').addEventListener('click', function () { renderDataInfo(); $('#menuDlg').showModal(); });
    $('#btnView3d').addEventListener('click', function () { setView('3d'); });
    $('#btnView2d').addEventListener('click', function () { setView('2d'); });
    $('#btnAll').addEventListener('click', function () { ui.all3d = true; ui.roomId = null; ui.focusRoomId = null; render(); });

    // Cosa
    var itemForm = $('#itemForm');
    itemForm.elements.floor.addEventListener('change', function () { fillRoomSelect(itemForm.elements.room, itemForm.elements.floor.value); });
    $('#itemDlg').addEventListener('close', function () {
      if ($('#itemDlg').returnValue === 'save') saveItem();
      $('#itemDlg').returnValue = '';
    });
    $('#photoInput').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      if (!file) return;
      var job = ++photoJob;
      photoBusy(true);
      resizePhoto(file).then(function (src) { if (job === photoJob) setPhoto(src, ''); })
        .catch(function () { if (job === photoJob) toast('No se ha podido leer la foto.'); })
        .then(function () { if (job === photoJob) photoBusy(false); });
    });
    $('#photoRemove').addEventListener('click', function () { setPhoto('', ''); });
    $('#itemDelete').addEventListener('click', function () {
      var it = state.items.find(function (i) { return i.id === editingItemId; });
      if (!it || !confirm('¿Eliminar «' + it.name + '»?')) return;
      state.items = state.items.filter(function (i) { return i.id !== it.id; });
      persist();
      $('#itemDlg').close('cancel');
      render();
      toast('Eliminado.');
    });

    // Habitación
    $('#roomDlg').addEventListener('close', function () {
      var dlg = $('#roomDlg'), f = $('#roomForm'), r = roomById(editingRoomId);
      if (dlg.returnValue === 'save' && r) {
        // Solo lo que cambió el usuario; si otro lo cambió mientras tanto, se queda lo suyo (D6).
        var o = roomOrig || { name: r.name, floorId: r.floorId, guess: !!r.guess }, lost = [];
        var name = f.elements.name.value.trim() || o.name;
        if (name !== o.name) { if (r.name !== o.name) lost.push('nombre'); else r.name = name; }
        var guess = f.elements.guess.checked;
        if (guess !== o.guess) { if (!!r.guess !== o.guess) lost.push('aproximado'); else r.guess = guess; }
        var fid = f.elements.floor.value;
        if (fid !== o.floorId) { if (r.floorId !== o.floorId) lost.push('planta'); else { r.floorId = fid; ui.floorId = r.floorId; } }
        persist();
        render();
        if (lost.length) toast(conflictText(r.name, lost));
      } else if (dlg.returnValue === 'save' && roomOrig) {
        toast(goneText(roomOrig.name));
      }
      dlg.returnValue = '';
    });
    $('#roomDelete').addEventListener('click', function () {
      var r = roomById(editingRoomId);
      if (!r) return;
      var n = itemsIn(r.id).length, a = Plano.almacen(state);
      // Sus cosas van al Almacén; sin Almacén (o si es el propio Almacén) no se puede borrar con cosas.
      if (n && (!a || a.id === r.id)) { toast('«' + r.name + '» tiene ' + countText(n) + '. Muévelas o bórralas antes.'); return; }
      if (!confirm('¿Eliminar la habitación «' + r.name + '»?' + (n ? ' Sus ' + countText(n) + ' pasan a ' + almacenText(a) + '.' : ''))) return;
      var moved = n ? moveToAlmacen([r.id], a) : 0;
      state.rooms = state.rooms.filter(function (x) { return x.id !== r.id; });
      persist();
      $('#roomDlg').close('cancel');
      render();
      if (moved) toast(toAlmacenText(moved, a), 6000);
    });

    // Planta
    $('#floorDlg').addEventListener('close', function () {
      var dlg = $('#floorDlg'), form = $('#floorForm');
      if (dlg.returnValue === 'save') {
        var name = form.elements.name.value.trim();
        var f = editingFloorId ? floorById(editingFloorId) : null;
        if (name && editingFloorId && !f) toast(goneText(floorOrig ? floorOrig.name : name));
        else if (name) {
          var note = form.elements.note.value.trim(), lv = form.elements.level.value;
          var order = num(form.elements.order.value, 0, 999, state.floors.length);
          var setLevel = function () { f.outdoor = lv === 'ext'; f.level = f.outdoor ? 0 : num(lv, -2, 4, 0); };
          var lost = [];
          if (!f) {
            f = { id: uid('floor') }; state.floors.push(f);
            f.name = name; f.note = note; f.order = order; setLevel();
          } else {
            // Solo lo que cambió el usuario; si otro lo cambió mientras tanto, se queda lo suyo (D6).
            var o = floorOrig || { name: f.name, note: f.note || '', order: f.order, level: levelValue(f) };
            if (name !== o.name) { if (f.name !== o.name) lost.push('nombre'); else f.name = name; }
            if (note !== o.note) { if ((f.note || '') !== o.note) lost.push('nota'); else f.note = note; }
            if (order !== o.order) { if (f.order !== o.order) lost.push('posición'); else f.order = order; }
            if (lv !== o.level) { if (levelValue(f) !== o.level) lost.push('altura'); else setLevel(); }
          }
          ui.floorId = f.id; ui.roomId = null;
          persist();
          render();
          if (lost.length) toast(conflictText(f.name, lost));
        }
      }
      dlg.returnValue = '';
    });
    $('#floorDelete').addEventListener('click', function () {
      var f = floorById(editingFloorId);
      if (!f) return;
      var n = itemsOnFloor(f.id).length, a = Plano.almacen(state);
      if (n && (!a || a.floorId === f.id)) { toast('«' + f.name + '» tiene ' + countText(n) + '. Muévelas o bórralas antes.'); return; }
      if (!confirm('¿Eliminar la planta «' + f.name + '» y sus habitaciones?' + (n ? ' Sus ' + countText(n) + ' pasan a ' + almacenText(a) + '.' : ''))) return;
      var moved = n ? moveToAlmacen(roomsOf(f.id).map(function (r) { return r.id; }), a) : 0;
      state.rooms = state.rooms.filter(function (r) { return r.floorId !== f.id; });
      state.floors = state.floors.filter(function (x) { return x.id !== f.id; });
      ui.floorId = null; ui.roomId = null;
      persist();
      $('#floorDlg').close('cancel');
      render();
      if (moved) toast(toAlmacenText(moved, a), 6000);
    });

    // Datos
    $('#btnExport').addEventListener('click', exportJson);
    $('#btnImport').addEventListener('click', function () { $('#importFile').click(); });
    $('#importFile').addEventListener('change', function (e) {
      var file = e.target.files && e.target.files[0];
      $('#menuDlg').close();
      if (file) importFile(file);
      e.target.value = '';
    });
    $('#btnUploadLocal').addEventListener('click', uploadLocal);
    $('#btnSignOut').addEventListener('click', function () {
      $('#menuDlg').close();
      Store.signOut().then(function () { state = null; showLogin(''); });
    });
    $('#loginForm').addEventListener('submit', onLogin);
    $('#btnClearDemo').addEventListener('click', function () {
      var n = state.items.filter(function (i) { return i.demo; }).length;
      if (!n) { toast('No quedan cosas de ejemplo.'); return; }
      if (!confirm('¿Borrar las ' + n + ' cosas de ejemplo? Lo que hayas guardado tú se queda.')) return;
      state.items = state.items.filter(function (i) { return !i.demo; });
      persist();
      $('#menuDlg').close();
      render();
      toast('Ejemplos borrados.');
    });
  }

  // Dónde viven los datos (revisión #1) y si el navegador los conserva (revisión #2).
  function renderDataInfo() {
    if (cloud) {
      var ses = Store.session();
      $('#dataIntro').textContent = 'El inventario está en la nube y lo compartís los dos móviles, el PC y Alexa. Exporta de vez en cuando para tener una copia.';
      $('#dataWhere').textContent = 'Datos compartidos en la nube (Supabase) con la cuenta ' + (ses && ses.email ? ses.email : '¿?') + '.';
      $('#dataPersist').textContent = 'Este dispositivo guarda una copia para verla sin conexión; los cambios sin conexión se mandan al volver la red si no cierras la app.';
      return;
    }
    var where;
    var standalone = window.matchMedia && window.matchMedia('(display-mode: standalone)').matches;
    if (location.protocol === 'file:') where = 'Abierta como archivo (doble clic en index.html). Estos datos son distintos de los de la app instalada o de http://127.0.0.1:8765; para pasarlos, exporta aquí e importa allí.';
    else if (standalone) where = 'App instalada (' + location.host + ').';
    else where = 'Navegador, en ' + location.origin + '.';
    $('#dataWhere').textContent = 'Datos guardados en: ' + where + ' Almacén: ' + (Store.backend ? Store.backend() : 'IndexedDB') + '.';
    var p = storageInfo.persisted;
    $('#dataPersist').textContent = p === true ? 'El navegador conserva estos datos aunque le falte espacio.'
      : p === false ? 'El navegador podría borrarlos si se queda sin espacio. Exporta una copia de vez en cuando.'
      : 'Este navegador no permite pedir que se conserven. Exporta una copia de vez en cuando.';
  }

  function askPersist() {
    var st = navigator.storage;
    if (!st || !st.persist || !st.persisted) return;
    st.persisted().then(function (p) { return p || st.persist(); })
      .then(function (p) { storageInfo.persisted = !!p; })
      .catch(function () { storageInfo.persisted = null; });
  }

  // ---------- Modo nube: inicio de sesión, migración y cambios de otros dispositivos ----------
  function showLogin(msg) {
    document.body.removeAttribute('data-ready');
    ['#itemDlg', '#roomDlg', '#floorDlg', '#menuDlg'].forEach(function (s) { var d = $(s); if (d.open) d.close('cancel'); });
    $('#login').hidden = false;
    $('#loginError').textContent = msg || '';
    $('#loginBtn').disabled = false;
    $('#loginBtn').textContent = 'Entrar';
    $('#loginPassword').value = '';
    $('#loginEmail').focus();
  }

  function onLogin(e) {
    e.preventDefault();
    var email = $('#loginEmail').value.trim(), pw = $('#loginPassword').value, b = $('#loginBtn');
    if (!email || !pw) { $('#loginError').textContent = 'Escribe tu correo y tu contraseña.'; return; }
    b.disabled = true;
    b.textContent = 'Entrando…';
    $('#loginError').textContent = '';
    Store.signIn(email, pw).then(function () {
      $('#login').hidden = true;
      $('#loginPassword').value = '';
      loadCloud();
    }, function (err) {
      b.disabled = false;
      b.textContent = 'Entrar';
      $('#loginError').textContent = err && err.userMessage ? err.userMessage : 'No se ha podido iniciar sesión.';
    });
  }

  // Primera vez con la nube vacía: subir lo de este navegador (si hay) o empezar con el plano inicial.
  function migrate(s) {
    if (s.floors.length) return Promise.resolve(s);
    var done = false;
    try { done = localStorage.getItem(MIGRATED_KEY) === '1'; } catch (e) { done = false; }
    if (done) return Promise.resolve(s);
    return Store.localSnapshot().then(function (loc) {
      var next = null;
      if (loc && Array.isArray(loc.floors) && loc.floors.length) {
        var c = null;
        try { c = cleanImport(loc).state; } catch (e) { c = null; }
        if (c && confirm('La nube está vacía. ¿Subo el inventario de este navegador (' + countText(c.items.length) + ' en ' + c.rooms.length +
          ' habitaciones)? Si dices que no, se empieza con el plano inicial.')) next = c;
      }
      state = next || Seed.fresh();
      return Store.save(state).then(function () {
        try { localStorage.setItem(MIGRATED_KEY, '1'); } catch (e) { /* sin localStorage: puede volver a preguntar */ }
        toast('Inventario subido a la nube.');
      }, function (err) { toast(err && err.userMessage ? err.userMessage : 'No se ha podido subir el inventario.'); })
        .then(function () { return state; });
    });
  }

  function loadCloud() {
    document.body.removeAttribute('data-ready');
    return Store.load().then(migrate).then(function (s) {
      state = s;
      ui.roomId = null; ui.focusRoomId = null;
      Store.subscribe(applyRemote, toast);
      render();
      checkPlan();
      document.body.setAttribute('data-ready', '1');
    }).catch(function (err) {
      if (!Store.session()) return; // la sesión caducó: ya se muestra el inicio de sesión
      showLogin(err && err.userMessage ? err.userMessage : 'No se ha podido cargar el inventario.');
    });
  }

  // Un cambio de otro dispositivo (o de Alexa): se aplica por id y se repinta (también la 3D).
  function applyRemote(ch) {
    if (!state || !state[ch.table]) return;
    var list = state[ch.table];
    if (ch.type === 'delete') {
      state[ch.table] = list.filter(function (x) { return x.id !== ch.id; });
    } else {
      var row = ch.row, cur = list.find(function (x) { return x.id === row.id; });
      if (!cur) {
        var o = JSON.parse(JSON.stringify(row));
        if (ch.table === 'items') o.photo = '';
        list.push(o);
      } else {
        var keys = ch.fields || Object.keys(row).filter(function (k) { return k !== 'id'; });
        if (ch.table === 'items' && keys.indexOf('photoPath') !== -1 && (cur.photoPath || '') !== row.photoPath) cur.photo = '';
        if (!ch.fields && ch.table === 'floors') ['level', 'outdoor'].forEach(function (k) { if (!(k in row)) delete cur[k]; });
        keys.forEach(function (k) {
          if (k in row) cur[k] = JSON.parse(JSON.stringify(row[k]));
          else delete cur[k];
        });
      }
    }
    if (drag) { remoteDirty = true; return; }
    render();
  }

  // Añade a la nube lo de este navegador que no está en ella (por id). No borra nada.
  function uploadLocal() {
    Store.localSnapshot().then(function (loc) {
      var c = null;
      try { c = loc && Array.isArray(loc.floors) ? cleanImport(loc).state : null; } catch (e) { c = null; }
      if (!c || !state) { toast('Este navegador no tiene un inventario propio que subir.'); return; }
      var missing = function (list) { return function (x) { return !list.some(function (y) { return y.id === x.id; }); }; };
      var nf = c.floors.filter(missing(state.floors)), nr = c.rooms.filter(missing(state.rooms)), ni = c.items.filter(missing(state.items));
      if (!nf.length && !nr.length && !ni.length) { toast('No hay nada nuevo que subir: la nube ya tiene todo lo de este navegador.'); return; }
      if (!confirm('Se añaden a la nube ' + countText(ni.length) + ', ' + nr.length + (nr.length === 1 ? ' habitación' : ' habitaciones') + ' y ' +
        nf.length + (nf.length === 1 ? ' planta' : ' plantas') + ' de este navegador que no están en ella. No se borra nada. ¿Continuar?')) return;
      state.floors = state.floors.concat(nf);
      state.rooms = state.rooms.concat(nr);
      state.items = state.items.concat(ni);
      $('#menuDlg').close();
      persist();
      render();
      toast('Subido a la nube: ' + countText(ni.length) + '.');
    });
  }

  function start() {
    wire();
    v3 = window.InvView3D ? window.InvView3D.create($('#view3d'), {
      onRoom: function (id) { selectRoom(id); },
      onFloor: function (id) { showFloor(id); }
    }) : null;
    if (!v3) ui.view = '2d';
    askPersist();
    if (cloud) {
      $('#btnUploadLocal').hidden = false;
      $('#btnSignOut').hidden = false;
      Store.onSignedOut(function () { state = null; showLogin('La sesión ha caducado. Vuelve a entrar.'); });
      if (Store.session()) loadCloud(); else showLogin('');
    } else {
      Store.load().then(function (s) {
        state = s && Array.isArray(s.floors) ? s : Seed.fresh();
        if (!s) persist(); else checkPlan();
        render();
        document.body.setAttribute('data-ready', '1');
      });
    }
    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(function () { /* sin modo offline */ });
    }
  }

  // Ganchos para pruebas automáticas.
  window.InvApp = { search: function (q) { return search(q).map(function (r) { return { name: r.item.name, floor: r.floor.name, room: r.room.name, spot: r.item.spot }; }); },
    state: function () { return JSON.parse(JSON.stringify(state)); },
    plan: function () { return state ? Plano.status(state) : null; },
    view3d: function () { return v3 ? v3.debug : null; } };

  start();
})();
