import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
import { allies, allyMoves, claims, clients, counters, holdHistory, items, sales, settings, type Hold, type HoldGift, type Holder, type Payment, type SaleLine } from "@/db/schema";
import { CONDS, METHODS, noWarrantyOk, feeFor, surchargeOf } from "@/lib/catalog";
import { DAY, fmt } from "@/lib/format";
import { holdBal, holdGroup, holdMin } from "@/lib/hold";
import { isAvail, isQty, uname } from "@/lib/items";
import { invoiceSeq } from "@/lib/sedes";
import { lineNet, posTotals, saleNet } from "@/lib/sales";
import { AppError, copField, addEvent, can, diffText, esc, logFeed, need, nextCounter, type Actor } from "./core";
import { insertItem, prepareItem, type PreparedItem } from "./inventory";

const method = z.enum(METHODS);
/** Titular de una financiación (Addi, Vanti…) cuando es otra persona distinta a la de la factura. */
export const holderInput = z.object({
  name: z.string().trim().min(2, "Escribe el nombre del titular de Addi").max(80),
  doc: z.string().trim().max(30).default(""),
  rel: z.string().trim().max(40).default(""),
  phone: z.string().trim().max(20).default(""),
});
const payExtra = { holder: holderInput.nullish(), ref: z.string().trim().max(80).default("") };
const clientNew = z.object({
  name: z.string().trim().min(1, "Escribe el nombre del cliente nuevo"),
  phone: z.string().trim().default(""),
  email: z.string().trim().default(""),
  doc: z.string().trim().default(""),
  address: z.string().trim().max(200, "La dirección es muy larga (máximo 200 caracteres)").default(""),
});

export const saleInput = z.object({
  /** `price`: solo para productos sin precio de venta (se escribe en caja y queda guardado en el producto). */
  lines: z.array(z.object({ item: z.string(), qty: z.coerce.number().int().min(1), price: copField("el precio de venta", 0).optional(), warr: z.coerce.number().int().min(0).max(60).optional(), /** Obsequio: sale del inventario pero se factura en $0. */ gift: z.boolean().default(false) })).default([]),
  /** Productos fuera de inventario (p. ej. un equipo que no estaba en stock): se facturan sin tocar el inventario. */
  custom: z.array(z.object({
    /** Categoría del producto fuera de inventario (la batería solo se exige a los iPhone). */
    cat: z.string().trim().max(40).default(""),
    name: z.string().trim().min(2, "Escribe el nombre del producto").max(200), spec: z.string().trim().max(80).default(""), color: z.string().trim().max(60).default(""),
    cond: z.enum(CONDS).default("Nuevo"), serial: z.string().trim().max(40).default(""), serial2: z.string().trim().max(40).default(""),
    batt: z.preprocess((v) => (v === "" || v == null ? null : typeof v === "string" ? v.replace(/[%\s]/g, "") : v), z.coerce.number({ error: "La batería debe ser un número entre 0 y 100" }).int().min(0, "La batería va de 0 a 100").max(100, "La batería va de 0 a 100").nullable()).default(null), qty: z.coerce.number().int().min(1).max(1000).default(1),
    price: copField("el precio del producto fuera de inventario", 0).default(0), cost: copField("el costo").default(0),
    warr: z.coerce.number().int().min(0).max(60).default(0),
    /** Tienda aliada (proveedor) dueña del equipo: lo que se le paga queda en su cartera. Vacío = propio. */
    ally: z.string().trim().default(""),
    sim: z.enum(["", "SIM", "eSIM"]).default(""),
    /** Nombre de la tienda de donde se consiguió (a veces prestado), escrito a mano. */
    supplier: z.string().trim().max(80, "El nombre de la tienda es muy largo (máximo 80)").default(""),
  })).max(20).default([]),
  /** Día de la venta (ms) para registrar ventas de otra fecha; vacío = ahora. No puede ser futuro. */
  date: z.coerce.number().int().min(Date.UTC(2020, 0, 1), "La fecha de la venta no es válida").optional(),
  client: z.string().nullable().default(null),
  newClient: clientNew.nullable().default(null),
  discount: z.object({ type: z.enum(["pct", "cop"]), value: z.coerce.number().min(0) }).default({ type: "pct", value: 0 }),
  discReason: z.string().trim().default(""),
  payments: z.array(z.object({ method, amount: copField("el valor de cada forma de pago", 1), bank: z.string().trim().max(40).default(""), ...payExtra })).default([]),
  notes: z.string().trim().default(""),
  /** Sede donde se hace la venta (vacío = la del usuario, o la del primer producto). */
  branch: z.string().trim().max(60).optional(),
  cash: copField("el efectivo recibido").default(0),
  holdItem: z.string().nullable().default(null),
  /** Equipos que el cliente entrega como parte de pago. Entran solos al inventario. */
  tradeins: z.array(z.object({ item: z.unknown(), official: z.unknown().optional(), ownerApproved: z.boolean().default(false) })).max(3, "Máximo 3 equipos de retoma por venta").default([]),
});
export type SaleInput = z.infer<typeof saleInput>;

export async function ensureClient(db: Db, client: string | null, nc: z.infer<typeof clientNew> | null, a: Actor | null = null) {
  if (client) {
    const [c] = await db.select().from(clients).where(eq(clients.id, client));
    if (!c) throw new AppError("Cliente no encontrado", "notfound");
    return c;
  }
  if (!nc) return null;
  const id = "c" + (await nextCounter(db, "client"));
  const row = { id, name: nc.name, phone: nc.phone, email: nc.email, doc: nc.doc, address: nc.address, notes: "" };
  await db.insert(clients).values(row);
  await logFeed(db, a, "owner", "👥", `Cliente nuevo creado al vender: <b>${esc(row.name)}</b>${row.doc ? " · " + esc(row.doc) : ""}${a ? " · " + esc(a.name) : ""}`);
  return row;
}

async function getSettings(db: Db) {
  const [s] = await db.select().from(settings).limit(1);
  if (!s) throw new AppError("Falta la configuración del negocio", "conflict");
  return s;
}

/** Registra una venta de contado (o el cierre de un apartado). Toda la operación es atómica. */
export async function createSale(db: Db, a: Actor, raw: unknown) {
  need(a, "sell");
  const input = saleInput.parse(raw);
  const cfg = await getSettings(db);
  const knownBranches = [cfg.branch, ...(cfg.branches ?? [])];
  const sellBranch = input.branch || a.branch || "";
  if (sellBranch && !knownBranches.includes(sellBranch)) throw new AppError(`La sede «${sellBranch}» no existe`, "invalid");
  // Retomas: se validan antes (IMEI, verificación oficial) y se guardan dentro de la misma transacción de la venta.
  if (input.tradeins.length) need(a, "tradein");
  const trades: PreparedItem[] = [];
  for (const t of input.tradeins) {
    const raw = { ...(t.item as object), src: "Trade-in", qty: 1, ally: "", ...(sellBranch ? { branch: sellBranch } : {}) };
    const p = await prepareItem(db, a, raw, { official: t.official, ownerApproved: t.ownerApproved });
    if (!(p.input.cost > 0)) throw new AppError("El valor de la retoma debe ser mayor a 0", "invalid");
    if (p.input.serial && trades.some((x) => x.input.serial === p.input.serial)) throw new AppError("El mismo equipo de retoma está dos veces", "invalid");
    trades.push(p);
  }
  const tradeTotal = trades.reduce((x, p) => x + p.input.cost, 0);
  if (!input.lines.length && !input.custom.length) throw new AppError("Agrega al menos un producto", "invalid");
  return db.transaction(async (tx) => {
    const ids = input.lines.map((l) => l.item);
    if (new Set(ids).size !== ids.length) throw new AppError("Hay productos repetidos en la venta", "invalid");
    const rows = await tx.select().from(items).where(inArray(items.id, ids)).for("update");
    if (rows.length !== ids.length) throw new AppError("Un producto de la venta ya no existe", "notfound");
    const byId = new Map(rows.map((r) => [r.id, r]));
    const lines = input.lines.map((l) => ({ it: byId.get(l.item)!, qty: l.qty, price: l.price, warr: l.warr, gift: l.gift }));
    const saleBranch = sellBranch || lines[0]?.it.branch || cfg.branch || "";
    // El stock de accesorios es de cada sede: no se descuenta el de la otra tienda (hay que trasladarlo primero).
    for (const { it } of lines) if (isQty(it) && saleBranch && it.branch && it.branch !== saleBranch) throw new AppError(`«${it.name}» está en ${it.branch}, no en ${saleBranch}: pide que te lo trasladen o véndelo desde allá`, "conflict");
    let hold: Hold | null = null;
    let holdGroupIds: string[] = [];
    if (input.holdItem) {
      const hi = byId.get(input.holdItem);
      if (!hi?.hold) throw new AppError("El apartado ya no existe", "conflict");
      hold = hi.hold;
      holdGroupIds = holdGroup(hold, input.holdItem);
      for (const gid of holdGroupIds) if (!ids.includes(gid)) throw new AppError("Faltan equipos del mismo apartado en esta venta: hay que cerrarlos todos juntos", "invalid");
    }
    const gifts: { it: typeof rows[number]; value: number; qty: number }[] = [];
    const priced: { id: string; price: number }[] = [];
    const repriced: { id: string; from: number; to: number }[] = [];
    for (const { it, qty, price, gift } of lines) {
      if (!isAvail(it) && !holdGroupIds.includes(it.id)) throw new AppError(`«${uname(it)}» ya no está disponible`, "conflict");
      if (gift) {
        // Obsequio: descuenta del inventario pero figura en $0 (queda anotado lo que valía y quién lo regaló).
        if (holdGroupIds.includes(it.id)) throw new AppError("Un apartado no se puede entregar como obsequio", "invalid");
        if (it.cat !== "Accesorios") throw new AppError(`Solo los accesorios se pueden regalar: «${uname(it)}» es de ${it.cat}`, "invalid");
        if (isQty(it) ? qty > it.qty : qty !== 1) throw new AppError(isQty(it) ? `Solo hay ${it.qty} de «${it.name}»` : `«${uname(it)}» es un equipo único`, "conflict");
        gifts.push({ it, value: it.price, qty });
        it.price = 0;
        continue;
      }
      if (!(it.price > 0) && price !== undefined) {
        // Sin precio de venta: se toma el que se escribió en caja (si es mayor a 0 queda guardado en el producto; en $0 se vende así).
        it.price = price;
        if (price > 0) priced.push({ id: it.id, price });
      } else if (price !== undefined && price !== it.price) {
        // Cualquier empleado puede ajustar el precio de un producto en la venta; solo vale para esta venta y queda anotado.
        repriced.push({ id: it.id, from: it.price, to: price });
        it.price = price;
      }
      if (!(it.price > 0) && price === undefined) throw new AppError(`«${uname(it)}» no tiene precio de venta: escríbelo en la venta`, "invalid");
      if (isQty(it) ? qty > it.qty : qty !== 1) throw new AppError(isQty(it) ? `Solo hay ${it.qty} de «${it.name}»` : `«${uname(it)}» es un equipo único`, "conflict");
    }
    const T = posTotals([...lines.map(({ it, qty }) => ({ price: it.price, cost: it.cost, qty })), ...input.custom.map((c) => ({ price: c.price, cost: c.cost, qty: c.qty }))], input.discount, hold ? hold.abono : 0);
    if (T.pct > 0 && !input.discReason) throw new AppError("Indica el motivo del descuento", "invalid");
    if (T.pct > cfg.maxDisc && !can(a, "discount")) throw new AppError(`El descuento supera el límite del ${cfg.maxDisc}%: pide autorización`, "forbidden");
    if (tradeTotal > T.due) throw new AppError(`La retoma (${fmt(tradeTotal)}) supera lo que falta por pagar (${fmt(T.due)}). Registra la retoma sola en «Retomas» y paga la diferencia al cliente.`, "invalid");
    for (const p of trades) if (lines.some(({ it }) => it.serial && it.serial === p.input.serial)) throw new AppError("El equipo de retoma no puede ser el mismo que se vende", "invalid");
    const cashDue = T.due - tradeTotal;
    const pays: Payment[] = input.payments.map(({ bank, holder, ref, ...p }) => ({ ...p, ...(bank ? { bank } : {}), ...(ref ? { ref } : {}), ...(holder ? { holder } : {}) }));
    const sum = pays.reduce((s, p) => s + p.amount, 0);
    // Los pagos pueden quedar incompletos (ventas viejas, datos que faltan): lo que no se cobró queda como saldo pendiente.
    // El recargo de Addi, Vanti o tarjeta se puede cobrar dentro de otro pago (p. ej. una transferencia de más): hasta ese tope se acepta.
    const feeMax = pays.reduce((x, p) => x + feeFor(surchargeOf(cfg, p.method), p.amount), 0);
    const over = sum - Math.max(0, cashDue);
    if (over > feeMax) throw new AppError(`Los pagos superan el total por ${fmt(over - feeMax)}${feeMax ? " (incluso sumando el recargo)" : ""}`, "invalid");
    const pending = Math.max(0, cashDue - sum);
    if (cashDue === 0 && pays.length) throw new AppError(tradeTotal ? "La retoma cubre todo: no hay nada más por cobrar" : "Con el apartado pagado completo no hay nada por cobrar", "invalid");

    const client = await ensureClient(tx, input.client ?? hold?.client ?? null, input.newClient, a);
    const now = Date.now();
    if (input.date && input.date > now + 18 * 3600_000) throw new AppError("La fecha de la venta no puede ser futura", "invalid");
    const when = input.date ? Math.min(input.date, now) : now;
    const n = await nextCounter(tx, "sale");
    // Salta los números de factura que ya existen (p. ej. escritos a mano) para no duplicar.
    const seq = invoiceSeq(cfg, saleBranch);
    let inv = await nextCounter(tx, seq.key);
    for (let k = 0; k < 500; k++) {
      const [dup] = await tx.select({ id: sales.id }).from(sales).where(eq(sales.no, seq.prefix + inv)).limit(1);
      if (!dup) break;
      inv = await nextCounter(tx, seq.key);
    }
    const id = "S-" + String(n).padStart(4, "0");
    const no = seq.prefix + inv;
    // Todo producto lleva garantía: la que se escribió en la venta, la del producto o, si no hay, la de su condición (mínimo 1 mes).
    const months = (cond: string, ...v: (number | undefined)[]) => v.find((x) => x != null && x > 0) ?? (cfg.warr[cond] > 0 ? cfg.warr[cond] : 1);
    const giftOf = new Map(gifts.map((g) => [g.it.id, g.value]));
    const lowered = new Map(repriced.filter((r) => r.to < r.from).map((r) => [r.id, r.from]));
    const saleLines: SaleLine[] = lines.map(({ it, qty, warr: w }) => ({
      item: it.id, name: uname(it), color: it.color, cond: it.cond, serial: it.serial, ...(it.serial2 ? { serial2: it.serial2 } : {}), ...(it.batt != null ? { batt: it.batt } : {}), qty, price: it.price,
      cost: it.cost + (isQty(it) ? 0 : it.repairs || 0), warr: noWarrantyOk(it) ? (w ?? it.warr) : months(it.cond, w, it.warr), ret: 0, ...(it.ally ? { ally: it.ally } : {}), ...(it.sim ? { sim: it.sim } : {}),
      ...(giftOf.has(it.id) ? { gift: true, giftValue: giftOf.get(it.id)! } : {}),
      ...(lowered.has(it.id) ? { listPrice: lowered.get(it.id)! } : {}),
    }));
    // Obsequios que ya se entregaron al crear el apartado: figuran en la factura final pero no vuelven a tocar el inventario.
    if (hold?.gifts?.length) for (const g of hold.gifts) saleLines.push({ item: g.item, name: g.name, color: g.color, cond: g.cond, serial: "", qty: g.qty, price: 0, cost: g.cost, warr: 0, ret: 0, gift: true, giftValue: g.value });
    // Tienda proveedora escrita a mano: se busca por nombre y, si no existe, se crea sola como tienda aliada (consignación).
    const known = new Map((await tx.select().from(allies)).map((x) => [x.name.trim().toLowerCase(), x]));
    const customs: (typeof input.custom[number])[] = [];
    for (const c0 of input.custom) {
      const c = { ...c0 };
      if (c.ally) {
        const [ok] = await tx.select({ id: allies.id }).from(allies).where(eq(allies.id, c.ally));
        if (!ok) throw new AppError("La tienda aliada elegida ya no existe", "notfound");
      } else if (c.supplier) {
        const key = c.supplier.toLowerCase();
        let hit = known.get(key);
        if (!hit) {
          const row = { id: "A" + (await nextCounter(tx, "ally")), name: c.supplier, contact: "", phone: "", doc: "", mode: "consignacion", notes: "Creada al vender un producto fuera de inventario", active: true, t: Date.now(), terms: 0, bank: "", due: null };
          await tx.insert(allies).values(row);
          await logFeed(tx, a, "owner", "🤝", `Nueva tienda aliada: <b>${esc(row.name)}</b> (creada desde ${no}) · ${esc(a.name)}`);
          hit = row; known.set(key, row);
        } else if (!hit.active) {
          await tx.update(allies).set({ active: true }).where(eq(allies.id, hit.id));
          hit.active = true;
        }
        c.ally = hit.id;
      }
      customs.push(c);
    }
    for (const c of customs)
      saleLines.push({ item: "", name: [c.name, c.spec].filter(Boolean).join(" · "), color: c.color, cond: c.cond, serial: c.serial.replace(/\s+/g, ""), ...(c.serial2 ? { serial2: c.serial2.replace(/\s+/g, "") } : {}), ...(c.batt != null ? { batt: c.batt } : {}), qty: c.qty, price: c.price, cost: c.cost, warr: c.cat === "Accesorios" ? c.warr : months(c.cond, c.warr), ret: 0, ...(c.sim ? { sim: c.sim } : {}), ...(c.ally ? { ally: c.ally } : {}), ...(c.supplier ? { supplier: c.supplier } : {}) });
    for (const r of repriced) await addEvent(tx, r.id, a, "Precio ajustado en la venta", `${fmt(r.from)} → ${fmt(r.to)} · venta ${no}`);
    for (const p of priced) {
      await tx.update(items).set({ price: p.price }).where(eq(items.id, p.id));
      await addEvent(tx, p.id, a, "Precio asignado en caja", `${fmt(p.price)} · venta ${no}`);
    }
    const received = [];
    for (const p of trades) {
      p.input.seller = { name: client?.name ?? p.input.seller?.name ?? "", docType: p.input.seller?.docType ?? "CC", doc: client?.doc ?? p.input.seller?.doc ?? "", phone: client?.phone ?? p.input.seller?.phone ?? "", address: client?.address ?? p.input.seller?.address ?? "", declared: p.input.seller?.declared ?? true, idCopy: p.input.seller?.idCopy ?? false };
      p.input.notes = [`Recibido como parte de pago en ${no}${client ? ` de ${client.name} (C.C. ${client.doc}${client.phone ? ", cel. " + client.phone : ""})` : " (sin cliente registrado)"}`, p.input.notes].filter(Boolean).join(" · ");
      const row = await insertItem(tx, a, p, { title: "Retoma recibida en venta", detail: `${no} · ${client?.name ?? "sin cliente"} · ${fmt(p.input.cost)}` });
      received.push({ item: row.id, name: uname(row), serial: row.serial, cond: row.cond, amount: row.cost });
    }
    // Recargo por forma de pago (Addi, Vanti, tarjeta de crédito…): se cobra aparte del valor de los productos.
    // Si los pagos pasan del valor de los productos, lo que pasa es el recargo cobrado dentro de esos pagos: no se suma otra vez.
    const surchargePaidInside = over > 0;
    const charged = pays.map((p) => { const fee = surchargePaidInside ? 0 : feeFor(surchargeOf(cfg, p.method), p.amount); return fee ? { ...p, fee } : p; });
    const allPays: Payment[] = [...received.map((r) => ({ method: "Retoma", amount: r.amount })), ...charged];
    const surcharge = surchargePaidInside ? over : charged.reduce((x, p) => x + (p.fee ?? 0), 0);
    const row = {
      id, no, t: when, client: client?.id ?? null, branch: saleBranch, by: a.id,
      method: allPays.length > 1 ? "Mixto" : allPays[0]?.method ?? "Abono previo", mode: "contado", payments: allPays, lines: saleLines, tradeins: received, surcharge,
      disc: T.pct, total: 0, prepaid: T.prepaid, pending, notes: input.notes, discReason: input.discReason,
      cash: pays.length === 1 && pays[0].method === "Efectivo" && input.cash >= pays[0].amount && input.cash > 0 ? { given: input.cash, change: input.cash - pays[0].amount } : null,
      holdPays: hold ? hold.pays.map((y) => ({ t: y.t, amount: y.amount, method: y.method, no: y.no })) : null,
    };
    row.total = saleNet(row);
    await tx.insert(sales).values(row);

    if (input.holdItem) {
      const names = holdGroupIds.length > 1 ? holdGroupIds.map((id) => uname(byId.get(id)!)).join(", ") : uname(byId.get(input.holdItem)!);
      await tx.insert(holdHistory).values({ t: Date.now(), item: names, client: client?.name ?? "—", abono: hold!.abono, outcome: "Convertido en venta " + no });
    }
    for (const { it, qty } of lines) {
      if (isQty(it)) {
        await tx.update(items).set({ qty: it.qty - qty }).where(eq(items.id, it.id));
        await addEvent(tx, it.id, a, (giftOf.has(it.id) ? "Obsequio ×" : "Vendido ×") + qty, `${client?.name ?? "Mostrador"} · ${no}`, "ok");
        if (it.min && it.qty - qty <= it.min)
          await logFeed(tx, a, "reorder", "📈", `Stock bajo: <b>${esc(it.name)}</b> quedó con ${it.qty - qty} unidades (mínimo ${it.min})`);
      } else {
        const moved = saleBranch && it.branch && it.branch !== saleBranch;
        await tx.update(items).set({ status: "Vendido", hold: null, ...(moved ? { branch: saleBranch } : {}) }).where(eq(items.id, it.id));
        if (moved) {
          await addEvent(tx, it.id, a, "Traslado de sede", `${it.branch} → ${saleBranch} (vendido en ${saleBranch})`, "info");
          await logFeed(tx, a, "owner", "📦", `<b>${esc(uname(it))}</b> estaba en ${esc(it.branch)} y se vendió en ${esc(saleBranch)} · ${no} · ${esc(a.name)}`);
        }
        await addEvent(tx, it.id, a, giftOf.has(it.id) ? "Obsequio" : "Vendido", `${client?.name ?? "Mostrador"} · ${giftOf.has(it.id) ? "regalo" : row.method} · ${no}`, "ok");
        await addEvent(tx, it.id, a, "Garantía activada", it.warr + " meses", "ok");
      }
    }
    if (now - when > 36 * 3600_000) await logFeed(tx, a, "owner", "📅", `Venta <b>${no}</b> registrada con fecha del ${new Date(when).toLocaleDateString("es-CO")} · ${esc(a.name)}`);
    await logFeed(tx, a, "fe", "🧾", `Comprobante <b>${no}</b> emitido · ${fmt(row.total)}${client ? " · " + esc(client.name) : ""}`);
    if (T.pct > cfg.maxDisc) await logFeed(tx, a, "owner", "🚨", `Alerta al dueño: descuento de <b>${T.pct.toFixed(1)}%</b> en ${no} (${esc(input.discReason)}) · ${esc(a.name)}`);
    const giftCost = gifts.reduce((x, g) => x + g.qty * g.it.cost, 0);
    if (T.total < T.cost - giftCost) await logFeed(tx, a, "owner", "🚨", `Alerta al dueño: <b>venta bajo costo</b> en ${no} (${esc(a.name)})`);
    for (const r of repriced.filter((x) => x.to < x.from)) {
      const it = byId.get(r.id)!;
      await logFeed(tx, a, "owner", "🏷️", `<b>Precio bajo</b> en ${no}: <b>${esc(uname(it))}</b> se vendió en ${fmt(r.to)} y el precio de lista es ${fmt(r.from)} (−${fmt(r.from - r.to)}, ${(((r.from - r.to) / r.from) * 100).toFixed(1)} %) · ${esc(a.name)}${r.to < it.cost ? " · <b>por debajo del costo</b>" : ""}`);
    }
    for (const g of gifts) await logFeed(tx, a, "owner", "🎁", `Obsequio en ${no}: <b>${esc(uname(g.it))}</b>${g.qty > 1 ? ` ×${g.qty}` : ""} (valía ${fmt(g.value * g.qty)}, costo ${fmt(g.it.cost * g.qty)}) · ${esc(a.name)}`);
    for (const p of pays) if (p.holder) await logFeed(tx, a, "owner", "💳", `${esc(p.method)} de ${fmt(p.amount)} en ${no} a nombre de <b>${esc(p.holder.name)}</b>${p.holder.rel ? ` (${esc(p.holder.rel)})` : ""}${p.holder.doc ? ` · doc. ${esc(p.holder.doc)}` : ""} · la factura es de ${esc(client?.name ?? "mostrador")}`);
    for (const r of received) await logFeed(tx, a, "owner", "🔄", `Retoma en ${no}: <b>${esc(r.name)}</b> recibido por ${fmt(r.amount)} · ya está en inventario`);
    await allyDebts(tx, a, saleLines, (l) => l.qty, no, "Vendido");
    await allyBankPayments(tx, a, allPays, no);
    return row;
  });
}

export const holdInput = z.object({
  /** Equipos a apartar juntos, en un solo apartado con un abono y un saldo combinados. */
  items: z.array(z.string()).min(1).max(8),
  client: z.string().nullable().default(null),
  newClient: clientNew.nullable().default(null),
  abono: copField("el valor del abono", 1),
  method,
  days: z.coerce.number().int().min(1).max(60).optional(),
  /** Fecha de vencimiento escogida en el calendario (ms). Tiene prioridad sobre `days`. */
  until: z.coerce.number().int().optional(),
  discReason: z.string().default(""),
  /** Obsequios (solo accesorios) que se entregan ya mismo junto con los equipos apartados: se descuentan del inventario de una vez. */
  gifts: z.array(z.object({ item: z.string(), qty: z.coerce.number().int().min(1).default(1) })).max(10).default([]),
});

export async function createHold(db: Db, a: Actor, raw: unknown) {
  need(a, "credit");
  const input = holdInput.parse(raw);
  const cfg = await getSettings(db);
  return db.transaction(async (tx) => {
    const ids = [...new Set(input.items)];
    if (ids.length !== input.items.length) throw new AppError("El mismo equipo está dos veces en el apartado", "invalid");
    const giftIds = [...new Set(input.gifts.map((g) => g.item))];
    if (giftIds.length !== input.gifts.length) throw new AppError("El mismo obsequio está dos veces", "invalid");
    const rows = await tx.select().from(items).where(inArray(items.id, [...ids, ...giftIds])).for("update");
    const byId = new Map(rows.map((r) => [r.id, r]));
    const group = ids.map((id) => byId.get(id));
    if (group.some((it) => !it)) throw new AppError("Producto no encontrado", "notfound");
    const held = group as (typeof rows)[number][];
    for (const it of held) {
      if (isQty(it)) throw new AppError(`«${uname(it)}» es un accesorio por cantidad: el apartado es para equipos únicos`, "invalid");
      if (it.status !== "En vitrina" || it.approval?.kind === "alta") throw new AppError(`«${uname(it)}» no está disponible para apartar`, "conflict");
    }
    const branch = held[0].branch;
    for (const it of held) if ((it.branch || "") !== (branch || "")) throw new AppError(`«${uname(it)}» está en otra sede: todo el apartado debe quedar en una sola sede`, "invalid");
    const client = await ensureClient(tx, input.client, input.newClient);
    if (!client) throw new AppError("Elige o crea el cliente para apartar", "invalid");
    const total = held.reduce((s, it) => s + it.price, 0);
    const min = holdMin(total, cfg.apartadoMinPct);
    if (input.abono < min) throw new AppError(`El abono mínimo es ${fmt(min)} (${cfg.apartadoMinPct}%)`, "invalid");
    if (input.abono >= total) throw new AppError("El abono cubre el total: registra una venta normal", "invalid");
    const gifts: HoldGift[] = [];
    for (const g of input.gifts) {
      const gi = byId.get(g.item);
      if (!gi) throw new AppError("Un obsequio ya no existe", "notfound");
      if (gi.cat !== "Accesorios") throw new AppError(`Solo los accesorios se pueden regalar: «${uname(gi)}» es de ${gi.cat}`, "invalid");
      if (!isQty(gi)) throw new AppError(`«${uname(gi)}» no se vende por unidades`, "invalid");
      if (g.qty > gi.qty) throw new AppError(`Solo hay ${gi.qty} de «${gi.name}»`, "conflict");
      if (gi.branch && branch && gi.branch !== branch) throw new AppError(`«${uname(gi)}» está en ${gi.branch}, no en ${branch || "—"}`, "conflict");
      gifts.push({ item: gi.id, name: uname(gi), color: gi.color, cond: gi.cond, qty: g.qty, value: gi.price, cost: gi.cost });
    }
    const now = Date.now();
    const expires = input.until != null ? untilEnd(input.until, now) : now + (input.days ?? cfg.holdDays) * DAY;
    const days = Math.max(1, Math.ceil((expires - now) / DAY));
    const no = "RA-" + (1000 + (await nextCounter(tx, "hold")));
    const rb = "RB-" + (1000 + (await nextCounter(tx, "receipt")));
    const hold: Hold = { client: client.id, abono: input.abono, expires, t: now, by: a.id, no, items: ids, total, pays: [{ t: now, amount: input.abono, method: input.method, by: a.id, no: rb }], ...(gifts.length ? { gifts } : {}) };
    for (const it of held) await tx.update(items).set({ status: "Apartado", hold }).where(eq(items.id, it.id));
    const names = held.map((it) => uname(it)).join(", ");
    for (const it of held) await addEvent(tx, it.id, a, "Apartado", `${client.name} · abono ${fmt(input.abono)} · vence el ${new Date(expires).toLocaleDateString("es-CO")} (${days} días)${held.length > 1 ? ` · junto con: ${held.filter((x) => x.id !== it.id).map((x) => uname(x)).join(", ")}` : ""}${gifts.length ? ` · con obsequio: ${gifts.map((g) => `${g.name}${g.qty > 1 ? ` ×${g.qty}` : ""}`).join(", ")}` : ""}`, "warn");
    for (const g of gifts) {
      const gi = byId.get(g.item)!;
      await tx.update(items).set({ qty: gi.qty - g.qty }).where(eq(items.id, gi.id));
      await addEvent(tx, gi.id, a, "Obsequio ×" + g.qty, `Entregado con el apartado ${no} de ${client.name}`, "ok");
      if (gi.min && gi.qty - g.qty <= gi.min) await logFeed(tx, a, "reorder", "📈", `Stock bajo: <b>${esc(gi.name)}</b> quedó con ${gi.qty - g.qty} unidades (mínimo ${gi.min})`);
    }
    await logFeed(tx, a, "apartado", "🔒", `Apartado de <b>${esc(client.name)}</b>: <b>${esc(names)}</b> con abono de ${fmt(input.abono)}${gifts.length ? ` · obsequio: ${gifts.map((g) => esc(g.name)).join(", ")}` : ""}`);
    return { itemId: ids[0], hold };
  });
}

export async function addAbono(db: Db, a: Actor, itemId: string, rawAmount: unknown, rawMethod: unknown) {
  need(a, "credit");
  const amount = copField("el valor del abono", 1).parse(rawAmount);
  const m = method.parse(rawMethod);
  return db.transaction(async (tx) => {
    const [it] = await tx.select().from(items).where(eq(items.id, itemId)).for("update");
    if (!it?.hold) throw new AppError("Apartado no encontrado", "notfound");
    const group = holdGroup(it.hold, itemId);
    const bal = holdBal(it.price, it.hold);
    if (amount <= 0 || amount > bal) throw new AppError(`El abono debe ser mayor a 0 y no superar el saldo (${fmt(bal)})`, "invalid");
    const no = "RB-" + (1000 + (await nextCounter(tx, "receipt")));
    const hold: Hold = { ...it.hold, abono: it.hold.abono + amount, reminded: false, pays: [...it.hold.pays, { t: Date.now(), amount, method: m, by: a.id, no }] };
    for (const id of group) await tx.update(items).set({ hold }).where(eq(items.id, id));
    await addEvent(tx, itemId, a, "Abono recibido", `${fmt(amount)} · ${m} · saldo ${fmt(holdBal(it.price, hold))}`, "ok");
    const [c] = await tx.select().from(clients).where(eq(clients.id, hold.client));
    await logFeed(tx, a, "apartado", "💰", `Abono de <b>${fmt(amount)}</b> de ${esc(c?.name ?? "cliente")} · ${esc(group.length > 1 ? `${group.length} equipos (${hold.no})` : uname(it))}`);
    return { hold, receipt: no };
  });
}

/** Hasta el final del día escogido; debe ser futuro y a máximo 180 días. */
function untilEnd(t: number, now = Date.now()) {
  const d = new Date(t); d.setHours(23, 59, 59, 999);
  const end = d.getTime();
  if (end <= now) throw new AppError("Escoge una fecha de hoy en adelante", "invalid");
  if (end > now + 180 * DAY) throw new AppError("La fecha no puede pasar de 180 días", "invalid");
  return end;
}

/** Nueva fecha de vencimiento: un número pequeño son días a sumar; una fecha (ms) es el día escogido en el calendario. */
export async function extendHold(db: Db, a: Actor, itemId: string, rawUntil: unknown) {
  need(a, "credit");
  const v = z.coerce.number().int().min(1).parse(rawUntil);
  const [it] = await db.select().from(items).where(eq(items.id, itemId));
  if (!it?.hold) throw new AppError("Apartado no encontrado", "notfound");
  const group = holdGroup(it.hold, itemId);
  const expires = v <= 365 ? it.hold.expires + v * DAY : untilEnd(v);
  const hold = { ...it.hold, expires, reminded: false };
  const date = new Date(expires).toLocaleDateString("es-CO");
  for (const id of group) await db.update(items).set({ hold }).where(eq(items.id, id));
  await addEvent(db, itemId, a, "Fecha del apartado cambiada", `Ahora vence el ${date}`, "warn");
  await logFeed(db, a, "apartado", "🔒", `Apartado de <b>${esc(group.length > 1 ? `${group.length} equipos (${hold.no})` : uname(it))}</b> ahora vence el ${date}`);
}

export async function releaseHold(db: Db, a: Actor, itemId: string, refund: boolean) {
  need(a, "credit");
  const [it] = await db.select().from(items).where(eq(items.id, itemId));
  if (!it?.hold) throw new AppError("Apartado no encontrado", "notfound");
  const group = holdGroup(it.hold, itemId);
  const names = group.length > 1 ? `${group.length} equipos (${it.hold.no})` : uname(it);
  const outcome = (refund ? "Liberado · abono devuelto al cliente" : "Liberado · abono retenido por la tienda") + (it.hold.gifts?.length ? ` · los obsequios ya entregados no se devuelven (${it.hold.gifts.map((g) => g.name).join(", ")})` : "");
  const [c] = await db.select().from(clients).where(eq(clients.id, it.hold.client));
  await db.transaction(async (tx) => {
    await tx.insert(holdHistory).values({ t: Date.now(), item: names, client: c?.name ?? "—", abono: it.hold!.abono, outcome });
    for (const id of group) await tx.update(items).set({ status: "En vitrina", hold: null }).where(eq(items.id, id));
    for (const id of group) await addEvent(tx, id, a, "Apartado liberado", `${outcome} · ${fmt(it.hold!.abono)}`, "warn");
    await logFeed(tx, a, "apartado", "🔒", `Apartado liberado: <b>${esc(names)}</b> (${esc(outcome)})`);
  });
}

/** Devolución: marca unidades devueltas y regresa los equipos al inventario. */
export async function refundSale(db: Db, a: Actor, saleId: string, rawReturns: unknown, reason: string) {
  need(a, "refund");
  const returns = z.array(z.coerce.number().int().min(0)).parse(rawReturns);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(sales).where(eq(sales.id, saleId)).for("update");
    if (!s) throw new AppError("Venta no encontrada", "notfound");
    let total = 0, n = 0;
    const lines = s.lines.map((l, i) => {
      const q = Math.max(0, Math.min(lineNet(l), returns[i] ?? 0));
      if (q) { total += Math.round(q * l.price * (1 - s.disc / 100)); n += q; }
      return { ...l, ret: (l.ret || 0) + q };
    });
    if (!n) throw new AppError("Indica qué se devuelve", "invalid");
    await tx.update(sales).set({ lines }).where(eq(sales.id, saleId));
    await allyDebts(tx, a, s.lines, (l, i) => -Math.max(0, Math.min(lineNet(l), returns[i] ?? 0)), s.no, "Devolución");
    for (const [i, l] of lines.entries()) {
      const q = Math.max(0, Math.min(lineNet(s.lines[i]), returns[i] ?? 0));
      if (!q) continue;
      const [it] = await tx.select().from(items).where(eq(items.id, l.item)).for("update");
      if (!it) continue;
      if (isQty(it)) await tx.update(items).set({ qty: it.qty + q }).where(eq(items.id, it.id));
      else await tx.update(items).set({ status: "En vitrina" }).where(eq(items.id, it.id));
      await addEvent(tx, it.id, a, "Devolución", `${s.no} · ${reason}`, "warn");
    }
    await logFeed(tx, a, "owner", "↩️", `Devolución en <b>${s.no}</b>: ${n} producto${n !== 1 ? "s" : ""} · ${fmt(total)} (${esc(reason)}) · ${esc(a.name)}`);
    return { total, n };
  });
}


const norm = (t: string) => t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
const ALLY_BANK_TAG = "Cliente pagó directo a la cuenta de la tienda";

/**
 * Si una transferencia entró a la cuenta de una tienda aliada (el banco escrito coincide con su cuenta o con su nombre),
 * ese dinero ya es de la tienda: se descuenta solo de lo que se le debe (pago registrado en su cartera).
 */
export async function allyBankPayments(tx: Db, a: Actor, pays: Payment[], no: string) {
  await tx.delete(allyMoves).where(and(eq(allyMoves.ref, no), eq(allyMoves.kind, "pago"), eq(allyMoves.by, "Sistema"), eq(allyMoves.method, "Transferencia")));
  const tr = pays.filter((p) => p.method === "Transferencia" && p.bank && norm(p.bank).length >= 3 && p.amount > 0);
  if (!tr.length) return;
  const list = (await tx.select().from(allies)).filter((x) => x.active);
  for (const p of tr) {
    const b = norm(p.bank!);
    const hits = list.filter((x) => { const ab = norm(x.bank), an = norm(x.name); return (ab && (ab === b || ab.includes(b))) || (an && (an === b || (b.length >= 4 && (an.includes(b) || b.includes(an))))); });
    const exact = hits.filter((x) => norm(x.bank) === b || norm(x.name) === b);
    const ally = exact.length === 1 ? exact[0] : hits.length === 1 ? hits[0] : null;
    if (!ally) continue;
    await tx.insert(allyMoves).values({ ally: ally.id, t: Date.now(), kind: "pago", amount: p.amount, ref: no, detail: `${ALLY_BANK_TAG} (${p.bank}) · venta ${no}`, by: "Sistema", method: "Transferencia", no: "" });
    await logFeed(tx, a, "owner", "🏦", `Transferencia de ${fmt(p.amount)} en ${no} entró a la cuenta de <b>${esc(ally.name)}</b>: se descontó de su cartera · ${esc(a.name)}`);
  }
}

/** Registra en la cuenta de cada tienda aliada (en consignación) lo que se le debe por lo vendido o devuelto. */
async function allyDebts(tx: Db, a: Actor, lines: SaleLine[], qtyOf: (l: SaleLine, i: number) => number, ref: string, what: string) {
  const ids = [...new Set(lines.filter((l) => l.ally).map((l) => l.ally!))];
  if (!ids.length) return;
  const consign = new Set((await tx.select().from(allies).where(inArray(allies.id, ids))).filter((x) => x.mode === "consignacion").map((x) => x.id));
  for (const [i, l] of lines.entries()) {
    const q = qtyOf(l, i);
    if (!l.ally || !q || !(l.cost > 0) || !(consign.has(l.ally) || !l.item)) continue;
    await tx.insert(allyMoves).values({ ally: l.ally, t: Date.now(), kind: "deuda", amount: q * l.cost, ref, detail: `${what}: ${l.name}${Math.abs(q) > 1 ? " ×" + Math.abs(q) : ""}`, by: a.name });
  }
}

/** Número de comprobante como valor ordenable (FV-2868 → 2868; sin número → 0). */
const invNum = (no: string) => { const m = /(\d+)\D*$/.exec(no); return m ? +m[1] : 0; };

/** Ventas ordenadas por número de comprobante, de la más alta a la más baja (si empatan, la más reciente primero). */
export async function listSales(db: Db) {
  const all = await db.select().from(sales).orderBy(desc(sales.t));
  return all.sort((a, b) => invNum(b.no) - invNum(a.no) || b.t - a.t);
}

/**
 * Borra una venta como si no se hubiera hecho: los equipos vuelven al inventario, las retomas que entraron con ella se quitan
 * y las deudas a tiendas aliadas que generó se anulan. Se niega si ya no se puede deshacer sin perder información.
 */
async function removeSale(tx: Db, a: Actor, s: typeof sales.$inferSelect) {
  if (s.holdPays != null) throw new AppError(`${s.no} viene de un apartado y no se puede borrar (usa «Devolución»)`, "conflict");
  const [claim] = await tx.select({ id: claims.id }).from(claims).where(eq(claims.sale, s.id)).limit(1);
  if (claim) throw new AppError(`${s.no} tiene un reclamo de garantía y no se puede borrar`, "conflict");
  const tradeIds = s.tradeins.map((t) => t.item);
  const trades = tradeIds.length ? await tx.select().from(items).where(inArray(items.id, tradeIds)).for("update") : [];
  const used = trades.find((t) => t.status !== "En vitrina" && t.status !== "En revisión");
  if (used) throw new AppError(`${s.no}: la retoma «${uname(used)}» ya se vendió o está en uso y no se puede borrar`, "conflict");
  for (const l of s.lines) {
    const net = lineNet(l);
    if (!l.item || net <= 0) continue;
    const [it] = await tx.select().from(items).where(eq(items.id, l.item)).for("update");
    if (!it) continue;
    if (isQty(it)) await tx.update(items).set({ qty: it.qty + net }).where(eq(items.id, it.id));
    else if (it.status === "Vendido") await tx.update(items).set({ status: "En vitrina" }).where(eq(items.id, it.id));
    else continue;
    await addEvent(tx, it.id, a, "Venta eliminada", `${s.no} borrada por ${a.name}: ${isQty(it) ? `+${net} al inventario` : "vuelve a vitrina"}`, "warn");
  }
  if (trades.length) await tx.delete(items).where(inArray(items.id, trades.map((t) => t.id)));
  await tx.delete(allyMoves).where(and(eq(allyMoves.ref, s.no), eq(allyMoves.kind, "deuda")));
  await tx.delete(allyMoves).where(and(eq(allyMoves.ref, s.no), eq(allyMoves.kind, "pago"), eq(allyMoves.by, "Sistema"), eq(allyMoves.method, "Transferencia")));
  await tx.delete(sales).where(eq(sales.id, s.id));
  return s;
}

/** Borra una sola venta (ver `removeSale`). Solo quien puede cambiar la configuración. */
export async function deleteSale(db: Db, a: Actor, saleId: string) {
  need(a, "settings");
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(sales).where(eq(sales.id, saleId)).for("update");
    if (!s) throw new AppError("Venta no encontrada", "notfound");
    await removeSale(tx, a, s);
    await logFeed(tx, a, "owner", "🗑️", `Venta <b>${s.no}</b> (${fmt(saleNet(s))}) borrada por ${esc(a.name)}`);
    return s.no;
  });
}

/** Cambia a mano el número de comprobante de una venta (por ejemplo, para que coincida con el de la factura física). */
export async function renameSale(db: Db, a: Actor, saleId: string, rawNo: unknown) {
  need(a, "settings");
  const no = z.string().trim().min(1, "Escribe el número de comprobante").max(20, "Máximo 20 caracteres").regex(/^[A-Za-z0-9-]+$/, "Solo letras, números y guion").parse(rawNo);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(sales).where(eq(sales.id, saleId)).for("update");
    if (!s) throw new AppError("Venta no encontrada", "notfound");
    if (s.no === no) return no;
    const [dup] = await tx.select({ id: sales.id }).from(sales).where(eq(sales.no, no)).limit(1);
    if (dup) throw new AppError(`Ya existe una venta con el número ${no}`, "conflict");
    await tx.update(sales).set({ no }).where(eq(sales.id, saleId));
    await tx.update(allyMoves).set({ ref: no }).where(and(eq(allyMoves.ref, s.no), inArray(allyMoves.kind, ["deuda", "pago"]), eq(allyMoves.by, "Sistema")));
    await tx.update(allyMoves).set({ ref: no }).where(and(eq(allyMoves.ref, s.no), eq(allyMoves.kind, "deuda")));
    await logFeed(tx, a, "owner", "🔢", `Comprobante <b>${esc(s.no)}</b> cambiado a <b>${esc(no)}</b> por ${esc(a.name)}`);
    return no;
  });
}

const editLine = z.object({
  price: copField("el precio", 0),
  cost: copField("el costo", 0),
  warr: z.coerce.number().int().min(0).max(60).default(0),
  serial: z.string().trim().max(40).default(""),
  serial2: z.string().trim().max(40).default(""),
  batt: z.preprocess((v) => (v === "" || v == null ? null : v), z.coerce.number().int().min(0, "La batería va de 0 a 100").max(100, "La batería va de 0 a 100").nullable()).default(null),
  /** Solo se cambia en productos fuera de inventario (los del inventario se corrigen con una devolución). */
  qty: z.coerce.number().int().min(1).max(1000).optional(),
});
type PayIn = { method: string; amount: number; t?: number; bank?: string; ref?: string; holder?: Holder | null };
/** Recalcula pagos, recargo, total y saldo pendiente de una venta a partir de sus líneas, descuento y pagos. */
function settle(cfg: typeof settings.$inferSelect, prepaid: number, lines: SaleLine[], disc: number, pays: PayIn[]) {
  const okMethods = new Set<string>([...METHODS, "Retoma", "Abono previo"]);
  const isMoney = (m: string) => m !== "Retoma" && m !== "Abono previo";
  const clean = pays.filter((p) => p.amount > 0).map((p) => {
    if (!okMethods.has(p.method)) throw new AppError(`Forma de pago no válida: ${p.method}`, "invalid");
    return p;
  });
  const total = saleNet({ lines, disc });
  const paid = clean.reduce((x, p) => x + p.amount, 0);
  const cashDue = total - prepaid - clean.filter((p) => !isMoney(p.method)).reduce((x, p) => x + p.amount, 0);
  const moneySum = clean.filter((p) => isMoney(p.method)).reduce((x, p) => x + p.amount, 0);
  // Si los pagos pasan del valor de los productos, lo que pasa es el recargo cobrado dentro de esos pagos (no se suma otra vez).
  const over = moneySum - Math.max(0, cashDue);
  const payments: Payment[] = clean.map((p) => {
    const fee = over > 0 || !isMoney(p.method) ? 0 : feeFor(surchargeOf(cfg, p.method), p.amount);
    return { method: p.method, amount: p.amount, ...(fee ? { fee } : {}), ...(p.t ? { t: p.t } : {}), ...(p.bank ? { bank: p.bank } : {}), ...(p.ref ? { ref: p.ref } : {}), ...(p.holder ? { holder: p.holder } : {}) };
  });
  const pending = Math.max(0, total - prepaid - paid);
  const surcharge = over > 0 ? over : payments.reduce((x, p) => x + (p.fee ?? 0), 0);
  const method = payments.length > 1 ? "Mixto" : payments[0]?.method ?? (prepaid ? "Abono previo" : "");
  return { payments, pending, surcharge, method, total };
}
export const editSaleInput = z.object({
  date: z.coerce.number().int().min(Date.UTC(2020, 0, 1), "La fecha de la venta no es válida").optional(),
  notes: z.string().trim().max(500).optional(),
  disc: z.coerce.number().min(0, "El descuento va de 0 a 100").max(100, "El descuento va de 0 a 100").optional(),
  lines: z.array(editLine),
  payments: z.array(z.object({ method: z.string().trim().min(1).max(40), amount: copField("el valor de cada pago", 0), t: z.coerce.number().int().optional(), bank: z.string().trim().max(40).default(""), ...payExtra })).max(12),
});

/**
 * Corrige una venta ya guardada: fecha, precios, costos, seriales, batería, garantía, cantidades de productos manuales,
 * descuento y pagos. El total y el saldo pendiente se recalculan solos. Solo quien puede cambiar la configuración.
 */
export async function editSale(db: Db, a: Actor, saleId: string, raw: unknown) {
  need(a, "settings");
  const v = editSaleInput.parse(raw);
  const cfg = await getSettings(db);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(sales).where(eq(sales.id, saleId)).for("update");
    if (!s) throw new AppError("Venta no encontrada", "notfound");
    if (v.lines.length !== s.lines.length) throw new AppError("La venta cambió: abre la venta de nuevo e inténtalo otra vez", "conflict");
    const lines: SaleLine[] = s.lines.map((l, i) => {
      const e = v.lines[i];
      if (e.qty !== undefined && e.qty !== l.qty) {
        if (l.item) throw new AppError(`«${l.name}» es del inventario: su cantidad se corrige con una devolución`, "invalid");
        if (e.qty < (l.ret || 0)) throw new AppError(`«${l.name}»: ya hay ${l.ret} devueltos`, "invalid");
      }
      const next: SaleLine = { ...l, price: l.gift ? 0 : e.price, cost: e.cost, warr: e.warr > 0 ? e.warr : l.warr === 0 ? 0 : cfg.warr[l.cond] > 0 ? cfg.warr[l.cond] : 1, serial: e.serial, qty: e.qty ?? l.qty };
      if (e.serial2) next.serial2 = e.serial2; else delete next.serial2;
      if (e.batt != null) next.batt = e.batt; else delete next.batt;
      return next;
    });
    const now = Date.now();
    if (v.date && v.date > now + 18 * 3600_000) throw new AppError("La fecha de la venta no puede ser futura", "invalid");
    const t = v.date ? Math.min(v.date, now) : s.t;
    const disc = v.disc ?? s.disc;
    const { payments, pending, surcharge, method, total } = settle(cfg, s.prepaid, lines, disc, v.payments);
    await tx.update(sales).set({ lines, payments, disc, total, pending, surcharge, method, t, ...(v.notes !== undefined ? { notes: v.notes } : {}) }).where(eq(sales.id, saleId));
    await allyBankPayments(tx, a, payments, s.no);
    // Si cambió algo que afecta lo que se le debe a una tienda proveedora, se rehace su deuda de esta venta.
    if (lines.some((l) => l.ally)) {
      await tx.delete(allyMoves).where(and(eq(allyMoves.ref, s.no), eq(allyMoves.kind, "deuda")));
      await allyDebts(tx, a, lines, (l) => lineNet(l), s.no, "Vendido");
    }
    const ch: string[] = [];
    lines.forEach((l, i) => {
      const o = s.lines[i];
      const d = diffText(o as never, l as never, { price: "precio", cost: "costo", warr: "garantía", serial: "IMEI/serie", serial2: "IMEI 2", qty: "cantidad", batt: "batería" }, (k, x) => (k === "price" || k === "cost" ? fmt(Number(x)) : x === "" || x == null ? "—" : String(x)));
      if (d.length) ch.push(`${esc(l.name)} (${d.join(", ")})`);
    });
    const pk = (ps: Payment[]) => ps.map((p) => `${p.method}${p.bank ? " " + p.bank : ""}${p.holder ? ` (de ${p.holder.name})` : ""} ${fmt(p.amount)}`).join(" + ") || "sin pagos";
    if (pk(s.payments) !== pk(payments)) ch.push(`pagos: ${esc(pk(s.payments))} → ${esc(pk(payments))}`);
    if (s.disc !== disc) ch.push(`descuento ${+s.disc.toFixed(1)}% → ${+disc.toFixed(1)}%`);
    if (s.t !== t) ch.push(`fecha ${new Date(s.t).toLocaleDateString("es-CO")} → ${new Date(t).toLocaleDateString("es-CO")}`);
    if (v.notes !== undefined && v.notes !== s.notes) ch.push("observaciones");
    await logFeed(tx, a, "owner", "✏️", `Venta <b>${esc(s.no)}</b> corregida por ${esc(a.name)}: total ${fmt(s.total)} → ${fmt(total)}${pending ? ` · saldo pendiente ${fmt(pending)}` : ""}${ch.length ? " · cambios: " + ch.join("; ") : ""}`);
    return { total, pending };
  });
}

const tradeEdit = z.object({
  name: z.string().trim().min(2, "Escribe el modelo del equipo").max(200),
  spec: z.string().trim().max(80).default(""),
  color: z.string().trim().max(60).default(""),
  cond: z.enum(CONDS),
  serial: z.string().trim().max(40).default(""),
  serial2: z.string().trim().max(40).default(""),
  batt: z.preprocess((v) => (v === "" || v == null ? null : typeof v === "string" ? v.replace(/[%\s]/g, "") : v), z.coerce.number({ error: "La batería debe ser un número entre 0 y 100" }).int().min(0, "La batería va de 0 a 100").max(100, "La batería va de 0 a 100").nullable()).default(null),
  sim: z.enum(["", "SIM", "eSIM"]).default(""),
  /** Lo que se le reconoce al cliente por el equipo (descuenta del saldo de la venta). */
  amount: copField("el valor de la retoma", 1),
  notes: z.string().trim().max(500).default(""),
});

/**
 * Edita con total libertad una retoma ya recibida en una venta: modelo, capacidad, color, condición, IMEI, batería, SIM, notas y valor.
 * El valor también corrige el pago «Retoma» de la factura y el saldo pendiente. Quien puede hacer retomas o cambiar la configuración.
 */
export async function editTradeIn(db: Db, a: Actor, saleId: string, itemId: string, raw: unknown) {
  if (!can(a, "tradein") && !can(a, "settings")) need(a, "tradein");
  const v = tradeEdit.parse(raw);
  const cfg = await getSettings(db);
  return db.transaction(async (tx) => {
    const [s] = await tx.select().from(sales).where(eq(sales.id, saleId)).for("update");
    if (!s) throw new AppError("Venta no encontrada", "notfound");
    const k = s.tradeins.findIndex((t) => t.item === itemId);
    if (k < 0) throw new AppError("Esa retoma no pertenece a esta venta", "notfound");
    const [it] = await tx.select().from(items).where(eq(items.id, itemId)).for("update");
    if (!it) throw new AppError("El equipo de la retoma ya no existe", "notfound");
    const old = s.tradeins[k];
    const serial = v.serial.replace(/\s+/g, ""), serial2 = v.serial2.replace(/\s+/g, "");
    // Pago «Retoma» de la factura: el de esta retoma (si hay uno por retoma) o, si no cuadran, el primero.
    const pays: PayIn[] = s.payments.map((p) => ({ ...p }));
    const idx = pays.flatMap((p, i) => (p.method === "Retoma" ? [i] : []));
    if (idx.length === s.tradeins.length) pays[idx[k]].amount = v.amount;
    else if (idx.length) pays[idx[0]].amount = Math.max(0, pays[idx[0]].amount + v.amount - old.amount);
    else pays.unshift({ method: "Retoma", amount: v.amount });
    const retomas = pays.filter((p) => p.method === "Retoma").reduce((x, p) => x + p.amount, 0);
    if (retomas > saleNet(s) - s.prepaid) throw new AppError(`Las retomas (${fmt(retomas)}) superan lo que se debe de la venta (${fmt(saleNet(s) - s.prepaid)}). Baja el valor o corrige antes los precios de la venta.`, "invalid");
    const r = settle(cfg, s.prepaid, s.lines, s.disc, pays);
    const before = { name: it.name, spec: it.spec, color: it.color, cond: it.cond, serial: it.serial, serial2: it.serial2, batt: it.batt, sim: it.sim, notes: it.notes, cost: it.cost };
    const after = { name: v.name, spec: v.spec, color: v.color, cond: v.cond, serial, serial2, batt: v.batt, sim: v.sim, notes: v.notes, cost: v.amount };
    const ch = diffText(before, after, { name: "modelo", spec: "capacidad", color: "color", cond: "condición", serial: "IMEI/serie", serial2: "IMEI 2", batt: "batería", sim: "SIM", notes: "notas", cost: "valor" }, (key, x) => (key === "cost" ? fmt(Number(x)) : x === "" || x == null ? "—" : String(x)));
    await tx.update(items).set(after).where(eq(items.id, itemId));
    const tradeins = s.tradeins.map((t, i) => (i === k ? { item: itemId, name: uname({ name: v.name, spec: v.spec }), serial, cond: v.cond, amount: v.amount } : t));
    await tx.update(sales).set({ tradeins, payments: r.payments, pending: r.pending, surcharge: r.surcharge, method: r.method, total: r.total }).where(eq(sales.id, saleId));
    if (ch.length) await addEvent(tx, itemId, a, "Retoma editada", `${s.no} · ${ch.join(", ")}`, "warn");
    await logFeed(tx, a, "owner", "🔄", `Retoma de <b>${esc(s.no)}</b> editada por ${esc(a.name)}: <b>${esc(uname({ name: v.name, spec: v.spec }))}</b>${ch.length ? " · " + ch.join("; ") : " (sin cambios)"}${r.pending !== s.pending ? ` · saldo pendiente ${fmt(s.pending)} → ${fmt(r.pending)}` : ""}`);
    return { pending: r.pending };
  });
}

export const DELETE_ALL_PHRASE = "BORRAR VENTAS";

/**
 * Borra, por tandas, las ventas hechas en el sistema (no las importadas: esas se deshacen en «Importar»).
 * `skip` = cuántas ventas que no se pudieron borrar ya quedaron al principio de la lista.
 */
export async function deleteAllSales(db: Db, a: Actor, rawConfirm: unknown, rawSkip: unknown = 0, rawRestart: unknown = null, batch = 25) {
  need(a, "settings");
  if (rawConfirm !== DELETE_ALL_PHRASE) throw new AppError(`Escribe «${DELETE_ALL_PHRASE}» para confirmar`, "invalid");
  const skip = z.coerce.number().int().min(0).parse(rawSkip);
  const restart = rawRestart == null || rawRestart === "" ? null : z.coerce.number().int().min(1).max(99_999_999).parse(rawRestart);
  const todo = await db.select({ id: sales.id, no: sales.no }).from(sales).where(eq(sales.source, "")).orderBy(asc(sales.id)).limit(batch).offset(skip);
  let deleted = 0;
  const blocked: string[] = [];
  for (const { id, no } of todo) {
    try {
      await db.transaction(async (tx) => {
        const [s] = await tx.select().from(sales).where(eq(sales.id, id)).for("update");
        if (s) await removeSale(tx, a, s);
      });
      deleted++;
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      blocked.push(e.message || no);
    }
  }
  if (deleted) await logFeed(db, a, "owner", "🗑️", `${deleted} venta${deleted !== 1 ? "s" : ""} borrada${deleted !== 1 ? "s" : ""} por ${esc(a.name)}`);
  const done = todo.length < batch;
  let restarted = false;
  // Con todas las ventas del sistema borradas, la numeración puede empezar de nuevo.
  if (done && restart && skip + blocked.length === 0) {
    const [left] = await db.select({ id: sales.id }).from(sales).where(eq(sales.source, "")).limit(1);
    if (!left) {
      await db.insert(counters).values({ key: "invoice", value: restart - 1 }).onConflictDoUpdate({ target: counters.key, set: { value: restart - 1 } });
      await logFeed(db, a, "owner", "🔢", `Numeración de comprobantes reiniciada: el siguiente será <b>${restart}</b> · ${esc(a.name)}`);
      restarted = true;
    }
  }
  return { deleted, blocked, done, skip: skip + blocked.length, restarted };
}
