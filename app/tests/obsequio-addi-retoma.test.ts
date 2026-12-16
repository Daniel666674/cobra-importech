import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { clients, feed, items, sales } from "@/db/schema";
import { withCheck } from "@/lib/imei-test";
import { bogotaToday, cajaDay, dayRange, payPending, receivables } from "@/server/caja";
import type { Actor } from "@/server/core";
import { createSale, editSale, editTradeIn } from "@/server/sales";
import { globalSearch } from "@/server/search";
import { freshDb } from "./helpers";

const owner: Actor = { id: "u2", name: "Angelica", perms: ["approve", "inv_view", "inv_edit", "sell", "discount", "refund", "tradein", "cost_view", "purchase", "settings", "clients", "reports", "workshop"], locked: false };
const seller: Actor = { id: "u3", name: "Anderson", perms: ["inv_view", "sell"], locked: false };
const OK = { crc: "clean", apple: "clean" };
const tradePhone = (imei: string, cost = 1_500_000) => ({ cat: "iPhone", batt: 90, name: "iPhone 13", spec: "128 GB", color: "Azul", cond: "Usado", serial: imei, cost, price: 2_100_000, warr: 1, seller: { declared: true } });

let db: Db;
let clientId: string;
beforeAll(async () => {
  db = await freshDb();
  clientId = "c-ob";
  await db.insert(clients).values({ id: clientId, name: "Marta Gómez", doc: "52111222", phone: "3151112233", email: "", notes: "" });
});
const phone = async () => (await db.select().from(items)).find((i) => i.status === "En vitrina" && i.track === "unit" && i.price > 3_000_000 && !i.ally)!;
const acc = async () => (await db.select().from(items)).find((i) => i.cat === "Accesorios" && i.track === "qty" && i.qty >= 3 && i.price > 0)!;

describe("obsequio", () => {
  it("descuenta del inventario pero figura en $0, sin alarma de venta bajo costo", async () => {
    const p = await phone(), a = await acc();
    const before = a.qty;
    const s = await createSale(db, seller, { lines: [{ item: p.id, qty: 1 }, { item: a.id, qty: 1, gift: true }], client: clientId, payments: [{ method: "Efectivo", amount: p.price }] });
    expect(s.total).toBe(p.price);
    const gl = s.lines.find((l) => l.item === a.id)!;
    expect(gl).toMatchObject({ price: 0, gift: true, giftValue: a.price });
    expect(gl.cost).toBeGreaterThan(0);
    const [after] = await db.select().from(items).where(eq(items.id, a.id));
    expect(after.qty).toBe(before - 1);
    // el precio del producto en el inventario no cambia
    expect(after.price).toBe(a.price);
    const log = (await db.select().from(feed)).map((f) => f.x).join("\n");
    expect(log).toContain("Obsequio en " + s.no);
    expect(log).not.toContain(`venta bajo costo</b> en ${s.no}`);
  });
  it("una venta solo de obsequio se emite en $0 sin pagos", async () => {
    const a = await acc();
    const s = await createSale(db, seller, { lines: [{ item: a.id, qty: 2, gift: true }], client: null });
    expect(s.total).toBe(0);
    expect(s.pending).toBe(0);
    expect((await db.select().from(items).where(eq(items.id, a.id)))[0].qty).toBe(a.qty - 2);
  });
});

describe("Addi a nombre de otra persona", () => {
  it("guarda el titular en el pago, lo muestra en el historial y se encuentra con la búsqueda", async () => {
    const p = await phone();
    const s = await createSale(db, seller, { lines: [{ item: p.id, qty: 1 }], client: clientId, payments: [{ method: "Addi", amount: p.price, holder: { name: "Rosa Pardo", doc: "41222333", rel: "Familiar" } }] });
    const pay = s.payments.find((x) => x.method === "Addi")!;
    expect(pay.holder).toEqual({ name: "Rosa Pardo", doc: "41222333", rel: "Familiar", phone: "" });
    const log = (await db.select().from(feed)).map((f) => f.x).join("\n");
    expect(log).toContain("a nombre de <b>Rosa Pardo</b>");
    const g = await globalSearch(db, seller, "Rosa Pardo");
    expect(g.find((x) => x.key === "ventas")?.hits.some((h) => h.id === s.id)).toBe(true);
    // editar la venta conserva el titular
    await editSale(db, owner, s.id, { lines: s.lines.map(() => ({ price: p.price, cost: s.lines[0].cost, warr: 12 })), payments: s.payments.map((x) => ({ ...x, amount: x.amount, holder: x.holder })) });
    expect((await db.select().from(sales).where(eq(sales.id, s.id)))[0].payments.find((x) => x.method === "Addi")?.holder?.name).toBe("Rosa Pardo");
  });
});

describe("pago de un saldo con método y fecha", () => {
  it("guarda el método, el banco, la referencia y el día en que entró el dinero", async () => {
    const p = await phone();
    const s = await createSale(db, seller, { lines: [{ item: p.id, qty: 1 }], client: clientId, payments: [{ method: "Efectivo", amount: p.price - 1_000_000 }] });
    expect(s.pending).toBe(1_000_000);
    expect((await receivables(db)).some((x) => x.id === s.id)).toBe(true);
    const ayer = bogotaToday(Date.now() - 86_400_000);
    const noon = dayRange(ayer).from + 7 * 3600_000; // mediodía de Bogotá
    await payPending(db, seller, s.id, { amount: 400_000, method: "Transferencia", date: noon, bank: "Bancolombia", ref: "Comp. 778" });
    const [row] = await db.select().from(sales).where(eq(sales.id, s.id));
    expect(row.pending).toBe(600_000);
    const pay = row.payments.at(-1)!;
    expect(pay).toMatchObject({ method: "Transferencia", amount: 400_000, bank: "Bancolombia", ref: "Comp. 778" });
    // cuenta en la caja de AYER y no en la de hoy
    expect((await cajaDay(db, ayer)).ins.some((x) => x.ref === s.no && x.amount === 400_000)).toBe(true);
    expect((await cajaDay(db, bogotaToday())).ins.some((x) => x.ref === s.no && x.what === "Pago de saldo")).toBe(false);
    // pago de hoy con Addi a nombre de un familiar
    await payPending(db, seller, s.id, { amount: 600_000, method: "Addi", holder: { name: "Rosa Pardo", doc: "", rel: "Familiar" } });
    const [done] = await db.select().from(sales).where(eq(sales.id, s.id));
    expect(done.pending).toBe(0);
    expect(done.payments.at(-1)?.holder?.name).toBe("Rosa Pardo");
    await expect(payPending(db, seller, s.id, { amount: 1, method: "Efectivo" })).rejects.toThrow(/supera el saldo/);
  });
  it("no acepta fechas futuras", async () => {
    const p = await phone();
    const s = await createSale(db, seller, { lines: [{ item: p.id, qty: 1 }], client: clientId, payments: [{ method: "Efectivo", amount: p.price - 100_000 }] });
    await expect(payPending(db, seller, s.id, { amount: 100_000, method: "Efectivo", date: Date.now() + 5 * 86_400_000 })).rejects.toThrow(/futura/);
  });
});

describe("editar la retoma de una factura", () => {
  it("cambia modelo, IMEI, condición, notas y valor; recalcula el saldo y deja historial", async () => {
    const p = await phone();
    const imei = withCheck("35822002100777");
    const s = await createSale(db, owner, { lines: [{ item: p.id, qty: 1 }], client: clientId, tradeins: [{ item: tradePhone(imei), official: OK }], payments: [{ method: "Efectivo", amount: p.price - 1_500_000 }] });
    expect(s.pending).toBe(0);
    const itemId = s.tradeins[0].item;
    // sube el valor reconocido: el cliente debe menos → el pago en efectivo ya quedó de más (no hay saldo negativo)
    const r = await editTradeIn(db, owner, s.id, itemId, { name: "iPhone 14", spec: "256 GB", color: "Negro", cond: "Reacondicionado", serial: "999 888 777 666 555", serial2: "", batt: "88", sim: "eSIM", amount: 1_400_000, notes: "Corregido" });
    expect(r.pending).toBe(100_000);
    const [row] = await db.select().from(sales).where(eq(sales.id, s.id));
    expect(row.tradeins[0]).toMatchObject({ name: "iPhone 14 · 256 GB", serial: "999888777666555", cond: "Reacondicionado", amount: 1_400_000 });
    expect(row.payments.find((x) => x.method === "Retoma")?.amount).toBe(1_400_000);
    expect(row.pending).toBe(100_000);
    const [it] = await db.select().from(items).where(eq(items.id, itemId));
    expect(it).toMatchObject({ name: "iPhone 14", spec: "256 GB", color: "Negro", cond: "Reacondicionado", serial: "999888777666555", batt: 88, sim: "eSIM", cost: 1_400_000, notes: "Corregido" });
    expect((await db.select().from(feed)).map((f) => f.x).join("\n")).toContain(`Retoma de <b>${s.no}</b> editada`);
    // el valor no puede pasar de lo que se debe
    await expect(editTradeIn(db, owner, s.id, itemId, { name: "iPhone 14", cond: "Usado", amount: p.price + 1 })).rejects.toThrow(/superan/);
    // sin permiso de retomas ni de configuración, no
    await expect(editTradeIn(db, seller, s.id, itemId, { name: "x1", cond: "Usado", amount: 1000 })).rejects.toThrow(/permiso/);
  });
});

describe("búsqueda global (Ctrl + K)", () => {
  it("encuentra por factura, cliente, IMEI y producto; cada rol ve solo lo suyo", async () => {
    const p = await phone();
    const s = await createSale(db, owner, { lines: [{ item: p.id, qty: 1 }], client: clientId, payments: [{ method: "Efectivo", amount: p.price }] });
    const byNo = await globalSearch(db, owner, s.no);
    expect(byNo.find((x) => x.key === "ventas")?.hits[0].href).toBe(`/ventas/${s.id}`);
    expect((await globalSearch(db, owner, "Marta Gómez")).find((x) => x.key === "clientes")?.hits[0].href).toBe(`/clientes/${clientId}`);
    const imei = (await db.select().from(items).where(eq(items.id, p.id)))[0].serial.slice(-6);
    expect((await globalSearch(db, owner, imei)).find((x) => x.key === "productos")).toBeTruthy();
    expect(await globalSearch(db, owner, "a")).toEqual([]);
    // un vendedor sin permiso de clientes ni de compras no ve esas secciones
    const g = await globalSearch(db, seller, "Marta");
    expect(g.some((x) => x.key === "clientes" || x.key === "aliadas")).toBe(false);
    // los comodines se buscan como texto, no como patrón
    expect((await globalSearch(db, owner, "%%")).filter((x) => x.key !== "actividad")).toEqual([]);
  });
});
