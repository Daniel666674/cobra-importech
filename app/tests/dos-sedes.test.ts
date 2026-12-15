import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { cashCloses, items, itemEvents, sales, settings, users } from "@/db/schema";
import { withCheck } from "@/lib/imei-test";
import { isAvail } from "@/lib/items";
import { cfgForBranch } from "@/lib/sedes";
import { addCashMove, bogotaToday, cajaDay, closeDay } from "@/server/caja";
import type { Actor } from "@/server/core";
import { createUser, saveBranches, updateUser } from "@/server/admin";
import { moveItemsBranch } from "@/server/inventory";
import { importInventory } from "@/server/import-inventory";
import { createSale } from "@/server/sales";
import { systemHealth } from "@/server/health";
import { freshDb } from "./helpers";

const PERMS = ["approve", "inv_view", "inv_edit", "sell", "discount", "refund", "tradein", "cost_view", "purchase", "settings", "users", "reports"];
const owner: Actor = { id: "u2", name: "Angelica", perms: PERMS, locked: false };
const OK = { crc: "clean", apple: "clean" };
let db: Db, main: string;
const A = "Chapinero";
let norte: Actor, centro: Actor;

beforeAll(async () => {
  db = await freshDb();
  const [cfg] = await db.select().from(settings).limit(1);
  main = cfg.branch;
  await saveBranches(db, owner, { main, list: [{ name: main, from: main, address: "Calle 1 # 2-3", city: "Bogotá", phone: "6011111" }, { name: A, address: "Av. Caracas 50", city: "Bogotá", phone: "6012222", whatsapp: "3001234567" }] });
  norte = { id: "u5", name: "Sofía", perms: ["inv_view", "sell", "inv_edit", "tradein"], locked: false, branch: A };
  centro = { id: "u6", name: "Anderson", perms: ["inv_view", "sell"], locked: false, branch: main };
});
const stock = async (branch: string) => (await db.select().from(items)).filter((i) => i.branch === branch && i.status === "En vitrina" && i.track === "unit" && i.price > 0 && !i.ally && isAvail(i));

describe("dos sedes, un negocio", () => {
  it("guarda los datos de cada sede y el comprobante usa los de su sede", async () => {
    const [cfg] = await db.select().from(settings).limit(1);
    expect(cfg.branches).toContain(A);
    const c = cfgForBranch(cfg, A);
    expect(c).toMatchObject({ address: "Av. Caracas 50", phone: "6012222", whatsapp: "3001234567" });
    expect(cfgForBranch(cfg, main).address).toBe("Calle 1 # 2-3");
    // sin datos propios → los del negocio
    expect(cfgForBranch({ ...cfg, branchInfo: {} }, A).address).toBe(cfg.address);
  });

  it("el traslado masivo mueve por código o IMEI, salta lo ya movido y lo inexistente", async () => {
    const list = (await stock(main)).slice(0, 10);
    const r = await moveItemsBranch(db, owner, { branch: A, refs: [list[0].id, list[1].serial || list[1].id, "NO-EXISTE-1"] });
    expect(r.moved).toBe(2);
    expect(r.skipped.map((s) => s.ref)).toContain("NO-EXISTE-1");
    const again = await moveItemsBranch(db, owner, { branch: A, refs: [list[0].id] });
    expect(again.moved).toBe(0);
    expect(again.skipped[0].why).toMatch(/ya está en/);
    const ev = (await db.select().from(itemEvents).where(eq(itemEvents.itemId, list[0].id))).map((e) => e.title);
    expect(ev).toContain("Traslado de sede");
    await moveItemsBranch(db, owner, { branch: A, refs: list.slice(3, 10).map((i) => i.id) }); // surtir la sede nueva
    await expect(moveItemsBranch(db, norte, { branch: "Marte", refs: [list[2].id] })).rejects.toThrow(/no existe/);
    await expect(moveItemsBranch(db, { ...norte, perms: ["sell"] }, { branch: A, refs: [list[2].id] })).rejects.toThrow(/permiso/);
  });

  it("cada sede tiene su caja y su cierre; el total junta las dos", async () => {
    const a = (await stock(A))[0], m = (await stock(main))[0];
    const sa = await createSale(db, norte, { lines: [{ item: a.id, qty: 1 }], payments: [{ method: "Efectivo", amount: a.price }] });
    const sm = await createSale(db, centro, { lines: [{ item: m.id, qty: 1 }], payments: [{ method: "Efectivo", amount: m.price }] });
    expect(sa.branch).toBe(A);
    expect(sm.branch).toBe(main);
    const day = bogotaToday();
    const cA = await cajaDay(db, day, A), cM = await cajaDay(db, day, main), all = await cajaDay(db, day);
    expect(cA.ins.some((x) => x.ref === sa.no)).toBe(true);
    expect(cA.ins.some((x) => x.ref === sm.no)).toBe(false);
    expect(cM.ins.some((x) => x.ref === sm.no)).toBe(true);
    expect(cM.ins.some((x) => x.ref === sa.no)).toBe(false);
    expect(all.expected).toBe(cA.expected + cM.expected);
    // un gasto de una sede no toca la otra
    const before = cM.expected;
    await addCashMove(db, norte, { kind: "gasto", amount: 20_000, concept: "Domicilio" });
    expect((await cajaDay(db, day, A)).expected).toBe(cA.expected - 20_000);
    expect((await cajaDay(db, day, main)).expected).toBe(before);
    // cierres independientes
    await closeDay(db, norte, { day, counted: cA.expected - 20_000 });
    expect((await cajaDay(db, day, A)).closes).toHaveLength(1);
    expect((await cajaDay(db, day, main)).closes).toHaveLength(0);
    const [cl] = await db.select().from(cashCloses);
    expect(cl.branch).toBe(A);
    // la salud no marca cierres de otra sede como desordenados
    const h = await systemHealth(db);
    expect(h.checks.find((c) => c.key === "cash-moved")!.items).toHaveLength(0);
  });

  it("vender en una sede un equipo que está en la otra lo traslada solo y deja historial", async () => {
    const m = (await stock(main))[0];
    const s = await createSale(db, norte, { lines: [{ item: m.id, qty: 1 }], payments: [{ method: "Efectivo", amount: m.price }] });
    expect(s.branch).toBe(A);
    const [after] = await db.select().from(items).where(eq(items.id, m.id));
    expect(after).toMatchObject({ status: "Vendido", branch: A });
    const ev = (await db.select().from(itemEvents).where(eq(itemEvents.itemId, m.id))).map((e) => e.title);
    expect(ev).toContain("Traslado de sede");
  });

  it("la retoma queda en la sede donde se recibió", async () => {
    const a = (await stock(A))[0];
    const imei = withCheck("35123456789012");
    const s = await createSale(db, norte, {
      lines: [{ item: a.id, qty: 1 }],
      tradeins: [{ item: { cat: "iPhone", batt: 90, name: "iPhone 12", spec: "64 GB", color: "Negro", cond: "Usado", serial: imei, cost: 500_000, price: 800_000, warr: 1, seller: { declared: true, docType: "CC", doc: "123", name: "X", phone: "3", address: "d", idCopy: true } }, official: OK }],
      payments: [{ method: "Efectivo", amount: Math.max(0, a.price - 500_000) }],
    });
    expect(s.branch).toBe(A);
    const [t] = await db.select().from(items).where(eq(items.serial, imei));
    expect(t.branch).toBe(A);
  });

  it("un empleado ingresa productos en su sede y no puede vender en una sede que no existe", async () => {
    const a = (await stock(A))[0];
    await expect(createSale(db, norte, { branch: "Marte", lines: [{ item: a.id, qty: 1 }], payments: [{ method: "Efectivo", amount: a.price }] })).rejects.toThrow(/no existe/);
    await expect(addCashMove(db, norte, { kind: "gasto", amount: 1000, concept: "Gasto xx", branch: "Marte" })).rejects.toThrow(/no existe/);
  });

  it("los usuarios tienen sede y solo existen sedes reales", async () => {
    const { id } = await createUser(db, owner, { name: "Carolina Ruiz", username: "carolina", role: "employee", branch: A });
    expect((await db.select().from(users).where(eq(users.id, id)))[0].branch).toBe(A);
    await updateUser(db, owner, id, { branch: main });
    expect((await db.select().from(users).where(eq(users.id, id)))[0].branch).toBe(main);
    await expect(updateUser(db, owner, id, { branch: "Marte" })).rejects.toThrow(/no existe/);
    await expect(createUser(db, owner, { name: "Pedro Gil", username: "pedrog", role: "employee", branch: "Marte" })).rejects.toThrow(/no existe/);
  });

  it("al renombrar una sede se actualizan usuarios, ventas y cajas", async () => {
    await saveBranches(db, owner, { main, list: [{ name: main, from: main }, { name: "Chapinero Centro", from: A, address: "Av. Caracas 50" }] });
    const [cfg] = await db.select().from(settings).limit(1);
    expect(cfg.branches).toEqual(["Chapinero Centro"]);
    expect(cfg.branchInfo["Chapinero Centro"]?.address).toBe("Av. Caracas 50");
    expect((await db.select().from(users)).some((u) => u.branch === A)).toBe(false);
    expect((await db.select().from(sales)).some((s) => s.branch === "Chapinero Centro")).toBe(true);
    expect((await db.select().from(cashCloses))[0].branch).toBe("Chapinero Centro");
  });

  it("importar inventario entra a la sede elegida", async () => {
    const r = await importInventory(db, owner, { source: "nueva.csv", branch: "Chapinero Centro", items: [{ key: "r:1", cat: "Accesorios", name: "Cable prueba sede", spec: "", color: "", cond: "Nuevo", serial: "", serial2: "", qty: 3, cost: 10_000, price: 20_000, warr: 3, batt: null, min: 0, notes: "" }] });
    expect(r.created).toBe(1);
    const [it] = await db.select().from(items).where(eq(items.name, "Cable prueba sede"));
    expect(it.branch).toBe("Chapinero Centro");
    await expect(importInventory(db, owner, { source: "x.csv", branch: "Marte", items: [{ key: "r:2", cat: "Accesorios", name: "Z", spec: "", color: "", cond: "Nuevo", serial: "", serial2: "", qty: 1, cost: 0, price: 0, warr: 3, batt: null, min: 0, notes: "" }] })).rejects.toThrow(/no existe/);
  });

  it("el mismo equipo vendido a la vez desde las dos sedes solo se vende una vez y los consecutivos no se repiten", async () => {
    const [x, y] = [(await stock("Chapinero Centro"))[0], (await stock(main))[0]];
    const norte2 = { ...norte, branch: "Chapinero Centro" };
    const r = await Promise.allSettled([
      createSale(db, norte2, { lines: [{ item: x.id, qty: 1 }], payments: [{ method: "Efectivo", amount: x.price }] }),
      createSale(db, centro, { lines: [{ item: x.id, qty: 1 }], payments: [{ method: "Efectivo", amount: x.price }] }),
      createSale(db, centro, { lines: [{ item: y.id, qty: 1 }], payments: [{ method: "Efectivo", amount: y.price }] }),
    ]);
    expect(r.filter((q) => q.status === "fulfilled" && q.value.lines[0]?.item === x.id)).toHaveLength(1);
    const nos = (await db.select({ no: sales.no }).from(sales)).map((q) => q.no);
    expect(new Set(nos).size).toBe(nos.length);
  });
});
