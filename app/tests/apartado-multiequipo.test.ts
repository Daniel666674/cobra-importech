import { beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { items } from "@/db/schema";
import type { Actor } from "@/server/core";
import { createHold, createSale, releaseHold, addAbono } from "@/server/sales";
import { holdBal } from "@/lib/hold";
import { freshDb } from "./helpers";

const owner: Actor = { id: "u2", name: "Angelica", perms: ["approve", "inv_view", "inv_edit", "sell", "discount", "refund", "tradein", "cost_view", "purchase", "settings", "clients", "reports", "workshop", "credit"], locked: false };

let db: Db;
beforeAll(async () => { db = await freshDb(); });
/** Dos equipos distintos, únicos (no por cantidad), en la misma sede, listos para apartar juntos. */
const twoPhones = async () => {
  const all = (await db.select().from(items)).filter((i) => i.status === "En vitrina" && i.track === "unit" && i.price > 1_000_000 && !i.ally);
  const [a] = all, b = all.find((i) => i.id !== a.id && (i.branch || "") === (a.branch || ""))!;
  return [a, b] as const;
};

describe("apartado de varios equipos", () => {
  it("crea un apartado de 2 equipos con un abono y saldo combinados", async () => {
    const [a, b] = await twoPhones();
    const total = a.price + b.price;
    const abono = Math.round(total * 0.3);
    const h = await createHold(db, owner, { items: [a.id, b.id], client: "c1", abono, method: "Efectivo" });
    expect(h.hold.total).toBe(total);
    expect(h.hold.items).toEqual([a.id, b.id]);

    const [aRow] = await db.select().from(items).where(eq(items.id, a.id));
    const [bRow] = await db.select().from(items).where(eq(items.id, b.id));
    expect(aRow.status).toBe("Apartado");
    expect(bRow.status).toBe("Apartado");
    expect(aRow.hold!.no).toBe(bRow.hold!.no);
    expect(holdBal(aRow.price, aRow.hold)).toBe(total - abono);
    expect(holdBal(bRow.price, bRow.hold)).toBe(total - abono);
  });

  it("un abono sobre cualquiera de los equipos actualiza el saldo de todo el grupo", async () => {
    const [a, b] = await twoPhones();
    const total = a.price + b.price;
    await createHold(db, owner, { items: [a.id, b.id], client: "c1", abono: Math.round(total * 0.3), method: "Efectivo" });
    const extra = 50_000;
    await addAbono(db, owner, b.id, extra, "Efectivo");
    const [aRow] = await db.select().from(items).where(eq(items.id, a.id));
    const [bRow] = await db.select().from(items).where(eq(items.id, b.id));
    expect(aRow.hold!.abono).toBe(bRow.hold!.abono);
    expect(holdBal(aRow.price, aRow.hold)).toBe(holdBal(bRow.price, bRow.hold));
  });

  it("no deja cerrar la venta si falta alguno de los equipos del apartado", async () => {
    const [a, b] = await twoPhones();
    const total = a.price + b.price;
    await createHold(db, owner, { items: [a.id, b.id], client: "c1", abono: Math.round(total * 0.3), method: "Efectivo" });
    await expect(createSale(db, owner, { lines: [{ item: a.id, qty: 1 }], holdItem: a.id, payments: [{ method: "Efectivo", amount: 1 }] })).rejects.toThrow(/Faltan equipos/);
  });

  it("cierra el apartado de 2 equipos en una sola venta descontando el abono combinado", async () => {
    const [a, b] = await twoPhones();
    const total = a.price + b.price;
    const abono = Math.round(total * 0.3);
    await createHold(db, owner, { items: [a.id, b.id], client: "c1", abono, method: "Efectivo" });
    const due = total - abono;
    const s = await createSale(db, owner, { lines: [{ item: a.id, qty: 1 }, { item: b.id, qty: 1 }], holdItem: a.id, payments: [{ method: "Efectivo", amount: due }] });
    expect(s.prepaid).toBe(abono);
    const [aRow] = await db.select().from(items).where(eq(items.id, a.id));
    const [bRow] = await db.select().from(items).where(eq(items.id, b.id));
    expect(aRow.status).toBe("Vendido");
    expect(bRow.status).toBe("Vendido");
  });

  it("al liberar un apartado de varios equipos, los dos vuelven a vitrina", async () => {
    const [a, b] = await twoPhones();
    const total = a.price + b.price;
    await createHold(db, owner, { items: [a.id, b.id], client: "c1", abono: Math.round(total * 0.3), method: "Efectivo" });
    await releaseHold(db, owner, a.id, true);
    const [aRow] = await db.select().from(items).where(eq(items.id, a.id));
    const [bRow] = await db.select().from(items).where(eq(items.id, b.id));
    expect(aRow.status).toBe("En vitrina");
    expect(bRow.status).toBe("En vitrina");
  });
});
