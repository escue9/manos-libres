-- Ventas excepcionales — 10/12/2026.
--
-- «Otra cosa»: lo que se vende una vez y no tiene receta. Se guarda como un
-- producto inactivo de categoría 'Excepcional'. Hace falta que el servidor
-- deje pasar dos cosas que hasta acá cortaba:
--
--   1. que la trabajadora dé de alta ese producto desde su celular. El resto
--      de las altas sigue siendo de administración, y lo que se paga lo calcula
--      el servidor a partir del precio y los ingredientes: no se confía en lo
--      que mande el cliente
--   2. que administración complete el costo de una venta que se cargó sin
--      saber cuánto habían salido los ingredientes. Solo se llena un cero:
--      un costo ya escrito sigue congelado (regla 4)
--
-- Espejo de js/calc.js §pagosExcepcional (50% produce, 25% vende).

create or replace function public.producto_costo()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  -- Sin JWT es el SQL editor o una migración: pasa como administración
  admin boolean := coalesce(current_setting('request.jwt.claims', true), '') = ''
                   or public.es_admin();
begin
  if tg_op = 'INSERT' then
    if exists (select 1 from public.producto where id = new.id) then
      -- Upsert de una fila existente: el UPDATE de abajo pone las guardas
      return new;
    end if;
    if not admin then
      if new.categoria is distinct from 'Excepcional' or new.activo then
        raise exception 'El alta de productos es de la administración'
          using errcode = '42501';
      end if;
      new.costo_calculado := null;
      if coalesce(new.costo_manual, 0) > 0 then
        new.pago_produccion := round(greatest(new.precio_venta - new.costo_manual, 0) * 0.50);
        new.pago_venta      := round(greatest(new.precio_venta - new.costo_manual, 0) * 0.25);
      else
        new.costo_manual    := null;
        new.pago_produccion := null;
        new.pago_venta      := null;
      end if;
    end if;
    return new;
  end if;

  if not public.puede_fijar_costos() then
    new.costo_calculado := old.costo_calculado;
    new.costo_manual    := old.costo_manual;
  end if;
  if not admin then
    new.pago_produccion := old.pago_produccion;
    new.pago_venta      := old.pago_venta;
    new.precio_venta    := old.precio_venta;
    -- Si no, el alta de arriba serviría para publicar un producto cualquiera
    new.activo          := old.activo;
    new.categoria       := old.categoria;
  end if;
  return new;
end;
$$;

create or replace function public.pedido_item_costo()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if not public.puede_fijar_costos() or coalesce(new.costo_unitario, 0) = 0 then
      new.costo_unitario := coalesce(public.costo_efectivo_producto(new.producto_id), 0);
    end if;
    return new;
  end if;

  if new.producto_id is distinct from old.producto_id then
    raise exception 'pedido_item: el producto de una línea vendida no se cambia (regla 4)';
  end if;

  if new.precio_unitario is distinct from old.precio_unitario then
    raise exception 'pedido_item.precio_unitario se congela al vender (regla 4)';
  end if;

  if new.costo_unitario is distinct from old.costo_unitario then
    if coalesce(new.costo_unitario, 0) = 0 or not public.puede_fijar_costos() then
      new.costo_unitario := old.costo_unitario;
    elsif coalesce(old.costo_unitario, 0) = 0 and exists (
      select 1 from public.producto
       where id = old.producto_id and categoria = 'Excepcional' and not activo
    ) then
      null;   -- completar lo que se vendió sin saber el costo
    else
      raise exception 'pedido_item.costo_unitario se congela al vender (regla 4)';
    end if;
  end if;

  return new;
end;
$$;

revoke execute on function public.producto_costo(), public.pedido_item_costo()
from public, anon, authenticated;
