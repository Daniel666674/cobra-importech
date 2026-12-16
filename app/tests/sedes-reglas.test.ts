import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { counters, feed, items, sales, settings } from "@/db/schema";
import { isAvail } from "@/lib/items";
import type { Actor } from "@/server/core";
import { saveBranches } from "@/server/admin";
import { moveItemBranch, moveItemsBranch } from "@/server/inventory";
import { createSale, refundSale } from "@/server/sales";
import { freshDb } from "./helpers";

const PERMS = ["approve", "inv_view", "inv_edit", "sell", "discount", "refund", "tradein", "cost_view", "settings", "users"];
const owner: Actor = { id: "u2", name: "Angelica", perms: PERMS, locked: false };
const S2 = "Nova Mall";
let db: Db, main: string, seller2: Actor, seller1: Actor;

beforeAll(async () => {
  db = await freshDb();
  const [cfg] = await db.select().from(settings).limit(1);
  main = cfg.branch;
  await saveBranches(db, owner, { main, list: [{ name: main, from: main }, { name: S2, prefix: "NM-", next: 1 }] });
  seller1 = { id: "u3", name: "Anderson", perms: ["inv_view", "sell"], locked: false, branch: main };
  seller2 = { id: "u5", name: "Sofía", perms: ["inv_view", "sell", "inv_edit"], locked: false, branch: S2 };
});
const all = async () => db.select().from(items);
const accessory = async (min = 6) => (await all()).find((i) => i.cat === "Accesorios" && i.track === "qty" && i.qty >= min && i.price > 0 && i.branch === main && isAvail(i))!;
const phone = async (branch: string) => (await all()).find((i) => i.cat === "iPhone" && i.branch === branch && i.price > 0 && !i.ally && isAvail(i))!;
const feedText = async () => (await db.select().from(feed)).map((f) => f.x).join("\n");

describe("obsequio solo de accesorios", () => {
  it("regalar un teléfono se rechaza", async () => {
    const p = await phone(main), a = await accessory();
    await expect(createSale(db, seller1, { lines: [{ item: p.id, qty: 1, gift: true }, { item: a.id, qty: 1 }], payments: [{ method: "Efectivo", amount: a.price }] })).rejects.toThrow(/Solo los accesorios/);
  });
  it("un accesorio regalado baja el inventario, sale en $0 y la devolución lo repone", async () => {
    const p = await phone(main), g = await accessory();
    const before = g.qty;
    const s = await createSale(db, seller1, { lines: [{ item: p.id, qty: 1 }, { item: g.id, qty: 2, gift: true }], payments: [{ method: "Efectivo", amount: p.price }] });
    expect(s.lines[1]).toMatchObject({ gift: true, price: 0, qty: 2 });
    expect(s.total).toBe(p.price);
    expect((await db.select().from(items).where(eq(items.id, g.id)))[0].qty).toBe(before - 2);
    await refundSale(db, owner, s.id, [0, 2], "Se devuelve el obsequio");
    expect((await db.select().from(items).where(eq(items.id, g.id)))[0].qty).toBe(before);
  });
});

describe("precio por debajo de lista", () => {
  it("avisa a la dueña y deja el precio de lista en la línea", async () => {
    const p = await phone(main);
    const s = await createSale(db, seller1, { lines: [{ item: p.id, qty: 1, price: p.price - 150_000 }], payments: [{ method: "Efectivo", amount: p.price - 150_000 }] });
    expect(s.lines[0].listPrice).toBe(p.price);
    expect(await feedText()).toContain(`Precio bajo</b> en ${s.no}`);
  });
  it("un precio igual o mayor al de lista no genera aviso", async () => {
    const p = await phone(main);
    const s = await createSale(db, seller1, { lines: [{ item: p.id, qty: 1, price: p.price + 10_000 }], payments: [{ method: "Efectivo", amount: p.price + 10_000 }] });
    expect(s.lines[0].listPrice).toBeUndefined();
    expect(await feedText()).not.toContain(`Precio bajo</b> en ${s.no}`);
  });
});

describe("accesorios: cada sede tiene su stock", () => {
  it("no se vende en una sede el accesorio de la otra", async () => {
    const a = await accessory();
    await expect(createSale(db, seller2, { lines: [{ item: a.id, qty: 1 }], payments: [{ method: "Efectivo", amount: a.price }] })).rejects.toThrow(/está en/);
  });
  it("se trasladan solo algunas unidades y se suman si ya hay de ese accesorio allá", async () => {
    const a = await accessory(), before = a.qty;
    await moveItemBranch(db, owner, a.id, S2, 2);
    expect((await db.select().from(items).where(eq(items.id, a.id)))[0].qty).toBe(before - 2);
    const dest = (await all()).filter((i) => i.branch === S2 && i.name === a.name && i.spec === a.spec && i.color === a.color);
    expect(dest).toHaveLength(1);
    expect(dest[0].qty).toBe(2);
    await moveItemBranch(db, owner, a.id, S2, 1);
    const dest2 = (await all()).filter((i) => i.branch === S2 && i.name === a.name && i.spec === a.spec && i.color === a.color);
    expect(dest2).toHaveLength(1);
    expect(dest2[0].qty).toBe(3);
    // por código con «*N»
    const r = await moveItemsBranch(db, owner, { branch: S2, refs: [`${a.id}*1`] });
    expect(r.moved).toBe(1);
    expect((await all()).find((i) => i.id === dest2[0].id)!.qty).toBe(4);
    await expect(moveItemBranch(db, owner, a.id, S2, 999)).rejects.toThrow(/Solo hay/);
    // ya en la sede nueva se puede vender allá
    const s = await createSale(db, seller2, { lines: [{ item: dest2[0].id, qty: 1 }], payments: [{ method: "Efectivo", amount: a.price }] });
    expect(s.branch).toBe(S2);
    expect((await all()).find((i) => i.id === dest2[0].id)!.qty).toBe(3);
  });
});

describe("consecutivo de facturas por sede", () => {
  it("la sede con prefijo propio lleva su propio consecutivo y la otra sigue el general", async () => {
    const [cfg] = await db.select().from(settings).limit(1);
    const stockNM = async () => (await all()).find((i) => i.cat === "iPhone" && i.branch === S2 && i.price > 0 && !i.ally && isAvail(i));
    // surtir la sede nueva con equipos
    const lot = (await all()).filter((i) => i.cat === "iPhone" && i.branch === main && i.price > 0 && !i.ally && isAvail(i)).slice(0, 3);
    await moveItemsBranch(db, owner, { branch: S2, refs: lot.map((i) => i.id) });
    const e1 = (await stockNM())!;
    const s1 = await createSale(db, seller2, { lines: [{ item: e1.id, qty: 1 }], payments: [{ method: "Efectivo", amount: e1.price }] });
    const e2 = (await stockNM())!;
    const s2 = await createSale(db, seller2, { lines: [{ item: e2.id, qty: 1 }], payments: [{ method: "Efectivo", amount: e2.price }] });
    expect(s1.no).toMatch(/^NM-\d+$/);
    expect(+s2.no.slice(3)).toBe(+s1.no.slice(3) + 1);
    const m = await phone(main);
    const sm = await createSale(db, seller1, { lines: [{ item: m.id, qty: 1 }], payments: [{ method: "Efectivo", amount: m.price }] });
    expect(sm.no.startsWith(cfg.invPrefix)).toBe(true);
    // renombrar la sede conserva su consecutivo
    await saveBranches(db, owner, { main, list: [{ name: main, from: main }, { name: "Nova Mall 2", from: S2, prefix: "NM-" }] });
    const keys = (await db.select().from(counters)).map((c) => c.key);
    expect(keys).toContain("invoice:Nova Mall 2");
    expect(keys).not.toContain("invoice:Nova Mall");
    const e3 = (await all()).find((i) => i.cat === "iPhone" && i.branch === "Nova Mall 2" && i.price > 0 && !i.ally && isAvail(i))!;
    const s3 = await createSale(db, { ...seller2, branch: "Nova Mall 2" }, { lines: [{ item: e3.id, qty: 1 }], payments: [{ method: "Efectivo", amount: e3.price }] });
    expect(+s3.no.slice(3)).toBe(+s2.no.slice(3) + 1);
    const nos = (await db.select({ no: sales.no }).from(sales)).map((x) => x.no);
    expect(new Set(nos).size).toBe(nos.length);
  });
  it("el prefijo no puede repetirse ni ser el de la numeración general", async () => {
    const [cfg] = await db.select().from(settings).limit(1);
    await expect(saveBranches(db, owner, { main, list: [{ name: main, from: main, prefix: cfg.invPrefix }, { name: "Nova Mall 2", from: S2 }] })).rejects.toThrow(/numeración general/);
    await expect(saveBranches(db, owner, { main, list: [{ name: main, from: main, prefix: "AA-" }, { name: "Nova Mall 2", from: S2, prefix: "aa-" }] })).rejects.toThrow(/mismo prefijo/);
  });
});
