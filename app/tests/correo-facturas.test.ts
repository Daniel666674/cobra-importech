import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { Db } from "@/db";
import { clients, items, sales, settings } from "@/db/schema";
import type { Actor } from "@/server/core";
import { createSale } from "@/server/sales";
import { __setMailTransport, retryFailedMail, sendReceiptAuto, sendReceiptEmail } from "@/server/mail";
import { freshDb } from "./helpers";

const owner: Actor = { id: "u2", name: "Angelica", perms: ["sell", "discount", "inv_view", "clients"], locked: false };
let db: Db;
const sent: { to: string; subject: string; html: string; file: string; size: number }[] = [];
const ok = async (m: { to: string; subject: string; html: string; file: { name: string; data: Uint8Array } }) => { sent.push({ to: m.to, subject: m.subject, html: m.html, file: m.file.name, size: m.file.data.length }); };
beforeAll(async () => { db = await freshDb(); });
afterEach(() => { __setMailTransport(null); sent.length = 0; });

let n = 0;
async function venta(client: { email: string; noMail?: boolean } | null) {
  const it = (await db.select().from(items)).filter((i) => i.status === "En vitrina" && i.track === "unit" && i.price > 0)[n++];
  let cid: string | null = null;
  if (client) { cid = `cm${n}`; await db.insert(clients).values({ id: cid, name: "Marta Gómez", doc: "5" + n, phone: "300", email: client.email, notes: "", noMail: client.noMail ?? false }); }
  const s = await createSale(db, owner, { lines: [{ item: it.id, qty: 1 }], payments: [{ method: "Efectivo", amount: it.price }], client: cid });
  return s.id;
}
const row = async (id: string) => (await db.select().from(sales).where(eq(sales.id, id)))[0];

describe("envío automático de la factura por correo", () => {
  it("envía el PDF al cliente y deja el estado en la venta", async () => {
    __setMailTransport(ok);
    const id = await venta({ email: "marta@correo.com" });
    const r = await sendReceiptAuto(db, id, owner, []);
    expect(r.ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe("marta@correo.com");
    expect(sent[0].file).toMatch(/^Comprobante .+\.pdf$/);
    expect(sent[0].size).toBeGreaterThan(2000);
    const s = await row(id);
    expect(s.mailStatus).toBe("sent");
    expect(s.mailTo).toBe("marta@correo.com");
    expect(s.mailAt).toBeGreaterThan(0);
  });

  it("no lo manda dos veces", async () => {
    __setMailTransport(ok);
    const id = await venta({ email: "dos@correo.com" });
    await sendReceiptAuto(db, id, owner, []);
    const r2 = await sendReceiptAuto(db, id, owner, []);
    expect(r2.ok).toBe(false);
    expect(sent).toHaveLength(1);
  });

  it("sin correo, sin cliente o con «no quiere correos» queda anotado como sin enviar", async () => {
    __setMailTransport(ok);
    for (const [c, why] of [[{ email: "" }, /no tiene correo/], [null, /mostrador/], [{ email: "a@b.co", noMail: true }, /no recibir/]] as const) {
      const id = await venta(c);
      await sendReceiptAuto(db, id, owner, []);
      const s = await row(id);
      expect(s.mailStatus).toBe("skipped");
      expect(s.mailError).toMatch(why);
    }
    expect(sent).toHaveLength(0);
  });

  it("si falla reintenta y se recupera; si sigue fallando queda como fallido", async () => {
    let calls = 0;
    __setMailTransport(async (m) => { if (++calls < 3) throw new Error("535 login"); await ok(m); });
    const id = await venta({ email: "retry@correo.com" });
    const r = await sendReceiptAuto(db, id, owner, [1, 1]);
    expect(r.ok).toBe(true);
    expect(calls).toBe(3);
    expect((await row(id)).mailStatus).toBe("sent");

    __setMailTransport(async () => { throw new Error("535 login"); });
    const id2 = await venta({ email: "malo@correo.com" });
    const r2 = await sendReceiptAuto(db, id2, owner, [1, 1]);
    expect(r2.ok).toBe(false);
    const s2 = await row(id2);
    expect(s2.mailStatus).toBe("failed");
    expect(s2.mailTries).toBe(3);
    expect(s2.mailError).toMatch(/535/);

    __setMailTransport(ok);
    const re = await retryFailedMail(db, owner);
    expect(re.ok).toBeGreaterThanOrEqual(1);
    expect((await row(id2)).mailStatus).toBe("sent");
  });

  it("el correo lleva la sede que vendió y su teléfono", async () => {
    __setMailTransport(ok);
    const [cfg] = await db.select().from(settings).limit(1);
    await db.update(settings).set({ branches: ["Nova Mall"], branchInfo: { "Nova Mall": { phone: "3023232833", address: "Cra 37A #9-71", city: "Cali" } } });
    const id = await venta({ email: "sede@correo.com" });
    await db.update(sales).set({ branch: "Nova Mall" }).where(eq(sales.id, id));
    await sendReceiptEmail(db, id, { by: owner });
    expect(sent[0].subject).toContain("Nova Mall");
    expect(sent[0].html).toContain("3023232833");
    await db.update(settings).set({ branches: cfg.branches, branchInfo: cfg.branchInfo });
  });

  it("sin servicio de correo no intenta nada", async () => {
    const id = await venta({ email: "x@correo.com" });
    const r = await sendReceiptAuto(db, id, owner, []);
    expect(r.ok).toBe(false);
    expect((await row(id)).mailStatus).toBe("");
  });
});
