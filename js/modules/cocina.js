/**
 * cocina.js — lo que hay que hacer, mirado desde la cocina.
 *
 * Dos preguntas distintas sobre los mismos pedidos abiertos:
 *   - Cocinar: cuánto hay que hacer en total de cada cosa, y para quién
 *   - Armar pedidos: qué va adentro de cada pedido, para despacharlo
 *
 * Un pedido armado queda `listo`: sale de Cocinar y sigue en Armar hasta que
 * se entrega. Acá no hay precios: es la pantalla de la cocina.
 */

import { state } from '../state.js';
import { auth } from '../auth.js';
import { ui } from '../ui.js';
import { pendientesDeEntrega, cambiarEstadoPedido, etiquetaEntrega } from './pedidos.js';

/** "Hoy", "Mañana" o "Jueves 12/12". Lo vencido se dice. */
export function nombreFecha(iso) {
  if (!iso) return 'Sin fecha';
  const hoy = ui.hoyISO();
  const manana = ui.hoyISO(new Date(Date.now() + 864e5));
  if (iso === hoy) return 'Hoy';
  if (iso === manana) return 'Mañana';

  const [a, m, d] = iso.split('-').map(Number);
  const dia = new Date(a, m - 1, d).toLocaleDateString('es-AR', { weekday: 'long' });
  const texto = `${dia.charAt(0).toUpperCase()}${dia.slice(1)} ${d}/${m}`;
  return iso < hoy ? `${texto} · atrasado` : texto;
}

function porFecha(pedidos) {
  const grupos = new Map();
  for (const p of pedidos) {
    const f = p.pedido.fecha_entrega || '';
    if (!grupos.has(f)) grupos.set(f, []);
    grupos.get(f).push(p);
  }
  return [...grupos.entries()].sort(([a], [b]) => a.localeCompare(b));
}

/** Lo que falta cocinar: por fecha y por producto, con el reparto por cliente. */
export function paraCocinar(pedidos) {
  return porFecha(pedidos.filter((p) => p.pedido.estado !== 'listo')).map(([fecha, delDia]) => {
    const productos = new Map();
    for (const p of delDia) {
      for (const l of p.lineas) {
        const fila = productos.get(l.producto_id) || { nombre: l.nombre, total: 0, reparto: [] };
        fila.total += l.cantidad;
        fila.reparto.push({ cliente: p.nombreCliente, cantidad: l.cantidad });
        productos.set(l.producto_id, fila);
      }
    }
    return { fecha, productos: [...productos.values()].sort((a, b) => a.nombre.localeCompare(b.nombre, 'es')) };
  });
}

const titulo = (fecha) => `<div class="dim cocina__fecha">${ui.esc(nombreFecha(fecha))}</div>`;

export async function pantallaCocinar(cont, { anotar } = {}) {
  const { pedidos } = await pendientesDeEntrega();
  const dias = paraCocinar(pedidos);
  const puedeAnotar = auth.puede('cargarProduccion') && anotar;

  cont.innerHTML = `
    ${puedeAnotar ? `
      <button class="btn btn--primary btn--block" data-accent="produccion" id="co-anotar">Anotar lo que hice</button>` : ''}

    ${dias.length ? dias.map((d) => `
      ${titulo(d.fecha)}
      ${d.productos.map((p) => `
        <div class="card cocina__card">
          <div class="between">
            <b>${ui.esc(p.nombre)}</b>
            <b class="num cocina__total">${ui.cantidad(p.total)}</b>
          </div>
          <div class="faint">${p.reparto
            .map((r) => `${ui.esc(r.cliente)} <span class="num">${ui.cantidad(r.cantidad)}</span>`)
            .join(' · ')}</div>
        </div>`).join('')}
    `).join('')
    : '<p class="faint cocina__vacio">No hay pedidos para cocinar.</p>'}`;

  cont.querySelector('#co-anotar')?.addEventListener('click', () => anotar());
}

export async function pantallaArmar(cont) {
  const { pedidos } = await pendientesDeEntrega();
  const puedeMarcar = auth.puede('cargarPedidos');

  cont.innerHTML = pedidos.length ? porFecha(pedidos).map(([fecha, delDia]) => `
    ${titulo(fecha)}
    ${delDia.map(({ pedido, nombreCliente, lineas }) => {
      const armado = pedido.estado === 'listo';
      return `
        <div class="card cocina__card">
          <div class="between">
            <b>${ui.esc(nombreCliente)}</b>
            <span class="badge ${armado ? 'badge--ok' : ''}">${armado ? 'Armado' : ui.esc(etiquetaEntrega(pedido.modo_entrega))}</span>
          </div>
          ${pedido.direccion_entrega ? `<div class="faint">${ui.esc(pedido.direccion_entrega)}</div>` : ''}
          ${lineas.map((l) => `
            <div class="between cocina__linea">
              <span>${ui.esc(l.nombre)}</span>
              <b class="num">${ui.cantidad(l.cantidad)}</b>
            </div>`).join('')}
          ${pedido.notas ? `<div class="faint">${ui.esc(pedido.notas)}</div>` : ''}
          ${puedeMarcar ? `
            <button class="btn btn--block ${armado ? 'btn--ghost' : ''} cocina__boton"
              data-armar="${pedido.id}" data-estado="${armado ? 'confirmado' : 'listo'}">
              ${armado ? 'Desarmar' : 'Marcar armado'}
            </button>` : ''}
        </div>`;
    }).join('')}
  `).join('')
  : '<p class="faint cocina__vacio">No hay pedidos para armar.</p>';

  cont.querySelectorAll('[data-armar]').forEach((b) => b.addEventListener('click', async () => {
    b.disabled = true;
    try {
      await cambiarEstadoPedido(b.dataset.armar, b.dataset.estado);
      await state.invalidar();
    } catch (e) {
      b.disabled = false;
      ui.toast(e.message, true);
    }
  }));
}
