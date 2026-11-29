import { desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import type { Db } from "@/db";
import { allies, claims, clients, items, orders, sales, technicians } from "@/db/schema";
import { fdatey, fmt } from "@/lib/format";
import { itemState, uname } from "@/lib/items";
import { can, type Actor } from "./core";

export type Hit = { id: string; title: string; sub: string; href: string; badge?: string };
export type HitGroup = { key: string; title: string; icon: string; hits: Hit[] };

const MAX = 6;
/** Escapa los comodines de LIKE para que lo escrito se busque tal cual. */
const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => "\\" + c)}%`;

/**
 * Búsqueda global (Ctrl + K): ventas, clientes, productos, tiendas aliadas, técnicos, órdenes de taller y reclamos.
 * Todos los usuarios la tienen; cada uno ve solo lo que su rol le deja abrir (y nunca costos).
 */
export async function globalSearch(db: Db, a: Actor, raw: string): Promise<HitGroup[]> {
  const q = raw.trim().slice(0, 80);
  if (q.length < 2) return [];
  const p = like(q);
  const out: HitGroup[] = [];
  const add = (key: string, title: string, icon: string, hits: Hit[]) => { if (hits.length) out.push({ key, title, icon, hits }); };

  const cl = can(a, "clients") || can(a, "sell") ? await db.select().from(clients).where(or(ilike(clients.name, p), ilike(clients.phone, p), ilike(clients.doc, p), ilike(clients.email, p))!).limit(MAX + 4) : [];

  if (can(a, "sell")) {
    const cond: SQL[] = [ilike(sales.no, p), ilike(sales.id, p), ilike(sales.notes, p), sql`${sales.lines}::text ilike ${p}`, sql`${sales.payments}::text ilike ${p}`];
    if (cl.length) cond.push(inArray(sales.client, cl.map((c) => c.id)));
    if (/obsequio|regalo/i.test(q)) cond.push(sql`${sales.lines}::text like '%"gift":true%'`);
    const rows = await db.select().from(sales).where(or(...cond)!).orderBy(desc(sales.t)).limit(MAX);
    const names = new Map((rows.length ? await db.select({ id: clients.id, name: clients.name }).from(clients).where(inArray(clients.id, [...new Set(rows.flatMap((s) => (s.client ? [s.client] : [])))].concat("-"))) : []).map((c) => [c.id, c.name]));
    add("ventas", "Ventas", "🧾", rows.map((s) => {
      const holder = s.payments.find((x) => x.holder)?.holder;
      return {
        id: s.id, title: `${s.no} · ${fmt(s.total)}`,
        sub: [fdatey(s.t), s.client ? names.get(s.client) : "Mostrador", s.lines.map((l) => l.name).join(", ").slice(0, 70), holder ? `Addi/pago de ${holder.name}` : ""].filter(Boolean).join(" · "),
        href: `/ventas/${s.id}`, ...(s.pending > 0 ? { badge: `debe ${fmt(s.pending)}` } : {}),
      };
    }));
  }

  if (can(a, "clients")) add("clientes", "Clientes", "👥", cl.slice(0, MAX).map((c) => ({ id: c.id, title: c.name, sub: [c.phone, c.doc, c.email].filter(Boolean).join(" · ") || "Sin datos de contacto", href: `/clientes/${c.id}` })));

  if (can(a, "inv_view")) {
    const rows = await db.select().from(items).where(or(ilike(items.name, p), ilike(items.spec, p), ilike(items.color, p), ilike(items.serial, p), ilike(items.serial2, p), ilike(items.sku, p), ilike(items.id, p), ilike(items.notes, p))!).orderBy(desc(items.acq)).limit(MAX + 2);
    add("productos", "Productos e inventario", "📦", rows.slice(0, MAX).map((i) => ({
      id: i.id, title: [uname(i), i.color].filter(Boolean).join(" · "),
      sub: [i.sku, i.serial ? `IMEI ${i.serial}` : "", i.src, i.cond].filter(Boolean).join(" · "),
      href: `/inventario/${i.id}`, badge: itemState(i),
    })));
  }

  if (can(a, "purchase")) {
    const al = await db.select().from(allies).where(or(ilike(allies.name, p), ilike(allies.contact, p), ilike(allies.phone, p), ilike(allies.doc, p))!).limit(4);
    add("aliadas", "Tiendas aliadas", "🤝", al.map((x) => ({ id: x.id, title: x.name, sub: [x.contact, x.phone, x.mode === "consignacion" ? "consignación" : "compra"].filter(Boolean).join(" · "), href: `/cartera/${x.id}` })));
    const te = await db.select().from(technicians).where(or(ilike(technicians.name, p), ilike(technicians.phone, p))!).limit(4);
    add("tecnicos", "Técnicos", "🧑‍🔧", te.map((x) => ({ id: x.id, title: x.name, sub: x.phone || "Técnico", href: `/tecnicos/${x.id}` })));
  }

  if (can(a, "workshop")) {
    const os = await db.select().from(orders).where(or(ilike(orders.id, p), ilike(orders.job, p), ilike(orders.device, p), ilike(orders.serial, p), ilike(orders.notes, p))!).orderBy(desc(orders.t)).limit(4);
    add("taller", "Taller", "🔧", os.map((o) => ({ id: o.id, title: `${o.id} · ${o.job}`, sub: [o.device, o.st, o.outcome].filter(Boolean).join(" · "), href: "/taller" })));
  }

  if (can(a, "sell")) {
    const cs = await db.select().from(claims).where(or(ilike(claims.id, p), ilike(claims.note, p), ilike(claims.sale, p))!).orderBy(desc(claims.t)).limit(4);
    add("reclamos", "Reclamos de garantía", "🛡️", cs.map((c) => ({ id: c.id, title: `Reclamo ${c.id} · ${c.status}`, sub: c.note.slice(0, 80) || `Venta ${c.sale}`, href: `/ventas/${c.sale}#reclamo` })));
  }

  if (can(a, "reports")) add("actividad", "Registro de actividad", "📜", [{ id: "act", title: `Buscar «${q}» en la actividad`, sub: "Quién hizo qué y cuándo, con filtros", href: `/actividad?q=${encodeURIComponent(q)}` }]);
  void eq;
  return out;
}
