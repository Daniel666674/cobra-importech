import { and, asc, desc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "@/db";
import { allies, allyMoves, imeiBlocklist, items, itemEvents, settings, tacModels, type ImeiCheck, type OfficialCheck } from "@/db/schema";
import { CONDS, catDefs, isMobile, noWarrantyOk } from "@/lib/catalog";
import { inspectionSchema, inspectionSummary, sellerSchema } from "@/lib/inspection";
import { luhnOk, officialGate, OFFICIAL_LABEL, OFFICIAL_TEXT, type OfficialResult } from "@/lib/imei";
import { uname, isQty } from "@/lib/items";
import { fmt } from "@/lib/format";
import { AppError, addEvent, can, copField, diffText, esc, logFeed, need, nextCounter, type Actor } from "./core";
import { blockImei, verifyImei } from "./imei";
import { pendingAlta, requestDelete } from "./approvals";

/** Batería: «87», «87%» o vacío (= sin dato). */
const batt = z.preprocess((v) => (v === "" || v == null ? null : typeof v === "string" ? v.replace(/[%\s]/g, "") : v),
  z.coerce.number({ error: "La batería debe ser un número entre 0 y 100" }).int("La batería va sin decimales").min(0, "La batería va de 0 a 100").max(100, "La batería va de 0 a 100").nullable());

export const itemInput = z.object({
  cat: z.string().trim().min(1, "Elige la categoría").max(40),
  /** Sede donde queda el producto (vacío = la sede por defecto). */
  branch: z.string().trim().max(60).default(""),
  name: z.string().trim().min(1, "Escribe el nombre del producto"),
  spec: z.string().trim().default(""),
  color: z.string().trim().default(""),
  cond: z.enum(CONDS).default("Nuevo"),
  serial: z.string().trim().default(""),
  serial2: z.string().trim().default(""),
  qty: z.coerce.number({ error: "Escribe la cantidad (número entero)" }).int("La cantidad va sin decimales").min(0, "La cantidad no puede ser negativa").default(1),
  cost: copField("el costo").default(0),
  /** Puede quedar en $0 (sin precio): no se vende hasta ponérselo (en la ficha o al cobrar en caja). */
  price: copField("el precio de venta", 0, 0).default(0),
  warr: z.coerce.number({ error: "Escribe la garantía en meses" }).int("La garantía va en meses enteros").min(0, "La garantía no puede ser negativa").max(60, "La garantía es de máximo 60 meses").default(12),
  src: z.string().trim().default("Importación"),
  batt: batt.default(null),
  notes: z.string().trim().default(""),
  min: z.coerce.number({ error: "Escribe el stock mínimo" }).int("El stock mínimo va sin decimales").min(0, "El stock mínimo no puede ser negativo").default(0),
  /** Tienda aliada dueña del producto; vacío = propio. */
  ally: z.string().trim().default(""),
  sim: z.enum(["", "SIM", "eSIM"]).default(""),
  inspection: inspectionSchema.nullable().default(null),
  seller: sellerSchema.nullable().default(null),
});
export type ItemInput = z.infer<typeof itemInput>;

const officialSchema = z.object({ crc: z.enum(["clean", "reported", "blocked"]), apple: z.enum(["clean", "locked"]) });
export type OfficialPayload = z.infer<typeof officialSchema>;

export async function branchName(db: Db) {
  const [s] = await db.select({ b: settings.branch }).from(settings).limit(1);
  return s?.b ?? "Tienda principal";
}
/** Sedes del negocio: las configuradas o, si no hay, solo la principal. */
export async function getBranches(db: Db): Promise<string[]> {
  const [s] = await db.select({ b: settings.branch, l: settings.branches }).from(settings).limit(1);
  const main = s?.b ?? "Tienda principal";
  return [...new Set([main, ...(s?.l ?? [])])];
}
/** Categorías del negocio (de fábrica + propias) con su orden y visibilidad. */
export async function getCatDefs(db: Db) {
  const [s] = await db.select({ c: settings.categories }).from(settings).limit(1);
  return catDefs(s?.c);
}

function checks(a: Actor, o: OfficialPayload): ImeiCheck {
  const mk = (r: OfficialResult): OfficialCheck => ({ r, by: a.id, name: a.name, t: Date.now() });
  return { crc: mk(o.crc), apple: mk(o.apple) };
}

/** Valida el segundo IMEI: 15 dígitos, dígito de control, distinto del primero y que no esté en otro equipo. */
export async function checkImei2(db: Db, raw: string, imei1: string, exceptId = "") {
  const v = raw.replace(/\D/g, "");
  if (!v) return "";
  if (v.length !== 15 || !luhnOk(v)) throw new AppError(`El IMEI 2 no es válido: «${raw}»`, "invalid");
  if (v === imei1) throw new AppError("El IMEI 2 no puede ser igual al IMEI 1", "invalid");
  const [dup] = await db.select({ id: items.id }).from(items).where(sql`(${items.serial} = ${v} or ${items.serial2} = ${v}) and ${items.id} <> ${exceptId}`).limit(1);
  if (dup) throw new AppError(`El IMEI 2 ya está registrado en ${dup.id}`, "invalid");
  const [bl] = await db.select({ r: imeiBlocklist.reason }).from(imeiBlocklist).where(eq(imeiBlocklist.imei, v)).limit(1);
  if (bl) throw new AppError(`El IMEI 2 está bloqueado: ${bl.r}`, "invalid");
  return v;
}

export type PreparedItem = Awaited<ReturnType<typeof prepareItem>>;

/**
 * Valida un producto nuevo sin guardarlo: permisos, IMEI (formato, duplicado, bloqueados) y verificación oficial.
 * Los iPhone exigen IMEI válido, no duplicado y verificación oficial registrada.
 */
export async function prepareItem(db: Db, a: Actor, raw: unknown, opts: { official?: unknown; ownerApproved?: boolean } = {}) {
  const input = itemInput.parse(raw);
  // Las retomas las puede recibir quien tenga el permiso de trade-in, aunque no edite el inventario.
  if (!(input.src === "Trade-in" && can(a, "tradein"))) need(a, "inv_edit");
  const isPhone = input.cat === "iPhone";
  // Samsung y Android: IMEI válido y consulta de la CRC cuando entran como retoma; el bloqueo de Apple solo aplica al iPhone.
  const mobile = isMobile(input.cat);
  const soft = input.src === "Trade-in"; // En retomas la verificación se registra pero no bloquea: el IMEI se puede escribir a mano.
  const needsCheck = isPhone && !soft;
  const def = (await getCatDefs(db)).find((c) => c.name === input.cat);
  if (!def) throw new AppError(`La categoría «${input.cat}» no existe: créala en Configuración → Categorías y sedes`, "invalid");
  if (!def.active) throw new AppError(`La categoría «${input.cat}» está desactivada en Configuración`, "invalid");
  const track = def.kind;
  const branches = await getBranches(db);
  if (input.branch && !branches.includes(input.branch)) throw new AppError(`La sede «${input.branch}» no existe: créala en Configuración → Categorías y sedes`, "invalid");
  const branch = input.branch || (a.branch && branches.includes(a.branch) ? a.branch : await branchName(db));
  let check: ImeiCheck | null = null;
  let verifyNote: { text: string; tone: string } | null = null;
  let ally: typeof allies.$inferSelect | null = null;
  if (input.ally) {
    [ally] = await db.select().from(allies).where(eq(allies.id, input.ally));
    if (!ally || !ally.active) throw new AppError("La tienda aliada no existe o está inactiva", "invalid");
    if (!(input.cost > 0)) throw new AppError("Escribe cuánto se le paga a la tienda aliada por este producto (costo)", "invalid");
    input.src = "Aliada: " + ally.name;
  }

  if (!noWarrantyOk({ cat: input.cat, track }) && input.warr < 1) throw new AppError("La garantía debe ser de al menos 1 mes (solo los accesorios pueden ir sin garantía)", "invalid");
  if (mobile && input.serial2) {
    // En retomas el IMEI 2 se acepta tal como se escribe.
    if (input.src === "Trade-in") input.serial2 = input.serial2.replace(/\D/g, "");
    else input.serial2 = await checkImei2(db, input.serial2, input.serial.replace(/\D/g, ""));
  }
  if (needsCheck) {
    const imei = input.serial.replace(/\D/g, "");
    const res = await verifyImei(db, imei, undefined, input.cat);
    if (res.verdict === "blocked")
      throw new AppError(res.steps.find((s) => s.state === "fail")?.detail ?? "IMEI no válido", "invalid");
    const off = officialSchema.safeParse(opts.official);
    const gate = officialGate(res.verdict, off.success ? off.data : {});
    if (!gate.canSave) {
      if (off.success && off.data.crc !== "clean") {
        await blockImei(db, imei, "Consulta oficial: " + OFFICIAL_TEXT[off.data.crc], a.name);
        await logFeed(db, a, "owner", "🚨", `Alerta al dueño: consulta oficial de IMEI <b>••${imei.slice(-6)}</b> → <b>${OFFICIAL_TEXT[off.data.crc]}</b> · verificó ${esc(a.name)}`);
      }
      throw new AppError(gate.message, "invalid");
    }
    if (gate.needsOwner && !opts.ownerApproved)
      throw new AppError("Hace falta la aprobación del propietario/a para ingresar este equipo.", "invalid");
    check = checks(a, off.data!);
    input.serial = imei;
    verifyNote =
      res.verdict === "clean"
        ? { text: "Formato, modelo y duplicado correctos", tone: "ok" }
        : { text: "Advertencia aprobada por el propietario/a: " + res.steps.filter((s) => s.state === "warn").map((s) => s.detail).join(" | "), tone: "warn" };
  } else if (soft && mobile) {
    // Retoma: se guarda el IMEI tal como se escribió; si se hizo la consulta oficial, queda registrada.
    const off = officialSchema.safeParse(opts.official);
    if (off.success) check = checks(a, off.data);
    const digits = input.serial.replace(/\D/g, "");
    if (digits) input.serial = digits;
    const res = digits.length === 15 ? await verifyImei(db, digits, undefined, input.cat).catch(() => null) : null;
    verifyNote = res?.verdict === "clean" ? { text: "Formato, modelo y duplicado correctos", tone: "ok" } : { text: digits ? "IMEI registrado a mano (sin verificación completa)" : "Retoma sin IMEI registrado", tone: "warn" };
  }
  return { input, track, check, verifyNote, isPhone, ally, sku: def.sku, branch };
}

/** Guarda un producto ya validado con `prepareItem` (dentro de la transacción que se le pase). */
export async function insertItem(tx: Db, a: Actor, p: PreparedItem, how: { title?: string; detail?: string } = {}) {
  const { input, track, check, verifyNote, isPhone, ally, branch } = p;
  const n = await nextCounter(tx, "item");
  const id = "I-" + String(n).padStart(4, "0");
  const row = {
    id, sku: p.sku + "-" + String(n).padStart(4, "0"), cat: input.cat, name: input.name, spec: input.spec,
    color: input.color, cond: input.cond, serial: input.serial, serial2: input.serial2, qty: track === "qty" ? input.qty : 1, cost: input.cost, price: input.price,
    warr: input.warr, branch, status: "En vitrina", acq: Date.now(), src: input.src, batt: input.batt, notes: input.notes, repairs: 0,
    sim: input.sim, min: input.min, track, imeiCheck: check, hold: null, ally: ally?.id ?? "", approval: pendingAlta(a),
    inspection: input.inspection ? { ...input.inspection, by: a.name, t: Date.now() } : null,
    seller: input.seller ? { ...input.seller, by: a.name, t: Date.now() } : null,
  };
  await tx.insert(items).values(row);
  await addEvent(tx, id, a, how.title ?? (row.src === "Trade-in" ? "Trade-in recibido" : "Ingreso al inventario"), how.detail ?? row.src + (track === "qty" ? " · " + row.qty + " unidades" : ""));
  if (!row.price) await addEvent(tx, id, a, "Sin precio de venta", "Quedó en $0: ponle precio en «Editar» o escríbelo al cobrar en caja", "warn");
  if (verifyNote) await addEvent(tx, id, a, "Verificación de IMEI", verifyNote.text, verifyNote.tone);
  if (check)
    for (const k of (isPhone ? ["crc", "apple"] : ["crc"]) as ("crc" | "apple")[])
      await addEvent(tx, id, a, "Consulta oficial · " + OFFICIAL_LABEL[k], `${OFFICIAL_TEXT[check[k].r]} · verificó ${check[k].name}`, check[k].r === "clean" ? "ok" : "warn");
  if (row.inspection) await addEvent(tx, id, a, "Inspección registrada", inspectionSummary(row.inspection), Object.values(row.inspection.checks).includes("falla") || row.inspection.icloud === "bloqueado" ? "warn" : "ok");
  if (row.seller?.declared) await addEvent(tx, id, a, "Acta de compra", `Entregó ${row.seller.name || "el cliente"}${row.seller.doc ? ` (${row.seller.docType} ${row.seller.doc})` : ""} · declaró ser el dueño${row.seller.idCopy ? " · copia de documento recibida" : ""}`);
  if (row.approval) await logFeed(tx, a, "owner", "🕒", `${esc(a.name)} ingresó <b>${esc(uname(row))}</b> · espera tu aprobación para venderse`);
  await addEvent(tx, id, a, "En vitrina", branch);
  if (ally?.mode === "compra") {
    const amount = row.cost * row.qty;
    await tx.insert(allyMoves).values({ ally: ally.id, t: Date.now(), kind: "deuda", amount, ref: id, detail: `Recibido: ${uname(row)}${track === "qty" ? " ×" + row.qty : ""}`, by: a.name });
  }
  if (isPhone && input.name) await tx.insert(tacModels).values({ tac: input.serial.slice(0, 8), name: input.name, t: Date.now(), by: a.name }).onConflictDoNothing();
  await logFeed(tx, a, "owner", "📦", `Nuevo ingreso: <b>${esc(uname(row))}</b>${track === "qty" ? " ×" + row.qty : ""}${ally ? " de " + esc(ally.name) : ""} por ${esc(a.name)}`);
  return row;
}

/** Crea un producto. Los iPhone exigen IMEI válido, no duplicado y verificación oficial registrada. */
export async function createItem(db: Db, a: Actor, raw: unknown, opts: { official?: unknown; ownerApproved?: boolean } = {}) {
  const p = await prepareItem(db, a, raw, opts);
  return db.transaction((tx) => insertItem(tx, a, p));
}

export const itemPatch = itemInput.pick({ sim: true, serial2: true, name: true, spec: true, color: true, cond: true, qty: true, cost: true, price: true, warr: true, batt: true, notes: true, min: true, src: true }).partial();

export async function updateItem(db: Db, a: Actor, id: string, raw: unknown) {
  need(a, "inv_edit");
  // Solo los campos enviados (los valores por defecto del esquema no deben borrar datos, p. ej. el IMEI 2 o la batería).
  const sent = raw && typeof raw === "object" ? Object.keys(raw).filter((k) => (raw as Record<string, unknown>)[k] !== undefined) : [];
  const patch = Object.fromEntries(Object.entries(itemPatch.parse(raw)).filter(([k]) => sent.includes(k))) as z.infer<typeof itemPatch>;
  return db.transaction(async (tx) => {
    const [it] = await tx.select().from(items).where(eq(items.id, id)).for("update");
    if (!it) throw new AppError("Producto no encontrado", "notfound");
    const ch: string[] = [];
    if (patch.price != null && patch.price !== it.price) ch.push(`Precio ${fmt(it.price)} → ${fmt(patch.price)}`);
    if (patch.cost != null && patch.cost !== it.cost) ch.push(`Costo ${fmt(it.cost)} → ${fmt(patch.cost)}`);
    if (patch.qty != null && isQty(it) && patch.qty !== it.qty) ch.push(`Cantidad ${it.qty} → ${patch.qty}`);
    if (patch.cond != null && patch.cond !== it.cond) ch.push(`Condición ${it.cond} → ${patch.cond}`);
    ch.push(...diffText(it as never, patch as never, { name: "Nombre", spec: "Detalle", color: "Color", serial2: "IMEI 2", batt: "Batería", warr: "Garantía (meses)", notes: "Notas", min: "Stock mínimo", sim: "Línea", src: "Origen" }));
    if (patch.serial2 != null) patch.serial2 = await checkImei2(tx, patch.serial2, it.serial, it.id);
    if (patch.warr != null && patch.warr < 1 && !noWarrantyOk(it)) throw new AppError("La garantía debe ser de al menos 1 mes (solo los accesorios pueden ir sin garantía)", "invalid");
    const next = { ...patch };
    if (!isQty(it)) delete next.qty;
    await tx.update(items).set(next).where(eq(items.id, id));
    await addEvent(tx, id, a, "Producto editado", ch.join(" · ") || "Sin cambios relevantes", ch.length ? "warn" : "");
    if (patch.price != null && patch.price !== it.price)
      await logFeed(tx, a, "reprice", "🏷️", `Precio de <b>${esc(uname(it))}</b>: ${fmt(it.price)} → ${fmt(patch.price)} por ${esc(a.name)}`);
    const [out] = await tx.select().from(items).where(eq(items.id, id));
    return out;
  });
}

export async function deleteItem(db: Db, a: Actor, id: string) {
  need(a, "inv_delete");
  // Quien no es la propietaria solo puede pedir la eliminación: el producto sigue igual hasta que ella apruebe.
  return requestDelete(db, a, id);
}

export type ItemFilter = { q?: string; cat?: string; excludeCat?: string; cond?: string; status?: string };

export async function listItems(db: Db, f: ItemFilter = {}) {
  const rows = await db.select().from(items).orderBy(desc(items.acq));
  const q = (f.q ?? "").toLowerCase().trim();
  return rows.filter((it) => {
    if (f.cat && it.cat !== f.cat) return false;
    if (f.excludeCat && it.cat === f.excludeCat) return false;
    if (f.cond && it.cond !== f.cond) return false;
    if (f.status === "stock" && !(isQty(it) ? it.qty > 0 : it.status !== "Vendido")) return false;
    if (f.status && f.status !== "stock" && it.status !== f.status) return false;
    if (q && !(`${it.name} ${it.spec} ${it.color} ${it.serial} ${it.serial2} ${it.sku} ${it.id}`.toLowerCase().includes(q))) return false;
    return true;
  });
}

export async function getItem(db: Db, id: string) {
  const [it] = await db.select().from(items).where(eq(items.id, id));
  if (!it) return null;
  const events = await db.select().from(itemEvents).where(eq(itemEvents.itemId, id)).orderBy(asc(itemEvents.t), asc(itemEvents.id));
  return { item: it, events };
}

/** Re-verificación de un equipo ya en inventario: automática + consulta oficial registrada por una persona. */
export async function reverifyItem(db: Db, a: Actor, id: string, rawOfficial: unknown) {
  need(a, "inv_view");
  const off = officialSchema.parse(rawOfficial);
  const [it] = await db.select().from(items).where(eq(items.id, id));
  if (!it || it.cat !== "iPhone") throw new AppError("Equipo no encontrado", "notfound");
  const auto = await verifyImei(db, it.serial, it.id);
  const check = checks(a, off);
  const bad: string[] = [];
  await db.transaction(async (tx) => {
    await addEvent(tx, id, a, "Re-verificación de IMEI (automática)", auto.verdict === "clean" ? "Sin cambios" : auto.steps.filter((s) => s.state !== "ok").map((s) => s.detail).join(" | "), auto.verdict === "clean" ? "ok" : "bad");
    for (const k of ["crc", "apple"] as const) {
      await addEvent(tx, id, a, "Consulta oficial · " + OFFICIAL_LABEL[k], `${OFFICIAL_TEXT[check[k].r]} · verificó ${check[k].name}`, check[k].r === "clean" ? "ok" : "bad");
      if (check[k].r !== "clean") bad.push(`${OFFICIAL_LABEL[k]}: ${OFFICIAL_TEXT[check[k].r]}`);
    }
    await tx.update(items).set({ imeiCheck: check }).where(eq(items.id, id));
    if (it.status === "En revisión" && check.crc.r === "clean" && check.apple.r === "clean") {
      await tx.update(items).set({ status: "En vitrina" }).where(eq(items.id, id));
      await addEvent(tx, id, a, "En vitrina", "Verificación oficial completa · " + it.branch, "ok");
    }
    if (check.crc.r !== "clean") await blockImei(tx, it.serial, "Consulta oficial: " + OFFICIAL_TEXT[check.crc.r], a.name);
    if (bad.length) await logFeed(tx, a, "owner", "🚨", `Re-verificación de <b>${esc(uname(it))}</b>: ${esc(bad.join(" · "))} · ${esc(a.name)}`);
  });
  return { bad };
}

export async function itemsByIds(db: Db, ids: string[]) {
  if (!ids.length) return [];
  return db.select().from(items).where(inArray(items.id, ids));
}
export { and };

/**
 * Importa modelos por TAC desde un CSV (por ejemplo el de la base abierta de Osmocom: tacdb.osmocom.org).
 * Acepta «tac,nombre» o «tac,marca,nombre…»; solo se guardan filas de Apple.
 */
export async function importTacCsv(db: Db, a: Actor, text: string) {
  need(a, "settings");
  if (text.length > 30_000_000) throw new AppError("El archivo es muy grande", "invalid");
  const rows: { tac: string; name: string; t: number; by: string }[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/)) {
    const cells = line.split(/[,;\t]/).map((c) => c.replace(/^"|"$/g, "").trim());
    const tac = cells[0]?.replace(/\D/g, "");
    if (!tac || tac.length !== 8 || seen.has(tac)) continue;
    const rest = cells.slice(1).filter(Boolean);
    if (!/apple|iphone/i.test(rest.join(" "))) continue;
    const name = rest.join(" ").replace(/^apple\s+(inc\.?)?\s*/i, "").trim();
    if (!name) continue;
    seen.add(tac);
    rows.push({ tac, name, t: Date.now(), by: a.name });
  }
  for (let i = 0; i < rows.length; i += 500)
    await db.insert(tacModels).values(rows.slice(i, i + 500)).onConflictDoUpdate({ target: tacModels.tac, set: { name: sqlExcluded("name") } });
  await logFeed(db, a, "owner", "📚", `Modelos por TAC importados: <b>${rows.length}</b> por ${esc(a.name)}`);
  return rows.length;
}
const sqlExcluded = (col: string) => sql.raw(`excluded."${col}"`);

/**
 * Pasa a vitrina todos los equipos «En revisión» sin registrar la consulta oficial uno por uno.
 * Solo administradores (permiso de usuarios); queda en el historial de cada equipo quién lo aprobó.
 */
export async function releaseAllReview(db: Db, a: Actor) {
  need(a, "inv_edit");
  need(a, "users");
  return db.transaction(async (tx) => {
    const rows = await tx.update(items).set({ status: "En vitrina" }).where(eq(items.status, "En revisión")).returning({ id: items.id });
    for (const r of rows) await addEvent(tx, r.id, a, "En vitrina", `Pasado a vitrina por ${a.name} sin consulta oficial registrada en el sistema`, "warn");
    if (rows.length) await logFeed(tx, a, "owner", "✅", `${rows.length} equipos pasados de «En revisión» a vitrina por <b>${esc(a.name)}</b>`);
    return rows.length;
  });
}

/** Pone precio a los productos sin precio de venta: costo + la ganancia en pesos que elija la tienda. */
export async function priceUnpriced(db: Db, a: Actor, gain: number) {
  need(a, "inv_edit");
  const g = copField("la ganancia en pesos", 1).parse(gain);
  return db.transaction(async (tx) => {
    const rows = await tx.update(items).set({ price: sql`${items.cost} + ${items.repairs} + ${g}` })
      .where(and(eq(items.price, 0), sql`${items.cost} > 0`, inArray(items.status, ["En vitrina", "En revisión"]))).returning({ id: items.id, price: items.price });
    for (const r of rows) await addEvent(tx, r.id, a, "Precio asignado", `Costo + reparaciones + ${fmt(g)} = ${fmt(r.price)}`);
    if (rows.length) await logFeed(tx, a, "reprice", "🏷️", `${rows.length} productos sin precio quedaron en costo + ${fmt(g)} · ${esc(a.name)}`);
    return rows.length;
  });
}

/** Guarda (o corrige) la inspección de un equipo ya ingresado. */
export async function saveInspection(db: Db, a: Actor, id: string, raw: unknown) {
  if (!can(a, "inv_edit") && !can(a, "tradein")) need(a, "inv_edit");
  const v = inspectionSchema.parse(raw);
  const [it] = await db.select().from(items).where(eq(items.id, id));
  if (!it) throw new AppError("Producto no encontrado", "notfound");
  const ins = { ...v, by: a.name, t: Date.now() };
  await db.update(items).set({ inspection: ins }).where(eq(items.id, id));
  await addEvent(db, id, a, "Inspección registrada", inspectionSummary(ins), Object.values(ins.checks).includes("falla") || ins.icloud === "bloqueado" ? "warn" : "ok");
}

/** Pasa `n` unidades de un accesorio (de la cantidad que tiene) a otra sede: se suman a la misma referencia de allá o se crea una. */
async function transferQty(tx: Db, a: Actor, it: typeof items.$inferSelect, branch: string, n: number) {
  const [dest] = await tx.select().from(items).where(and(eq(items.branch, branch), eq(items.track, "qty"), eq(items.name, it.name), eq(items.spec, it.spec), eq(items.color, it.color), eq(items.cond, it.cond), eq(items.cat, it.cat), eq(items.ally, it.ally), eq(items.cost, it.cost), eq(items.price, it.price), ne(items.status, "Vendido"))).limit(1).for("update");
  await tx.update(items).set({ qty: it.qty - n }).where(eq(items.id, it.id));
  let destId: string;
  if (dest) {
    destId = dest.id;
    await tx.update(items).set({ qty: dest.qty + n }).where(eq(items.id, dest.id));
  } else {
    const k = await nextCounter(tx, "item");
    destId = "I-" + String(k).padStart(4, "0");
    await tx.insert(items).values({ ...it, id: destId, sku: it.sku.replace(/-\d+$/, "") + "-" + String(k).padStart(4, "0"), qty: n, branch });
  }
  await addEvent(tx, it.id, a, "Traslado de sede", `${n} unidad${n !== 1 ? "es" : ""} ${it.branch || "—"} → ${branch} (quedan ${it.qty - n})`, "info");
  await addEvent(tx, destId, a, "Traslado de sede", `Llegaron ${n} unidad${n !== 1 ? "es" : ""} desde ${it.branch || "—"}`, "info");
  return destId;
}

/** Traslada un producto de una sede a otra y deja constancia en su historial. En los accesorios por cantidad se puede pasar solo una parte. */
export async function moveItemBranch(db: Db, a: Actor, id: string, rawBranch: unknown, rawQty?: unknown) {
  need(a, "inv_edit");
  const branch = z.string().trim().min(1, "Elige la sede").parse(rawBranch);
  const qty = rawQty === undefined || rawQty === "" || rawQty === null ? undefined : z.coerce.number().int().min(1, "Indica cuántas unidades").parse(rawQty);
  if (!(await getBranches(db)).includes(branch)) throw new AppError("Esa sede no existe", "invalid");
  return db.transaction(async (tx) => {
    const [it] = await tx.select().from(items).where(eq(items.id, id)).for("update");
    if (!it) throw new AppError("Producto no encontrado", "notfound");
    if (it.branch === branch) throw new AppError(`Ya está en ${branch}`, "conflict");
    if (qty !== undefined && isQty(it)) {
      if (qty > it.qty) throw new AppError(`Solo hay ${it.qty} de «${it.name}» en ${it.branch}`, "conflict");
      if (qty < it.qty) {
        await transferQty(tx, a, it, branch, qty);
        await logFeed(tx, a, "owner", "📦", `<b>${qty}</b> × ${esc(uname(it))} trasladadas de ${esc(it.branch || "—")} a ${esc(branch)} · ${esc(a.name)}`);
        return;
      }
    }
    await tx.update(items).set({ branch }).where(eq(items.id, id));
    await addEvent(tx, id, a, "Traslado de sede", `${it.branch || "—"} → ${branch}`, "info");
    await logFeed(tx, a, "owner", "📦", `<b>${esc(uname(it))}</b> trasladado de ${esc(it.branch || "—")} a ${esc(branch)} · ${esc(a.name)}`);
  });
}

/**
 * Traslada muchos productos de una vez a otra sede (p. ej. para surtir una tienda nueva).
 * Se indican por id o por IMEI/serial. Los que ya están en esa sede, los vendidos y los que no existen se informan y se saltan.
 */
export async function moveItemsBranch(db: Db, a: Actor, raw: unknown) {
  need(a, "inv_edit");
  const v = z.object({ branch: z.string().trim().min(1, "Elige la sede"), refs: z.array(z.string().trim().min(1)).max(300).default([]) }).parse(raw);
  // «P-204*5» = 5 unidades de ese accesorio (sin «*N» pasan todas las que haya).
  const parsed = v.refs.map((r) => { const m = /^(.+?)\s*\*\s*(\d+)$/.exec(r); return m ? { ref: m[1].trim(), n: +m[2] } : { ref: r, n: 0 }; });
  const want = new Map(parsed.map((p) => [p.ref, p.n]));
  const refs = [...want.keys()];
  if (!refs.length) throw new AppError("Elige o escanea al menos un producto", "invalid");
  if (!(await getBranches(db)).includes(v.branch)) throw new AppError("Esa sede no existe", "invalid");
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(items).where(or(inArray(items.id, refs), inArray(items.serial, refs), inArray(items.serial2, refs))).for("update");
    const skipped: { ref: string; why: string }[] = [];
    for (const r of refs) if (!rows.some((it) => it.id === r || it.serial === r || it.serial2 === r)) skipped.push({ ref: r, why: "no hay un producto con ese código o IMEI" });
    const moved: string[] = [];
    const from = new Set<string>();
    for (const it of rows) {
      if (it.status === "Vendido") { skipped.push({ ref: uname(it), why: "ya está vendido" }); continue; }
      if (it.branch === v.branch) { skipped.push({ ref: uname(it), why: `ya está en ${v.branch}` }); continue; }
      const n = [it.id, it.serial, it.serial2].map((k) => want.get(k)).find((x) => x) ?? 0;
      if (n && isQty(it)) {
        if (n > it.qty) { skipped.push({ ref: uname(it), why: `solo hay ${it.qty}` }); continue; }
        if (n < it.qty) { await transferQty(tx, a, it, v.branch, n); from.add(it.branch || "—"); moved.push(it.id); continue; }
      }
      await tx.update(items).set({ branch: v.branch }).where(eq(items.id, it.id));
      await addEvent(tx, it.id, a, "Traslado de sede", `${it.branch || "—"} → ${v.branch}`, "info");
      from.add(it.branch || "—");
      moved.push(it.id);
    }
    if (moved.length) await logFeed(tx, a, "owner", "📦", `<b>${moved.length}</b> producto${moved.length !== 1 ? "s" : ""} trasladado${moved.length !== 1 ? "s" : ""} de ${[...from].map(esc).join(", ")} a <b>${esc(v.branch)}</b> · ${esc(a.name)}`);
    return { moved: moved.length, skipped };
  });
}
