/**
 * seccion-caja.js — la rama Caja: todo lo que es plata.
 *
 * No tiene pantallas propias: junta las que ya existían (pedidos, pagos,
 * clientes y las cuentas) y deja ver cada una según los permisos del rol. Los
 * permisos siguen siendo los de auth.js: una trabajadora entra a Ventas y a lo
 * suyo, nunca a las cuentas (regla 8).
 */

import { auth } from '../auth.js';
import * as pedidos from './pedidos.js';
import * as trabajadoras from './trabajadoras.js';
import * as caja from './caja.js';

const SECCIONES = [
  { id: 'ventas',   permiso: 'pedidos',      etiqueta: () => 'Ventas',   render: pedidos.render },
  { id: 'pagos',    permiso: 'trabajadoras', etiqueta: () => (auth.puede('verEquipoCompleto') ? 'Pagos' : 'Lo mío'),
    render: trabajadoras.render },
  { id: 'clientes', permiso: 'clientes',     etiqueta: () => 'Clientes', render: pedidos.renderClientes },
  { id: 'cuentas',  permiso: 'caja',         etiqueta: () => 'Cuentas',  render: caja.render },
];

const disponibles = () => SECCIONES.filter((s) => auth.puedeVer(s.permiso));

/** Se recuerda entre renders: volver de un modal no te saca de la sección. */
let actual = null;

export const visible = () => disponibles().length > 0;

export async function render(vista) {
  const secciones = disponibles();
  // Administración entra por las cuentas; el resto, por Ventas, que va primera
  if (!secciones.some((s) => s.id === actual)) {
    actual = (auth.rol === 'admin' && secciones.find((s) => s.id === 'cuentas'))?.id || secciones[0].id;
  }

  // Cada sección pinta en un nodo nuevo: sus listeners no se acumulan
  vista.innerHTML = `
    ${secciones.length > 1 ? `
      <div class="chips secciones">
        ${secciones.map((s) => `
          <button class="chip ${s.id === actual ? 'sel' : ''}" data-seccion="${s.id}">${s.etiqueta()}</button>
        `).join('')}
      </div>` : ''}
    <div class="seccion"></div>`;

  vista.querySelector('.secciones')?.addEventListener('click', (e) => {
    const b = e.target.closest('[data-seccion]');
    if (!b || b.dataset.seccion === actual) return;
    actual = b.dataset.seccion;
    render(vista);
  });

  // La barra fija de la venta rápida la vuelve a poner Ventas si corresponde
  document.body.classList.remove('venta-activa');
  await secciones.find((s) => s.id === actual).render(vista.querySelector('.seccion'));
}
