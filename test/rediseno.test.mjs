/**
 * rediseno.test.mjs — las tres ramas, cocinar / armar y las ventas
 * excepcionales (diciembre 2026).
 */

import 'fake-indexeddb/auto';
import { webcrypto } from 'node:crypto';
if (!globalThis.crypto?.subtle) Object.defineProperty(globalThis, 'crypto', { value: webcrypto });
import { JSDOM } from 'jsdom';

const dom = new JSDOM(`<!doctype html><body>
  <section id="vista"></section>
  <div class="modal" id="modal">
    <div class="modal__backdrop" data-close></div>
    <div class="modal__panel"><div id="modal-content"></div></div>
  </div>
</body>`, { url: 'http://localhost' });

globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.Event = dom.window.Event;
globalThis.sessionStorage = dom.window.sessionStorage;
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

const { db, seed } = await import('../js/db.js');
const { state }    = await import('../js/state.js');
const { auth }     = await import('../js/auth.js');
const calc         = await import('../js/calc.js');
const prod         = await import('../js/modules/produccion.js');
const ped          = await import('../js/modules/pedidos.js');
const cocina       = await import('../js/modules/cocina.js');
const exc          = await import('../js/modules/excepcional.js');
const seccion      = await import('../js/modules/seccion-caja.js');

let ok = 0, mal = 0;
const t = (nombre, cond) => { cond ? (ok++, console.log('  ✓', nombre))
                                   : (mal++, console.log('  ✗', nombre)); };
const tira = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };

await seed();
auth.rol = 'admin';
await state.cargar();
const vista = document.getElementById('vista');
const ana = state.trabajadoras.find((x) => x.nombre === 'Ana');
const uno = state.productos.find((p) => p.activo);

console.log('\n── cocinar y armar pedidos');

const a = await ped.crearPedido({ cliente: { nombre: 'Cliente Uno' }, items: [{ producto_id: uno.id, cantidad: 24 }] });
const b = await ped.crearPedido({ cliente: { nombre: 'Cliente Dos' }, items: [{ producto_id: uno.id, cantidad: 12 }] });
await state.cargar();

const propios = async () => (await ped.pendientesDeEntrega()).pedidos
  .filter((p) => [a.pedido.id, b.pedido.id].includes(p.pedido.id));

let dias = cocina.paraCocinar(await propios());
t('suma el total del producto entre los dos pedidos', dias[0].productos[0].total === 36);
t('y dice cuánto es de cada cliente', dias[0].productos[0].reparto.length === 2);

await ped.cambiarEstadoPedido(a.pedido.id, 'listo');
dias = cocina.paraCocinar(await propios());
t('un pedido armado ya no hay que cocinarlo', dias[0].productos[0].total === 12);

await cocina.pantallaArmar(vista);
t('armar muestra qué va en cada pedido', /Cliente Uno/.test(vista.textContent) && /Cliente Dos/.test(vista.textContent));
t('sin precios', !vista.textContent.includes('$'));

console.log('\n── venta excepcional con el costo anotado');

const torta = await exc.crearExcepcional({ nombre: 'Torta', precio: 10000, cantidad: 2, ingredientes: 8000 });
t('queda fuera del catálogo', torta.activo === false && calc.esExcepcional(torta));
t('el costo es por unidad', torta.costo_manual === 4000);
t('50% para quien produce', torta.pago_produccion === 3000);
t('25% para quien vende', torta.pago_venta === 1500);

console.log('\n── venta excepcional sin el costo');

const budin = await exc.crearExcepcional({ nombre: 'Budín', precio: 5000, cantidad: 4, ingredientes: '' });
t('el pago queda a definir, no en cero', budin.pago_produccion === null && budin.pago_venta === null);
await state.cargar();

const c = await ped.crearPedido({ items: [{ producto_id: budin.id, cantidad: 4 }] });
await ped.entregarPedido(c.pedido.id, { vendidoPor: ana.id });
await ped.registrarCobro(c.pedido.id, { monto: 20000 });
let pedido = await db.from('pedido').select().eq('id', c.pedido.id).single();
t('no congela un pago por venta que no se sabe', pedido.pago_venta_total === null);
t('aparece como pendiente de definir',
  (await exc.pendientesDeDefinir()).some((x) => x.producto.id === budin.id && x.cantidad === 4));

const orden = await prod.crearOrden({ items: [{ producto_id: budin.id, cantidad: 4 }] });
const e = await tira(() => prod.cerrarOrden(orden.id, {}, { productoras: ana.id }));
t('no se puede cerrar su producción sin el costo', /ingredientes/.test(e?.message || ''));

await exc.definirIngredientes(budin.id, 8000);
pedido = await db.from('pedido').select().eq('id', c.pedido.id).single();
const linea = (await db.from('pedido_item').select().eq('pedido_id', c.pedido.id))[0];
const pagos = await db.from('pago_venta').select().eq('pedido_id', c.pedido.id);
t('completa el costo de la venta', linea.costo_unitario === 2000 + 1500);
t('y lo que le toca a quien vendió', pedido.pago_venta_total === 3000 && pagos[0]?.monto === 3000);
t('no se puede definir dos veces', !!(await tira(() => exc.definirIngredientes(budin.id, 1))));
await prod.cerrarOrden(orden.id, {}, { productoras: ana.id });
t('ahora sí se cierra la producción',
  (await db.from('pago_produccion').select().eq('orden_produccion_id', orden.id))[0]?.total === 6000);

console.log('\n── lo urgente primero');

const dia = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
await ped.crearPedido({ cliente: { nombre: 'Para la semana que viene' }, fechaEntrega: dia(8), items: [{ producto_id: uno.id, cantidad: 1 }] });
await ped.crearPedido({ cliente: { nombre: 'Para pasado mañana' }, fechaEntrega: dia(2), items: [{ producto_id: uno.id, cantidad: 1 }] });
await state.cargar();
const nombres = (await ped.pendientesDeEntrega()).pedidos.map((p) => p.nombreCliente);
t('en la cocina, la entrega más cercana va antes',
  nombres.indexOf('Para pasado mañana') < nombres.indexOf('Para la semana que viene'));

await ped.render(vista);
const texto = vista.textContent;
t('y en la lista de pedidos también',
  texto.indexOf('Para pasado mañana') > -1
  && texto.indexOf('Para pasado mañana') < texto.indexOf('Para la semana que viene'));

const listo = await ped.crearPedido({ cliente: { nombre: 'Ya está listo' }, fechaEntrega: dia(20), items: [{ producto_id: uno.id, cantidad: 1 }] });
await ped.cambiarEstadoPedido(listo.pedido.id, 'listo');
await state.cargar();
await ped.render(vista);
t('lo listo para entregar va arriba de todo',
  vista.querySelector('.grupo [data-pedido]')?.dataset.pedido
  && vista.querySelector('.grupo__titulo').textContent.includes('Listo'));

console.log('\n── cambiar el nombre de un pedido');

const nuevo = await ped.crearPedido({ cliente: { nombre: 'Mal anotado' }, items: [{ producto_id: uno.id, cantidad: 1 }] });
const otro = await ped.guardarCliente({ nombre: 'El que era' });
const leerPedido = () => db.from('pedido').select().eq('id', nuevo.pedido.id).single();
await ped.actualizarPedido(nuevo.pedido.id, { clienteId: otro.id });
t('se puede pasar a otro cliente', (await leerPedido()).cliente_id === otro.id);
await ped.actualizarPedido(nuevo.pedido.id, { notas: 'sin tocar el nombre' });
t('editar otra cosa no lo cambia', (await leerPedido()).cliente_id === otro.id);
await ped.actualizarPedido(nuevo.pedido.id, { clienteId: null });
t('y se puede dejar sin nombre', (await leerPedido()).cliente_id === null);

console.log('\n── las ramas, por rol');

await state.cargar();
await seccion.render(vista);
const secciones = () => [...vista.querySelectorAll('[data-seccion]')].map((x) => x.dataset.seccion);
t('administración ve las cuatro secciones de Caja', secciones().join() === 'ventas,pagos,clientes,cuentas');

await prod.render(vista);
t('Producción ya no ofrece Stock', !vista.querySelector('[data-sub="stock"]'));
t('y abre en Cocinar', vista.querySelector('[data-sub="cocinar"]').classList.contains('active'));

await prod.renderCompras(vista);
t('Compras tiene su propia rama', !!vista.querySelector('#cp-nueva'));

auth.rol = 'trabajadora';
auth.trabajadoraId = ana.id;
await state.cargar();
await seccion.render(vista);
t('una trabajadora no ve las cuentas ni los clientes', secciones().join() === 'ventas,pagos');
await prod.render(vista);
t('ni las recetas', !vista.querySelector('[data-sub="recetas"]'));

console.log(`\n${ok} ok · ${mal} mal`);
process.exit(mal ? 1 : 0);
