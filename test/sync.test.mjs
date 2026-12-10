/**
 * El replicador — Fase 5 §4.2.
 *
 * Nada de esto toca la red: `fetch` está interceptado y lo que se verifica es
 * QUÉ se le pidió a Supabase y cómo quedó IndexedDB después. Un Postgres de
 * mentira, con una tabla en memoria, alcanza para lo que hay que probar acá:
 * el orden, la idempotencia y quién gana cuando los dos lados tocaron la misma
 * fila. Las políticas de RLS se prueban contra el proyecto real, no desde acá.
 */

import "fake-indexeddb/auto";
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, "crypto", { value: webcrypto });

const { db, seed } = await import('../js/db.js');
const { auth }     = await import('../js/auth.js');
const nube         = await import('../js/nube.js');
const sync         = await import('../js/sync.js');

let ok = 0, mal = 0;
const t = (nombre, cond) => { cond ? (ok++, console.log('  ✓', nombre))
                                   : (mal++, console.log('  ✗', nombre)); };
const tira = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

/* ------------------------------------------------------------------ */
/*  Postgres de mentira                                                */
/* ------------------------------------------------------------------ */

let llamadas = [];
/** tabla → Map(id → fila). El servidor. */
const remoto = new Map();

/**
 * `insumo_v` y `insumo` son el mismo dato: la vista es por dónde se lee cuando
 * la tabla tiene columnas de costo. El Postgres de mentira las guarda juntas.
 */
const tablaDe = (u) => ((u.match(/\/rest\/v1\/([a-z_]+)/) || [])[1] || '').replace(/_v$/, '');
const relacionDe = (u) => (u.match(/\/rest\/v1\/([a-z_]+)/) || [])[1];
const filasDe = (tabla) => remoto.get(tabla) || remoto.set(tabla, new Map()).get(tabla);

globalThis.fetch = async (url, opciones = {}) => {
  const u = String(url);
  const metodo = opciones.method || 'GET';
  const cuerpo = opciones.body ? JSON.parse(opciones.body) : null;
  llamadas.push({ url: u, metodo, cuerpo });

  if (u.includes('/auth/v1/token')) {
    return new Response(JSON.stringify({
      access_token: 'token', refresh_token: 'refresh', expires_in: 3600,
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (u.includes('/rest/v1/rpc/quien_soy')) {
    return new Response(JSON.stringify([]), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  const tabla = tablaDe(u);
  if (!tabla) return new Response('no esperado', { status: 500 });
  const filas = filasDe(tabla);

  if (metodo === 'POST') {
    const lote = Array.isArray(cuerpo) ? cuerpo : [cuerpo];
    // PGRST102: en un envío de varias filas todas tienen que traer las mismas claves
    if (new Set(lote.map((f) => Object.keys(f).sort().join(','))).size > 1) {
      return new Response('{"code":"PGRST102","message":"All object keys must match"}', { status: 400 });
    }
    // Sin on_conflict es un insert a secas: un id repetido es un 409, como en Postgres
    if (!u.includes('on_conflict=') && lote.some((f) => filas.has(f.id))) {
      return new Response('duplicate key value violates unique constraint', { status: 409 });
    }
    for (const f of lote) filas.set(f.id, f);
    return new Response(null, { status: 204 });
  }

  if (metodo === 'PATCH') {
    const id = decodeURIComponent((u.match(/id=eq\.([^&]+)/) || [])[1] || '');
    if (filas.has(id)) filas.set(id, { ...filas.get(id), ...cuerpo });
    return new Response(null, { status: 204 });
  }

  // Qué ids ya están: lo que pregunta el sync antes de subir una tabla con costos ocultos
  if (u.includes('select=id&id=in.(')) {
    const ids = decodeURIComponent((u.match(/id=in\.\(([^)]*)\)/) || [])[1] || '').split(',').map((x) => x.replace(/"/g, ''));
    return new Response(JSON.stringify(ids.filter((id) => filas.has(id)).map((id) => ({ id }))),
      { status: 200, headers: { 'Content-Type': 'application/json' } });
  }

  if (metodo === 'DELETE') {
    const ids = (u.match(/id=in\.\(([^)]*)\)/) || [])[1] || '';
    for (const id of ids.split(',')) filas.delete(id.replace(/"/g, ''));
    return new Response(null, { status: 204 });
  }

  /* GET con el corte por updated_at */
  const desde = decodeURIComponent((u.match(/updated_at=gt\.([^&]+)/) || [])[1] || '');
  const salida = [...filas.values()]
    .filter((f) => !desde || (f.updated_at || '') > desde)
    .sort((a, b) => String(a.updated_at).localeCompare(String(b.updated_at)));
  return new Response(JSON.stringify(salida), { status: 200, headers: { 'Content-Type': 'application/json' } });
};

const pedidosA = (tabla, metodo) =>
  llamadas.filter((l) => tablaDe(l.url) === tabla && l.metodo === metodo);
const limpiar = () => { llamadas = []; };

await seed();
auth.rol = 'admin';
await nube.conectar({
  url: 'https://prueba.supabase.co', anonKey: 'anon',
  email: 'cocina@test', password: 'x',
});

/* ================================================================== */
console.log('\n── la primera vuelta sube lo que ya había');

limpiar();
let r = await sync.sincronizar();

t('subió filas', r.subidas > 0);
t('el insumo llegó al servidor', filasDe('insumo').size > 0);
t('y el producto también', filasDe('producto').size > 0);
t('config NO viaja: ahí está el PIN de administración', !remoto.has('config'));
t('no manda sync_status, que es del dispositivo',
  pedidosA('insumo', 'POST').every((l) => l.cuerpo.every((f) => !('sync_status' in f))));

const ordenSubida = llamadas.filter((l) => l.metodo === 'POST' && tablaDe(l.url))
  .map((l) => tablaDe(l.url));
t('la trabajadora sube antes que el pedido que la referencia',
  ordenSubida.indexOf('trabajadora') < ordenSubida.indexOf('pedido')
  || !ordenSubida.includes('pedido'));

/* ================================================================== */
console.log('\n── lo que ya subió no vuelve a subir');

limpiar();
r = await sync.sincronizar();
t('la segunda vuelta no sube nada', r.subidas === 0);
t('y no hace ni un POST de más', pedidosA('insumo', 'POST').length === 0);

const insumo = await db.from('insumo').select().limit(1).single();
t('las filas quedaron marcadas como sincronizadas', insumo.sync_status === 'sincronizado');
t('y marcar no les movió el updated_at',
  insumo.updated_at === (filasDe('insumo').get(insumo.id) || {}).updated_at);

/* ================================================================== */
console.log('\n── un cambio local vuelve a salir');

await db.from('insumo').update({ stock_actual: 999 }).eq('id', insumo.id);
const pend = await sync.pendientes();
t('el cambio queda pendiente', pend.filas === 1);

limpiar();
r = await sync.sincronizar();
t('y sube en la vuelta siguiente', r.subidas === 1);
t('con el valor nuevo', filasDe('insumo').get(insumo.id).stock_actual === 999);

/* ================================================================== */
console.log('\n── los costos se leen por la vista, no por la tabla');

limpiar();
await sync.sincronizar();
const leidas = llamadas.filter((l) => l.metodo === 'GET').map((l) => relacionDe(l.url));
t('el insumo se baja de insumo_v', leidas.includes('insumo_v'));
t('y nunca de la tabla cruda, que devuelve 42501', !leidas.includes('insumo'));
t('el pedido, que no tiene costos, sigue derecho', leidas.includes('pedido'));
t('pero el pedido_item va por su vista', leidas.includes('pedido_item_v'));
t('subir sigue yendo a la tabla',
  llamadas.filter((l) => l.metodo === 'POST').every((l) => !/_v(\?|$)/.test(l.url)));

/* ================================================================== */
console.log('\n── lo que cambió en la nube baja');

const otroDispositivo = {
  ...filasDe('insumo').get(insumo.id),
  stock_actual: 42,
  updated_at: new Date(Date.now() + 60_000).toISOString(),
};
filasDe('insumo').set(insumo.id, otroDispositivo);

await sync.sincronizar();
const bajado = await db.from('insumo').select().eq('id', insumo.id).single();
t('el stock de la otra compu llegó acá', bajado.stock_actual === 42);
t('y no quedó marcado como pendiente', bajado.sync_status === 'sincronizado');

/* ================================================================== */
console.log('\n── quién gana cuando los dos tocaron la misma fila');

// El local es MÁS NUEVO que lo que hay en el servidor.
await db.from('insumo').update({ stock_actual: 7 }).eq('id', insumo.id);
filasDe('insumo').set(insumo.id, {
  ...filasDe('insumo').get(insumo.id),
  stock_actual: 1,
  updated_at: '2020-01-01T00:00:00.000Z',
});

await sync.sincronizar();
const ganador = await db.from('insumo').select().eq('id', insumo.id).single();
t('gana el updated_at más nuevo, que acá es el local', ganador.stock_actual === 7);

/* ================================================================== */
console.log('\n── borrar sin señal');

const cliente = await db.from('cliente').insert({ nombre: 'Se va a borrar' });
await sync.sincronizar();
t('el cliente subió', filasDe('cliente').has(cliente.id));

await db.from('cliente').delete().eq('id', cliente.id);
t('el borrado dejó lápida', (await sync.pendientes()).borrados === 1);

limpiar();
r = await sync.sincronizar();
t('el borrado viajó', !filasDe('cliente').has(cliente.id));
t('se pidió un DELETE de verdad', pedidosA('cliente', 'DELETE').length === 1);
t('y la lápida se levantó', (await sync.pendientes()).borrados === 0);

await sync.sincronizar();
t('no se reintenta un borrado ya hecho', (await sync.pendientes()).borrados === 0);

/* ================================================================== */
console.log('\n── el pull no revive lo que se borró');

const vivos = await db.from('cliente').select().eq('id', cliente.id);
t('el cliente borrado no volvió con el pull', vivos.length === 0);

/* ================================================================== */
console.log('\n── sin sesión no sincroniza');

await nube.desconectar();
const err = await tira(() => sync.sincronizar());
t('avisa en vez de romper', /no tiene sesión/.test(err?.message || ''));

/* ================================================================== */
console.log('\n── las tablas con costos ocultos no usan upsert');

// Postgres pide LEER cada columna que actualiza un `on conflict do update`, y
// la lectura de los costos está revocada para todos: el upsert daba 42501
await nube.conectar({
  url: 'https://prueba.supabase.co', anonKey: 'anon',
  email: 'cocina@test', password: 'x',
});
const insumoViejo = (await db.from('insumo').select())[0];
await db.from('insumo').update({ costo_unitario: 1234, stock_actual: 7 }).eq('id', insumoViejo.id);
const insumoNuevo = await db.from('insumo').insert({
  unidad_negocio_id: insumoViejo.unidad_negocio_id, nombre: 'Insumo de sync', unidad_medida: 'kg',
  costo_unitario: 10, stock_actual: 1, stock_minimo: 0, activo: true,
});
await db.from('cliente').insert({ nombre: 'Cliente de sync', tipo: 'particular' });

limpiar();
await sync.sincronizar({ traer: false });

const postsInsumo = pedidosA('insumo', 'POST');
t('ningún upsert sobre insumo', postsInsumo.every((l) => !l.url.includes('on_conflict')));
t('el insumo nuevo entra con un insert a secas', postsInsumo.length === 1
  && postsInsumo[0].cuerpo.length === 1 && postsInsumo[0].cuerpo[0].id === insumoNuevo.id);
t('el que ya existía se actualiza por id', pedidosA('insumo', 'PATCH').length === 1
  && pedidosA('insumo', 'PATCH')[0].url.includes(`id=eq.${insumoViejo.id}`));
t('y el servidor quedó con el cambio', filasDe('insumo').get(insumoViejo.id)?.stock_actual === 7
  && filasDe('insumo').get(insumoViejo.id)?.costo_unitario === 1234);
t('una tabla sin costos sigue con upsert', pedidosA('cliente', 'POST').every((l) => l.url.includes('on_conflict=id')));

limpiar();
await db.from('insumo').update({ stock_actual: 8 }).eq('id', insumoNuevo.id);
await sync.sincronizar({ traer: false });
t('mandar de nuevo no duplica: la segunda vez es un update', pedidosA('insumo', 'POST').length === 0
  && pedidosA('insumo', 'PATCH').length === 1);

/* ================================================================== */
console.log('\n── filas de la misma tabla con columnas distintas');

// El movimiento de una compra no trae `motivo` y el de un ajuste sí
await db.from('movimiento_stock_insumo').insert({ insumo_id: insumoViejo.id, fecha: '2026-10-10T10:00:00', tipo: 'compra', cantidad: 1 });
await db.from('movimiento_stock_insumo').insert({ insumo_id: insumoViejo.id, fecha: '2026-10-10T10:01:00', tipo: 'ajuste', cantidad: -1, motivo: 'Conteo' });
limpiar();
const errForma = await tira(() => sync.sincronizar({ traer: false }));
t('suben sin el 400 de claves distintas', !errForma);
t('en un envío por cada forma de fila', pedidosA('movimiento_stock_insumo', 'POST').length === 2);

/* ================================================================== */
console.log('\n── una cuenta borrada no traba la cola');

// La ficha guarda el id de una cuenta que ya no existe: si viaja, la clave
// foránea la rechaza y no sube ni un pedido
const ficha = (await db.from('trabajadora').select())[0];
await db.from('trabajadora').update({ auth_user_id: '00000000-0000-0000-0000-000000000000' }).eq('id', ficha.id);
limpiar();
await sync.sincronizar({ traer: false });
const envios = pedidosA('trabajadora', 'POST');
t('la ficha sube', envios.length === 1);
t('sin auth_user_id, que lo pone el servidor',
  envios.every((l) => l.cuerpo.every((f) => !('auth_user_id' in f))));

/* ================================================================== */
console.log('\n── avisa cuando hay algo para subir');

const avisos = [];
const dejarDeAvisar = db.alEscribir((tabla) => avisos.push(tabla));
const nuevo = await db.from('cliente').insert({ nombre: 'Aviso', tipo: 'particular' });
await db.from('cliente').update({ nombre: 'Aviso 2' }).eq('id', nuevo.id);
await db.setConfig('cualquiera', 'x');
t('avisa al crear y al cambiar', avisos.join(',') === 'cliente,cliente');
avisos.length = 0;
await sync.sincronizar();
t('sincronizar no se avisa a sí mismo', avisos.length === 0);
await db.from('cliente').delete().eq('id', nuevo.id);
t('y avisa al borrar', avisos.join(',') === 'cliente');
dejarDeAvisar();

/* ================================================================== */
console.log('\n── lo que cambia mientras viaja queda pendiente');

const viajero = await db.from('cliente').insert({ nombre: 'En viaje', tipo: 'particular' });
const enviado = new Map([[viajero.id, viajero.updated_at]]);
await new Promise((listo) => setTimeout(listo, 5));
await db.from('cliente').update({ nombre: 'Cambiado en el camino' }).eq('id', viajero.id);
await db._sync.marcarSincronizadas('cliente', [viajero.id], enviado);
t('el cambio sigue en la cola',
  (await db._sync.pendientes('cliente')).some((f) => f.id === viajero.id));

/* ================================================================== */
console.log(`\n${ok} pasaron · ${mal} fallaron`);
process.exit(mal ? 1 : 0);
