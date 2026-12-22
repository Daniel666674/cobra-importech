import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { items } from "@/db/schema";
import type { Actor } from "@/server/core";
import { createHold, createSale, releaseHold } from "@/server/sales";
import { freshDb } from "./helpers";

const owner: Actor = { id: "u2", name: "Angelica", perms: ["approve", "inv_view", "inv_edit", "sell", "discount", "refund", "tradein", "cost_view", "purchase", "settings", "clients", "reports", "workshop", "credit"], locked: false };

let db: Db;
beforeAll(async () => { db = await freshDb(); });
const phone = async () => (await db.select().from(items)).find((i) => i.status === "En vitrina" && i.track === "unit" && i.price > 1_000_000 && !i.ally)!;
const acc = async () => (await db.select().from(items)).find((i) => i.cat === "Accesorios" && i.track === "qty" && i.qty >= 3 && i.price > 0)!;

describe("apartado con obsequio", () => {
  it("entrega el obsequio al crear el apartado (descuenta inventario una sola vez)", async () => {
    const p = await phone(), a = await acc();
    const beforeQty = a.qty;
    const abono = Math.round(p.price * 0.3);
    const h = await createHold(db, owner, { items: [p.id], client: "c1", abono, method: "Efectivo", gifts: [{ item: a.id, qty: 1 }] });
    expect(h.hold.gifts).toMatchObject([{ item: a.id, qty: 1, value: a.price }]);
    const [accRow] = await db.select().from(items).where(eq(items.id, a.id));
    expect(accRow.qty).toBe(beforeQty - 1);

    // cerrando el apartado como venta: el obsequio aparece en la factura final sin volver a descontar inventario
    const [pRow] = await db.select().from(items).where(eq(items.id, p.id));
    const due = pRow.price - pRow.hold!.abono;
    const s = await createSale(db, owner, { lines: [{ item: p.id, qty: 1 }], holdItem: p.id, payments: [{ method: "Efectivo", amount: due }] });
    const giftLine = s.lines.find((l) => l.item === a.id)!;
    expect(giftLine).toMatchObject({ gift: true, price: 0, qty: 1, giftValue: a.price });
    const [accAfter] = await db.select().from(items).where(eq(items.id, a.id));
    expect(accAfter.qty).toBe(beforeQty - 1);
  });

  it("rechaza un obsequio que no es accesorio o sin stock suficiente", async () => {
    const p = await phone();
    await expect(createHold(db, owner, { items: [p.id], client: "c1", abono: Math.round(p.price * 0.3), method: "Efectivo", gifts: [{ item: p.id, qty: 1 }] })).rejects.toThrow(/Solo los accesorios/);
    const a = await acc();
    await expect(createHold(db, owner, { items: [p.id], client: "c1", abono: Math.round(p.price * 0.3), method: "Efectivo", gifts: [{ item: a.id, qty: a.qty + 100 }] })).rejects.toThrow(/Solo hay/);
  });

  it("al liberar un apartado con obsequio, el obsequio no se devuelve al inventario", async () => {
    const p = await phone(), a = await acc();
    const accBefore = a.qty;
    const h = await createHold(db, owner, { items: [p.id], client: "c1", abono: Math.round(p.price * 0.3), method: "Efectivo", gifts: [{ item: a.id, qty: 1 }] });
    expect(h.hold.gifts?.length).toBe(1);
    const r = await releaseHold(db, owner, p.id, true);
    void r;
    const [accAfter] = await db.select().from(items).where(eq(items.id, a.id));
    expect(accAfter.qty).toBe(accBefore - 1);
    const [pRow] = await db.select().from(items).where(eq(items.id, p.id));
    expect(pRow.status).toBe("En vitrina");
  });
});
