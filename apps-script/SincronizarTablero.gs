/**
 * Sincroniza la planilla de Google Sheets con data.json del Tablero de Negociaciones.
 *
 * Reglas:
 *  - La planilla manda: solo se aplican las celdas que cambiaron en la planilla desde la última sincronización.
 *  - Lo que cambió en data.json (por audio u otra vía) desde la última sincronización vuelve a la planilla.
 *  - Cada fila se une por ID. Fila sin ID = operación nueva (se genera el ID y se escribe en la planilla).
 *  - Borrar una fila NO borra la operación.
 *  - El token de GitHub se lee de Propiedades del script (clave GH_TOKEN). Nunca va escrito en el código.
 *
 * Funciones para ejecutar a mano: probar (no escribe nada), sincronizar, activarDisparador, borrarDisparadores.
 */

var REPO = 'santiagocapriglione/Tablero-Negociaciones';
var ARCHIVO = 'data.json';
var RAMA = 'main';
var HOJA_SNAP = '_snapshot';
var ESTADOS = ['En negociación', 'Reservada', 'Refuerzo', 'Boleto', 'Escriturada', 'Caída'];

// [encabezado, campo, tipo]  t texto · m monto · d fecha · i informe(No pedido/Pedido/Recibido) · e estado · r solo lectura · n novedad
var COLS = [
  ['ID', 'id', 'id'], ['Agente', 'agente', 't'], ['Dirección', 'direccion', 't'], ['Localidad', 'localidad', 't'], ['Estado', 'estado', 'e'],
  ['Comprador', 'comprador', 't'], ['Vendedor', 'vendedor', 't'], ['Tel. comprador', 'telComprador', 't'], ['Tel. vendedor', 'telVendedor', 't'],
  ['Oferta USD', 'ofertaCompra', 'm'], ['Contraoferta USD', 'contraoferta', 'm'], ['Acordado USD', 'valorAcordado', 'm'],
  ['Escrituración USD', 'valorEscrituracion', 'm'], ['Honorarios USD', 'honorarios', 'm'], ['Forma de pago', 'formaPago', 't'],
  ['Reserva firma', 'reservaFecha', 'd'], ['Reserva vence', 'reservaVence', 'd'], ['Reserva USD', 'reservaMonto', 'm'],
  ['Refuerzos (solo lectura)', '_refuerzos', 'r'],
  ['Fecha boleto', 'boletoFecha', 'd'], ['Fecha escritura', 'escrituraFecha', 'd'], ['Fecha entrega', 'fechaEntrega', 'd'],
  ['Dominio: fecha pedido', 'dominioFecha', 'd'], ['Dominio', 'dominio', 'i'],
  ['Inhibición: fecha pedido', 'inhibicionFecha', 'd'], ['Inhibición', 'inhibicion', 'i'],
  ['Cédula catastral: fecha pedido', 'cedulaFecha', 'd'], ['Cédula catastral', 'cedula', 'i'],
  ['Planos: fecha pedido', 'planosFecha', 'd'], ['Planos', 'planos', 'i'],
  ['Otra documentación', 'docsOtros', 't'], ['COMENTARIOS', 'comentarios', 't'],
  ['Requisitos comprador', 'requisitosComprador', 't'], ['Requisitos vendedor', 'requisitosVendedor', 't'],
  ['Condiciones especiales', 'condicionesEspeciales', 't'],
  ['Última novedad (solo lectura)', '_ultima', 'r'], ['NOVEDAD REUNIÓN (escribí acá)', '_novedad', 'n']
];

/* ───────────── Utilidades de formato ───────────── */
function pad2(n) { return (n < 10 ? '0' : '') + n; }
function dmy(iso) { if (!iso) return ''; var m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[3] + '/' + m[2] + '/' + m[1] : ''; }
function aIso(v) {
  if (v === '' || v == null) return '';
  if (Object.prototype.toString.call(v) === '[object Date]') return v.getFullYear() + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
  var s = String(v).trim(), m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) return m[1] + '-' + pad2(+m[2]) + '-' + pad2(+m[3]);
  if ((m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})$/))) { var y = m[3].length === 2 ? '20' + m[3] : m[3]; return y + '-' + pad2(+m[2]) + '-' + pad2(+m[1]); }
  return '';
}
function soloDigitos(v) {
  if (typeof v === 'number') return String(Math.round(v));
  return String(v == null ? '' : v).replace(/[^\d]/g, '');
}
function estadoInf(ped, rec) { return rec ? 'Recibido' : (ped ? 'Pedido' : 'No pedido'); }
function normEstado(v) {
  var x = String(v || '').trim().toLowerCase(); if (!x) return '';
  for (var i = 0; i < ESTADOS.length; i++) if (ESTADOS[i].toLowerCase() === x) return ESTADOS[i];
  return '';
}

/** Valor de la celda de la planilla, normalizado según el tipo de columna. */
function normHoja(v, tipo, campo) {
  if (tipo === 'm') return soloDigitos(v);
  if (tipo === 'd') return dmy(aIso(v));
  if (tipo === 'i') { var x = String(v || '').toLowerCase(); if (/recib/.test(x)) return 'Recibido'; if (/pedid|^s[ií]$/.test(x) && !/\bno\b/.test(x)) return 'Pedido'; return 'No pedido'; }
  if (tipo === 'e') return normEstado(v) || String(v || '').trim();
  var s = (Object.prototype.toString.call(v) === '[object Date]') ? dmy(aIso(v)) : String(v == null ? '' : v).trim();
  if (typeof v === 'number' && /^tel/.test(campo)) s = '+' + s;   // Sheets convierte +549… en número
  return s;
}

/** Valor de la operación en data.json, en el mismo formato que la planilla. */
function normData(p, tipo, campo) {
  if (tipo === 'm') return soloDigitos(p[campo]);
  if (tipo === 'd') return dmy(p[campo]);
  if (tipo === 'i') return estadoInf(p[campo + 'Pedido'], p[campo + 'Recibido']);
  if (campo === '_refuerzos') return (p.refuerzos || []).map(function (r) { return (dmy(r.fecha) + ' USD ' + (r.monto || '?') + (r.pagado ? ' ✓' : '')).trim(); }).join(' | ');
  if (campo === '_ultima') { var s = (p.seguimiento || []).slice(-1)[0]; return s ? dmy(s.fecha) + ' — ' + s.nota : ''; }
  if (campo === '_novedad') return '';
  if (campo === 'agente') return String(p.agente || 'Santiago');
  return String(p[campo] == null ? '' : p[campo]);
}

/** Aplica un valor normalizado de la planilla a la operación. */
function aplicar(p, tipo, campo, v, hoy) {
  if (tipo === 'm' || tipo === 't') p[campo] = v;
  else if (tipo === 'd') p[campo] = aIso(v);
  else if (tipo === 'e') { var e = normEstado(v); if (e) p.estado = e; }
  else if (tipo === 'i') { p[campo + 'Recibido'] = (v === 'Recibido'); p[campo + 'Pedido'] = (v === 'Recibido' || v === 'Pedido'); }
}

function nuevoId() { return 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
function propVacia(id, hoyIso) {
  return { id: id, agente: 'Santiago', direccion: '', localidad: '', estado: 'En negociación', honorarios: '',
    comprador: '', vendedor: '', telComprador: '', telVendedor: '', ofertaCompra: '', contraoferta: '', valorAcordado: '',
    valorEscrituracion: '', formaPago: '', fechaEntrega: '', requisitosComprador: '', requisitosVendedor: '', condicionesEspeciales: '',
    reservaFecha: '', reservaVence: '', reservaMonto: '', refuerzos: [], boletoFecha: '', escrituraFecha: '',
    dominioPedido: false, dominioFecha: '', dominioRecibido: false, inhibicionPedido: false, inhibicionFecha: '', inhibicionRecibido: false,
    cedulaPedido: false, cedulaFecha: '', cedulaRecibido: false, planosPedido: false, planosFecha: '', planosRecibido: false,
    docsOtros: '', comentarios: '', seguimiento: [], updatedAt: hoyIso };
}

/* ───────────── Núcleo (sin servicios de Google, testeable) ─────────────
 * valores: matriz de la hoja (fila 0 = encabezados). data: objeto de data.json. snaps: {id: {encabezado: valorNormalizado}}.
 * Devuelve {props, escrituras:[{fila,col,valor}], snapNuevo, log, hayCambios}. */
function calcular(valores, data, snaps, ahoraIso) {
  var hoy = ahoraIso.slice(0, 10);
  var hdr = valores[0].map(function (h) { return String(h).trim(); });
  var idx = {}; COLS.forEach(function (c) { var i = hdr.indexOf(c[0]); if (i >= 0) idx[c[0]] = i; });
  if (idx['ID'] == null || idx['Dirección'] == null) throw new Error('Faltan las columnas ID o Dirección en la primera fila.');
  var props = data.props, porId = {}; props.forEach(function (p) { porId[p.id] = p; });
  var escrituras = [], snapNuevo = {}, log = [], cambiado = false;

  for (var r = 1; r < valores.length; r++) {
    var row = valores[r];
    var vacia = row.every(function (c) { return String(c).trim() === ''; });
    if (vacia) continue;
    var id = String(row[idx['ID']] || '').trim(), esNueva = false, p = id ? porId[id] : null;
    if (!p) {
      if (!String(row[idx['Dirección']] || '').trim()) { log.push('Fila ' + (r + 1) + ': sin dirección, se ignora.'); continue; }
      if (!id) id = nuevoId();
      p = propVacia(id, ahoraIso); porId[id] = p; props.push(p); esNueva = true;
      escrituras.push({ fila: r, col: idx['ID'], valor: id });
    }
    var snap = snaps[id], snapOut = {}, cambios = [];
    COLS.forEach(function (c) {
      var h = c[0], campo = c[1], tipo = c[2];
      if (tipo === 'id' || idx[h] == null) return;
      var col = idx[h], hojaV = normHoja(row[col], tipo === 'r' || tipo === 'n' ? 't' : tipo, campo);
      var dataV = normData(p, tipo, campo);
      if (tipo === 'r') {                                   // solo lectura: siempre refleja data.json
        if (hojaV !== dataV) escrituras.push({ fila: r, col: col, valor: dataV });
        snapOut[h] = dataV; return;
      }
      if (tipo === 'n') {                                   // novedad: se registra y se limpia la celda
        if (hojaV) { p.seguimiento = p.seguimiento || []; p.seguimiento.push({ fecha: hoy, parte: 'sistema', nota: 'Reunión de equipo: ' + hojaV }); cambios.push('novedad'); escrituras.push({ fila: r, col: col, valor: '' }); }
        snapOut[h] = ''; return;
      }
      var base = (snap && snap[h] != null) ? snap[h] : (esNueva ? '' : dataV);
      if (hojaV !== base) {                                 // cambió la planilla → manda la planilla
        if (hojaV !== dataV) { aplicar(p, tipo, campo, hojaV, hoy); cambios.push(h); }
        snapOut[h] = hojaV;
      } else if (dataV !== base) {                          // cambió data.json → vuelve a la planilla
        escrituras.push({ fila: r, col: col, valor: dataV, tipo: tipo });
        snapOut[h] = dataV; cambios.push(h + ' (desde el tablero)');
      } else snapOut[h] = hojaV;
    });
    ['dominio', 'inhibicion', 'cedula', 'planos'].forEach(function (k) {
      if (p[k + 'Pedido'] && !p[k + 'Fecha']) { p[k + 'Fecha'] = hoy; }
    });
    if (!p.agente) p.agente = 'Santiago';
    var aplicados = cambios.filter(function (x) { return !/desde el tablero/.test(x); });
    if (esNueva || aplicados.length) { p.updatedAt = ahoraIso; cambiado = true; }
    if (esNueva) log.push('➕ ' + p.direccion); else if (cambios.length) log.push('✎ ' + p.direccion + ' — ' + cambios.slice(0, 6).join(', '));
    snapNuevo[id] = snapOut;
  }
  return { props: props, escrituras: escrituras, snapNuevo: snapNuevo, log: log, hayCambios: cambiado };
}

/* ───────────── GitHub ───────────── */
function token() {
  var t = PropertiesService.getScriptProperties().getProperty('GH_TOKEN');
  if (!t) throw new Error('Falta la propiedad GH_TOKEN (Configuración del proyecto → Propiedades del script).');
  return t;
}
function gh(metodo, payload) {
  var url = 'https://api.github.com/repos/' + REPO + '/contents/' + ARCHIVO + (metodo === 'get' ? '?ref=' + RAMA + '&t=' + Date.now() : '');
  var opt = { method: metodo, muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + token(), Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } };
  if (payload) { opt.contentType = 'application/json'; opt.payload = JSON.stringify(payload); }
  var r = UrlFetchApp.fetch(url, opt);
  return { status: r.getResponseCode(), json: JSON.parse(r.getContentText() || '{}') };
}

/* ───────────── Hoja ───────────── */
function hojaPrincipal() { return SpreadsheetApp.getActive().getSheets()[0]; }
function hojaSnap() {
  var ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(HOJA_SNAP);
  if (!sh) { sh = ss.insertSheet(HOJA_SNAP); sh.hideSheet(); }
  return sh;
}
function leerSnaps() {
  var sh = hojaSnap(), out = {}, n = sh.getLastRow();
  if (n < 1) return out;
  sh.getRange(1, 1, n, 2).getValues().forEach(function (f) { if (f[0]) { try { out[f[0]] = JSON.parse(f[1]); } catch (e) {} } });
  return out;
}
function guardarSnaps(snaps) {
  var sh = hojaSnap(), filas = Object.keys(snaps).map(function (id) { return [id, JSON.stringify(snaps[id])]; });
  sh.clearContents(); if (filas.length) sh.getRange(1, 1, filas.length, 2).setValues(filas);
}
function formatearHoja(sh) {
  var hdr = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String), n = Math.max(sh.getMaxRows() - 1, 1);
  COLS.forEach(function (c) { var i = hdr.indexOf(c[0]); if (i < 0) return;
    if (/^tel/.test(c[1])) sh.getRange(2, i + 1, n, 1).setNumberFormat('@');
    if (c[2] === 'd') sh.getRange(2, i + 1, n, 1).setNumberFormat('dd/mm/yyyy'); });
}

/* ───────────── Entradas ───────────── */
function ejecutar(dryRun) {
  var sh = hojaPrincipal(); formatearHoja(sh);
  for (var intento = 0; intento < 4; intento++) {
    var valores = sh.getDataRange().getValues();
    var g = gh('get');
    if (g.status !== 200) throw new Error('No pude leer data.json de GitHub (' + g.status + ').');
    var data = JSON.parse(Utilities.newBlob(Utilities.base64Decode(g.json.content.replace(/\n/g, ''))).getDataAsString());
    var ahora = new Date().toISOString();
    var res = calcular(valores, data, leerSnaps(), ahora);
    Logger.log((dryRun ? '[PRUEBA, no se escribe nada] ' : '') + (res.log.length ? res.log.join('\n') : 'Sin cambios.'));
    if (dryRun) return res;
    if (res.hayCambios) {
      data.updatedAt = ahora;
      var out = Utilities.base64Encode(Utilities.newBlob(JSON.stringify(data, null, 1)).getBytes());
      var p = gh('put', { message: 'Sincronizar desde la planilla de Drive', content: out, sha: g.json.sha, branch: RAMA });
      if (p.status === 409 || p.status === 422) continue;   // alguien publicó en el medio: releer y reintentar
      if (p.status !== 200 && p.status !== 201) throw new Error('No pude escribir en GitHub (' + p.status + '): ' + JSON.stringify(p.json).slice(0, 200));
    }
    res.escrituras.forEach(function (w) {
      var celda = sh.getRange(w.fila + 1, w.col + 1), v = w.valor;
      if (w.tipo === 'd' && v) { var iso = aIso(v); v = new Date(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10)); }
      celda.setValue(v);
    });
    guardarSnaps(res.snapNuevo);
    return res;
  }
  throw new Error('Otro cambio se publicó a la vez. Probá de nuevo en unos minutos.');
}
function probar() { ejecutar(true); }          // ejecutar a mano antes de activar el disparador: solo muestra qué haría
function sincronizar() { ejecutar(false); }    // sincronización real (la usa el disparador diario)
function activarDisparador() {
  borrarDisparadores();
  ScriptApp.newTrigger('sincronizar').timeBased().everyDays(1).atHour(7).create();
}
function borrarDisparadores() { ScriptApp.getProjectTriggers().forEach(function (t) { ScriptApp.deleteTrigger(t); }); }
