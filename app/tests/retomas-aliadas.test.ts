import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { allyMoves, clients, items, sales, tacModels } from "@/db/schema";
import { withCheck } from "@/lib/imei-test";
import { allyDetail, allySummary, payAlly, saveAlly } from "@/server/allies";
import type { Actor } from "@/server/core";
import { createItem } from "@/server/inventory";
import { createSale, deleteSale, editSale, refundSale } from "@/server/sales";
import { verifyImei } from "@/server/imei";
import { freshDb } from "./helpers";

const owner: Actor = { id: "u2", name: "Angelica", perms: ["approve", "inv_view", "inv_edit", "sell", "discount", "refund", "tradein", "cost_view", "purchase"], locked: false };
const seller: Actor = { id: "u3", name: "Anderson", perms: ["inv_view", "sell"], locked: false };
const OK = { crc: "clean", apple: "clean" };
const tradePhone = (imei: string, cost = 1_500_000) => ({ cat: "iPhone", batt: 90, name: "iPhone 13", spec: "128 GB", color: "Azul", cond: "Usado", serial: imei, cost, price: 2_100_000, warr: 1, seller: { declared: true } });

let db: Db;
let clientId: string;
beforeAll(async () => {
  db = await freshDb();
  clientId = "c-ret";
  await db.insert(tacModels).values({ tac: "35822002", name: "iPhone 13", t: Date.now(), by: "prueba" }).onConflictDoNothing();
  await db.insert(clients).values({ id: clientId, name: "Laura Ríos", doc: "1010101010", phone: "3001112233", email: "", notes: "" });
});
const stockPhone = async () => (await db.select().from(items)).find((i) => i.status === "En vitrina" && i.track === "unit" && i.price > 3_000_000 && !i.ally)!;

describe("retoma como parte de pago", () => {
  it("el equipo entra solo al inventario y su valor cuenta como pago", async () => {
    const it = await stockPhone();
    const imei = withCheck("35822002100001");
    const s = await createSale(db, owner, {
      lines: [{ item: it.id, qty: 1 }], client: clientId,
      tradeins: [{ item: tradePhone(imei), official: OK }],
      payments: [{ method: "Transferencia", amount: it.price - 1_500_000 }],
    });
    expect(s.total).toBe(it.price);
    expect(s.payments).toEqual([{ method: "Retoma", amount: 1_500_000 }, { method: "Transferencia", amount: it.price - 1_500_000 }]);
    expect(s.tradeins).toHaveLength(1);
    const [got] = await db.select().from(items).where(eq(items.id, s.tradeins[0].item));
    expect(got).toMatchObject({ serial: imei, status: "En vitrina", cost: 1_500_000, price: 2_100_000, src: "Trade-in", cond: "Usado" });
    expect(got.notes).toContain(`Recibido como parte de pago en ${s.no} de Laura Ríos (C.C. 1010101010`);
    expect(got.imeiCheck?.crc.r).toBe("clean");
  });
  it("la retoma puede cubrir todo el valor (sin otros pagos)", async () => {
    const it = await stockPhone();
    const s = await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], client: clientId, tradeins: [{ item: tradePhone(withCheck("35822002100002"), it.price), official: OK }] });
    expect(s.payments).toEqual([{ method: "Retoma", amount: it.price }]);
  });
  it("la retoma exige permiso; la verificación oficial y el IMEI se pueden escribir a mano", async () => {
    const it = await stockPhone();
    const base = { lines: [{ item: it.id, qty: 1 }], payments: [{ method: "Efectivo", amount: it.price - 1_500_000 }] };
    await expect(createSale(db, seller, { ...base, client: clientId, tradeins: [{ item: tradePhone(withCheck("35822002100003")), official: OK }] })).rejects.toThrow(/permiso/);
    // Sin consulta oficial y con IMEI escrito a mano: se recibe igual (queda anotado).
    const free = await createSale(db, owner, { ...base, client: clientId, tradeins: [{ item: tradePhone("123456789012345") }] });
    expect(free.tradeins).toHaveLength(1);
    expect((await db.select().from(items).where(eq(items.serial, "123456789012345")))[0].imeiCheck).toBeNull();
  });
  it("si la retoma supera el total, no se mezcla con la venta", async () => {
    const it = await stockPhone();
    await expect(createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], client: clientId, tradeins: [{ item: tradePhone(withCheck("35822002100004"), it.price + 10_000), official: OK }] })).rejects.toThrow(/supera/);
  });
  it("los pagos deben cuadrar con lo que falta después de la retoma", async () => {
    const it = await stockPhone();
    await expect(createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], client: clientId, tradeins: [{ item: tradePhone(withCheck("35822002100005")), official: OK }], payments: [{ method: "Efectivo", amount: it.price }] })).rejects.toThrow(/superan/);
  });
  it("un equipo que la tienda vendió antes puede volver como retoma", async () => {
    const [sold] = (await db.select().from(items)).filter((i) => i.status === "Vendido" && i.cat === "iPhone" && i.serial.length === 15);
    const r = await verifyImei(db, sold.serial);
    expect(r.verdict).not.toBe("blocked");
    expect(r.steps.map((x) => x.detail).join(" ")).toMatch(/Lo vendimos antes/);
  });
});

describe("tiendas aliadas", () => {
  let consig: string, compra: string;
  it("crea aliadas (solo con permiso)", async () => {
    consig = await saveAlly(db, owner, null, { name: "Celulares Don Pedro", mode: "consignacion", phone: "3005550000" });
    compra = await saveAlly(db, owner, null, { name: "iStore Centro", mode: "compra" });
    await expect(saveAlly(db, seller, null, { name: "X tienda" })).rejects.toThrow(/permiso/);
  });
  it("producto de aliada exige lo que se le paga; en compra se le debe desde que se recibe", async () => {
    await expect(createItem(db, owner, { cat: "Accesorios", name: "Funda", price: 80_000, cost: 0, qty: 2, ally: consig })).rejects.toThrow(/se le paga/);
    const a = await createItem(db, owner, { cat: "Accesorios", name: "Cargador 20 W", price: 120_000, cost: 70_000, qty: 3, ally: compra });
    expect(a).toMatchObject({ ally: compra, src: "Aliada: iStore Centro" });
    const [s] = (await allySummary(db)).filter((x) => x.id === compra);
    expect(s.balance).toBe(210_000);
  });
  it("en consignación se le debe al vender, con la ganancia de la tienda; la devolución lo descuenta", async () => {
    const it = await createItem(db, owner, { cat: "iPhone", batt: 90, name: "iPhone 14", spec: "128 GB", cond: "Usado", serial: withCheck("35822002100099"), price: 2_800_000, cost: 2_300_000, warr: 1, ally: consig }, { official: OK });
    let [s] = (await allySummary(db)).filter((x) => x.id === consig);
    expect(s).toMatchObject({ balance: 0, stockUnits: 1, stockCost: 2_300_000 });
    const sale = await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], discount: { type: "cop", value: 100_000 }, discReason: "Cliente", payments: [{ method: "Efectivo", amount: 2_700_000 }] });
    expect(sale.lines[0].ally).toBe(consig);
    [s] = (await allySummary(db)).filter((x) => x.id === consig);
    expect(s).toMatchObject({ balance: 2_300_000, soldUnits: 1, revenue: 2_700_000, cost: 2_300_000, earned: 400_000, stockUnits: 0 });
    await refundSale(db, owner, sale.id, [1], "No le gustó");
    [s] = (await allySummary(db)).filter((x) => x.id === consig);
    expect(s).toMatchObject({ balance: 0, soldUnits: 0, earned: 0, stockUnits: 1 });
    const moves = await db.select().from(allyMoves).where(eq(allyMoves.ally, consig));
    expect(moves.map((m) => m.amount)).toEqual([2_300_000, -2_300_000]);
  });
  it("pagos a la aliada: no más de lo que se debe", async () => {
    const [it] = (await db.select().from(items)).filter((i) => i.ally === consig);
    await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], payments: [{ method: "Efectivo", amount: it.price }] });
    await expect(payAlly(db, owner, consig, { amount: 2_300_001 })).rejects.toThrow(/anticipo/);
    expect(await payAlly(db, owner, consig, { amount: 1_000_000, note: "Abono" })).toMatchObject({ no: "CE-0001", balance: 1_300_000 });
    expect((await payAlly(db, owner, consig, { amount: 1_300_000 })).balance).toBe(0);
    const d = await allyDetail(db, consig);
    expect(d!.summary).toMatchObject({ balance: 0, paid: 2_300_000, earned: 500_000 });
    expect(d!.sold).toHaveLength(1);
  });
  it("una venta sin productos de aliadas no toca sus cuentas", async () => {
    const before = (await db.select().from(allyMoves)).length;
    const it = await stockPhone();
    await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], payments: [{ method: "Efectivo", amount: it.price }] });
    expect((await db.select().from(allyMoves)).length).toBe(before);
    expect((await db.select().from(sales).where(eq(sales.id, "x"))).length).toBe(0);
  });
});

describe("cartera: anticipos, edades y anulación", () => {
  let id: string;
  it("varios anticipos quedan a favor y se cruzan solos con la próxima deuda", async () => {
    id = await saveAlly(db, owner, null, { name: "TecnoCel Unicentro", mode: "compra", terms: 15 });
    const a1 = await payAlly(db, owner, id, { amount: 500_000, method: "Nequi", ref: "M123", advance: true });
    const a2 = await payAlly(db, owner, id, { amount: 300_000, method: "Efectivo", advance: true });
    expect([a1.balance, a2.balance]).toEqual([-500_000, -800_000]);
    let [s] = (await allySummary(db)).filter((x) => x.id === id);
    expect(s).toMatchObject({ balance: 0, advance: 800_000 });
    await createItem(db, owner, { cat: "Accesorios", name: "Cargadores 20 W", price: 90_000, cost: 50_000, qty: 20, ally: id });
    [s] = (await allySummary(db)).filter((x) => x.id === id);
    expect(s).toMatchObject({ balance: 200_000, advance: 0 });
    expect(s.age).toMatchObject({ d0_30: 200_000, overdue: 0 });
  });
  it("sin marcar anticipo no deja pagar de más", async () => {
    await expect(payAlly(db, owner, id, { amount: 250_000 })).rejects.toThrow(/anticipo/);
    expect((await payAlly(db, owner, id, { amount: 250_000, advance: true })).balance).toBe(-50_000);
  });
  it("edades y vencido: lo pagado se aplica primero a lo más antiguo", async () => {
    const { aging } = await import("@/server/allies");
    const d = 864e5, now = Date.UTC(2026, 5, 30);
    const moves = [{ kind: "deuda", amount: 100, t: now - 100 * d }, { kind: "deuda", amount: 200, t: now - 45 * d }, { kind: "deuda", amount: 300, t: now - 5 * d }, { kind: "pago", amount: 150, t: now - d }];
    expect(aging(moves, 30, now)).toMatchObject({ d90: 0, d31_60: 150, d0_30: 300, overdue: 150, advance: 0 });
    expect(aging([...moves, { kind: "pago", amount: 1000, t: now }], 30, now)).toMatchObject({ d0_30: 0, overdue: 0, advance: 550 });
  });
  it("solo la propietaria anula un pago; deja de contar", async () => {
    const { voidAllyPay } = await import("@/server/allies");
    const [m] = (await db.select().from(allyMoves).where(eq(allyMoves.ally, id))).filter((x) => x.kind === "pago" && x.method === "Nequi");
    await expect(voidAllyPay(db, { ...owner, perms: owner.perms.filter((p) => p !== "approve") }, m.id, "Error")).rejects.toThrow(/propietaria/);
    await voidAllyPay(db, owner, m.id, "Se registró dos veces");
    const [s] = (await allySummary(db)).filter((x) => x.id === id);
    expect(s).toMatchObject({ balance: 450_000, advance: 0 });
  });
});

describe("recargo por forma de pago", () => {
  it("Addi +12 %, Vanti +6 %, crédito +7 %: el cliente paga más y la venta de productos no cambia", async () => {
    const it = await stockPhone();
    const half = Math.round(it.price / 2);
    const s = await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], payments: [{ method: "Addi", amount: half }, { method: "Efectivo", amount: it.price - half }] });
    expect(s.total).toBe(it.price);
    expect(s.payments[0]).toEqual({ method: "Addi", amount: half, fee: Math.round(half / 0.88) - half });
    expect(s.payments[1].fee).toBeUndefined();
    expect(s.surcharge).toBe(Math.round(half / 0.88) - half);
    const it2 = await stockPhone();
    const s2 = await createSale(db, owner, { lines: [{ item: it2.id, qty: 1 }], payments: [{ method: "Tarjeta crédito", amount: it2.price }] });
    expect(s2.surcharge).toBe(Math.round(it2.price / 0.93) - it2.price);
    const it3 = await stockPhone();
    const s3 = await createSale(db, owner, { lines: [{ item: it3.id, qty: 1 }], payments: [{ method: "Vanti", amount: it3.price }] });
    expect(s3.surcharge).toBe(Math.round(it3.price / 0.94) - it3.price);
  });
});

describe("producto fuera de inventario", () => {
  it("se factura sin tocar el inventario, con IMEI y garantía en el comprobante", async () => {
    const before = (await db.select().from(items)).length;
    const s = await createSale(db, owner, { custom: [{ name: "iPhone 15 Pro", spec: "256 GB", batt: 88, cond: "Usado", serial: "356000000000000", price: 3_000_000, cost: 2_500_000, warr: 3 }], payments: [{ method: "Efectivo", amount: 3_000_000 }] });
    expect(s.total).toBe(3_000_000);
    expect(s.lines[0]).toMatchObject({ item: "", name: "iPhone 15 Pro · 256 GB", serial: "356000000000000", warr: 3, cost: 2_500_000 });
    expect((await db.select().from(items)).length).toBe(before);
    const it = await stockPhone();
    const s2 = await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], custom: [{ name: "Cargador", price: 100_000 }], payments: [{ method: "Efectivo", amount: it.price + 100_000 }] });
    expect(s2.lines).toHaveLength(2);
    await expect(createSale(db, owner, { payments: [] })).rejects.toThrow(/al menos un producto/);
  });
});

describe("fechas con calendario y control de pagos", () => {
  it("fecha acordada de pago: pasada la fecha el saldo sale vencido", async () => {
    const { aging } = await import("@/server/allies");
    const d = 864e5, now = Date.UTC(2026, 9, 20, 15);
    const moves = [{ kind: "deuda", amount: 400, t: now - 3 * d }];
    expect(aging(moves, 0, now, now + 5 * d).overdue).toBe(0);
    expect(aging(moves, 0, now, now - 2 * d).overdue).toBe(400);
  });
  it("historial de pagos con filtros por fecha, tienda y forma de pago", async () => {
    const { paymentsLog } = await import("@/server/allies");
    const id = await saveAlly(db, owner, null, { name: "Mundo iPhone Medellín", mode: "compra", due: Date.now() + 15 * 864e5 });
    const old = new Date(); old.setMonth(old.getMonth() - 2);
    await payAlly(db, owner, id, { amount: 100_000, method: "Nequi", advance: true, t: old.getTime() });
    await payAlly(db, owner, id, { amount: 200_000, method: "Efectivo", advance: true });
    const all = await paymentsLog(db, { ally: id });
    expect(all).toMatchObject({ total: 300_000, count: 2 });
    const recent = await paymentsLog(db, { ally: id, from: Date.now() - 864e5 });
    expect(recent.rows.map((m) => m.amount)).toEqual([200_000]);
    expect((await paymentsLog(db, { ally: id, method: "Nequi" })).total).toBe(100_000);
  });
});

describe("transferencia al banco de una tienda aliada", () => {
  it("se descuenta sola de la cartera de esa tienda; al borrar la venta vuelve la deuda", async () => {
    const ally = await saveAlly(db, owner, null, { name: "Carmacel", bank: "Llave Carmacel", mode: "consignacion" });
    const it = await stockPhone();
    const s = await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], payments: [{ method: "Efectivo", amount: it.price - 1_000_000 }, { method: "Transferencia", amount: 1_000_000, bank: "LLAVE CARMACEL" } ] });
    const id = ally;
    const moves = await db.select().from(allyMoves).where(eq(allyMoves.ally, id));
    const pago = moves.find((m) => m.kind === "pago" && m.ref === s.no);
    expect(pago?.amount).toBe(1_000_000);
    await deleteSale(db, { ...owner, perms: [...owner.perms, "settings"] }, s.id);
    expect((await db.select().from(allyMoves).where(eq(allyMoves.ally, id))).filter((m) => m.kind === "pago" && m.ref === s.no)).toHaveLength(0);
  });
});

describe("descuento del proveedor en la cartera de una aliada", () => {
  it("baja el saldo sin sacar dinero de la caja y no puede pasar de lo que se debe", async () => {
    const { cajaDay, bogotaToday } = await import("@/server/caja");
    const { allies } = await import("@/db/schema");
    await db.insert(allies).values({ id: "A-desc", name: "Tienda Descuento", contact: "", phone: "", doc: "", mode: "consignacion", notes: "", active: true, t: Date.now(), terms: 0, bank: "", due: null });
    const ally = { id: "A-desc" };
    await db.insert(allyMoves).values({ ally: ally.id, t: Date.now(), kind: "deuda", amount: 500_000, ref: "T-1", detail: "x", by: "t" });
    const before = (await cajaDay(db, bogotaToday())).outs.length;
    const bal0 = 500_000;
    await expect(payAlly(db, owner, ally.id, { amount: bal0 + 1, method: "Descuento" })).rejects.toThrow(/no puede superar/);
    const r = await payAlly(db, owner, ally.id, { amount: 100_000, method: "Descuento", note: "pronto pago" });
    expect(r.balance).toBe(bal0 - 100_000);
    expect((await cajaDay(db, bogotaToday())).outs.length).toBe(before);
  });
});

describe("producto anterior agregado a mano a la cuenta de una aliada", () => {
  it("suma la deuda con su fecha, sin tocar el inventario; luego se abona y se puede anular", async () => {
    const { allies } = await import("@/db/schema");
    const { addAllyDebt, voidAllyPay } = await import("@/server/allies");
    await db.insert(allies).values({ id: "A-ant", name: "Proveedor Antiguo", contact: "", phone: "", doc: "", mode: "consignacion", notes: "", active: true, t: Date.now(), terms: 30, bank: "", due: null });
    const nItems = (await db.select().from(items)).length;
    const hace3m = Date.now() - 90 * 86_400_000;
    const r = await addAllyDebt(db, owner, "A-ant", { product: "iPhone 14 Pro 128 GB", serial: "35111", amount: 3_000_000, t: hace3m });
    expect(r.balance).toBe(3_000_000);
    expect((await db.select().from(items)).length).toBe(nItems);
    const pay = await payAlly(db, owner, "A-ant", { amount: 1_000_000, method: "Efectivo", t: hace3m + 30 * 86_400_000 });
    expect(pay.balance).toBe(2_000_000);
    const d = await allyDetail(db, "A-ant");
    expect(d!.summary.balance).toBe(2_000_000);
    expect(d!.summary.age.overdue).toBeGreaterThan(0); // deuda de 3 meses con plazo de 30 días
    await expect(addAllyDebt(db, seller, "A-ant", { product: "x1", amount: 5 })).rejects.toThrow(/permiso/);
    await expect(addAllyDebt(db, owner, "A-ant", { product: "iPhone", amount: 5, t: Date.now() + 9 * 86_400_000 })).rejects.toThrow(/futura/);
    const debt = (await db.select().from(allyMoves).where(eq(allyMoves.ally, "A-ant"))).find((m) => m.kind === "deuda")!;
    await voidAllyPay(db, owner, debt.id, "error de captura");
    const after = (await allyDetail(db, "A-ant"))!.summary;
    expect(after.balance).toBe(0);
    expect(after.advance).toBe(1_000_000); // el abono ya hecho queda a favor al anular la deuda
  });
});
