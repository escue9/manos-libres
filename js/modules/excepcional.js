/**
 * excepcional.js — «Otra cosa»: lo que se vende una vez y no tiene receta.
 *
 * Una torta que alguien pidió, o algo que se hizo en el momento. Se guarda como
 * un producto inactivo de categoría «Excepcional», así que no aparece en la
 * venta rápida, ni en Recetas, ni en el catálogo, pero se vende, se cocina y se
 * paga igual que cualquier otro.
 *
 * En vez de receta se anota cuánto salieron los ingredientes, y la ganancia se
 * reparte como siempre (calc.REPARTO). Si en el momento no se sabe, queda con
 * el pago a definir y la administración lo completa después.
 */

import { db } from '../db.js';
import { state } from '../state.js';
import { auth } from '../auth.js';
import { ui } from '../ui.js';
import * as calc from '../calc.js';
import { recalcularPagoVenta } from './pedidos.js';

const centavos = (n) => Math.round(n * 100) / 100;

/**
 * @param {Object} o
 * @param {string} o.nombre
 * @param {number} o.precio        por unidad
 * @param {number} o.cantidad      para repartir el costo de los ingredientes
 * @param {number} [o.ingredientes] lo que salieron en total; vacío = no se sabe
 */
export async function crearExcepcional({ nombre, precio, cantidad, ingredientes = null }) {
  auth.exigir('cargarPedidos');

  nombre = String(nombre || '').trim();
  precio = Number(precio);
  cantidad = Number(cantidad);
  if (!nombre) throw new Error('Falta decir qué es');
  if (!(precio > 0)) throw new Error('Falta el precio');
  if (!(cantidad > 0)) throw new Error('Falta la cantidad');

  const sabe = ingredientes !== null && ingredientes !== '';
  if (sabe && !(Number(ingredientes) > 0)) throw new Error('Lo de los ingredientes tiene que ser mayor a cero');
  const costo = sabe ? centavos(Number(ingredientes) / cantidad) : null;

  return db.from('producto').insert({
    unidad_negocio_id: state.unidadNegocio.id,
    nombre,
    categoria: calc.CATEGORIA_EXCEPCIONAL,
    unidad_venta: 'unidad',
    precio_venta: precio,
    costo_calculado: null,
    costo_manual: costo,
    ...calc.pagosExcepcional(precio, costo),
    stock_actual: 0,
    stock_minimo: 0,
    rinde_por_lote: 1,
    activo: false,
  });
}

/** Las ventas excepcionales a las que todavía les falta el costo. */
export async function pendientesDeDefinir() {
  const [productos, items] = await Promise.all([
    db.from('producto').select(),
    db.from('pedido_item').select(),
  ]);
  return productos
    .filter((p) => calc.pagoPendiente(p))
    .map((producto) => ({
      producto,
      cantidad: items
        .filter((i) => i.producto_id === producto.id)
        .reduce((a, i) => a + i.cantidad, 0),
    }))
    .filter((x) => x.cantidad > 0);
}

/**
 * Completa lo que faltaba: cuánto salieron los ingredientes.
 *
 * Llena los costos que habían quedado en cero y genera lo que le toca a quien
 * vendió. No reescribe ningún número que ya existiera (regla 4).
 */
export async function definirIngredientes(productoId, ingredientes) {
  auth.exigir('liquidar');

  const producto = await db.from('producto').select().eq('id', productoId).single();
  if (!producto || !calc.pagoPendiente(producto)) throw new Error('Esa venta ya tiene su costo');
  const total = Number(ingredientes);
  if (!(total > 0)) throw new Error('Lo de los ingredientes tiene que ser mayor a cero');

  const items = await db.from('pedido_item').select().eq('producto_id', productoId);
  const cantidad = items.reduce((a, i) => a + i.cantidad, 0);
  if (!(cantidad > 0)) throw new Error('No hay ninguna venta de eso');

  const costo = centavos(total / cantidad);
  const cambios = { costo_manual: costo, ...calc.pagosExcepcional(producto.precio_venta, costo) };
  await db.from('producto').update(cambios).eq('id', productoId);

  const congelar = calc.costoEfectivo({ ...producto, ...cambios });
  for (const i of items) {
    if (!i.costo_unitario) {
      await db.from('pedido_item').update({ costo_unitario: congelar }).eq('id', i.id);
    }
  }
  for (const pedidoId of new Set(items.map((i) => i.pedido_id))) {
    await recalcularPagoVenta(pedidoId);
  }
  return cambios;
}

/* ------------------------------------------------------------------ */
/*  Pantalla                                                           */
/* ------------------------------------------------------------------ */

/**
 * El formulario. Reemplaza lo que haya en el modal, así que quien lo llama
 * recibe `onListo(producto, cantidad)` —o `onListo(null)` si se vuelve atrás— y
 * se encarga de seguir donde estaba.
 */
export function modalOtraCosa(onListo) {
  ui.abrirModal(`
    <h3>Otra cosa</h3>
    <div class="stack" style="margin-top:var(--sp-4)">
      <div class="field">
        <label for="oc-nombre">Qué es</label>
        <input class="input" id="oc-nombre" autocomplete="off" placeholder="Torta de cumpleaños">
      </div>
      <div class="row">
        <div class="field grow">
          <label for="oc-cant">Cuántas</label>
          <input class="input" id="oc-cant" type="number" inputmode="numeric" min="1" value="1">
        </div>
        <div class="field grow">
          <label for="oc-precio">Precio de cada una</label>
          <input class="input" id="oc-precio" type="number" inputmode="decimal" min="0" step="any" placeholder="0">
        </div>
      </div>
      <div class="field">
        <label for="oc-ingr">Cuánto salieron los ingredientes, en total</label>
        <input class="input" id="oc-ingr" type="number" inputmode="decimal" min="0" step="any"
               placeholder="Si no sabés, dejalo vacío">
      </div>
      <button class="btn btn--primary btn--block" data-accent="pedidos" id="oc-agregar">Agregar</button>
      <button class="btn btn--ghost btn--block" id="oc-volver">Volver</button>
    </div>
  `, (root) => {
    const $ = (q) => root.querySelector(q);
    $('#oc-volver').addEventListener('click', () => onListo(null));
    const boton = $('#oc-agregar');
    boton.addEventListener('click', async () => {
      boton.disabled = true;
      try {
        const cantidad = Number($('#oc-cant').value);
        const producto = await crearExcepcional({
          nombre: $('#oc-nombre').value,
          precio: $('#oc-precio').value,
          cantidad,
          ingredientes: $('#oc-ingr').value,
        });
        await state.cargar();
        await onListo(producto, cantidad);
      } catch (e) {
        boton.disabled = false;
        ui.toast(e.message, true);
      }
    });
  });
}

/** El aviso en Pagos, para la administración: a qué le falta el costo. */
export async function montarPendientes(caja) {
  if (!caja || !auth.puede('liquidar')) return;
  const pendientes = await pendientesDeDefinir();
  if (!pendientes.length) { caja.innerHTML = ''; return; }

  caja.innerHTML = pendientes.map(({ producto, cantidad }) => `
    <div class="alerta alerta--warn excepcional" data-excepcional="${producto.id}">
      <b>Pago a definir:</b> <span class="num">${ui.cantidad(cantidad)}</span> ${ui.esc(producto.nombre)}
      <div class="row excepcional__fila">
        <input class="input grow" type="number" inputmode="decimal" min="0" step="any"
               placeholder="Ingredientes en $"
               aria-label="Cuánto salieron los ingredientes de ${ui.esc(producto.nombre)}">
        <button class="btn">Guardar</button>
      </div>
    </div>`).join('');

  caja.querySelectorAll('[data-excepcional]').forEach((el) => {
    const boton = el.querySelector('button');
    boton.addEventListener('click', async () => {
      boton.disabled = true;
      try {
        await definirIngredientes(el.dataset.excepcional, el.querySelector('input').value);
        ui.toast('Pago definido');
        await state.invalidar();
      } catch (e) {
        boton.disabled = false;
        ui.toast(e.message, true);
      }
    });
  });
}
