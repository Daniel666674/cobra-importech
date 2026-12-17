import { waLink } from "@/lib/whatsapp";
import Link from "next/link";
import { asc, desc, eq, ilike, inArray } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { allies, clients, feed, itemEvents, items, settings, sales, users } from "@/db/schema";
import { fdatey, fdt, fmt } from "@/lib/format";
import { PrintButton } from "@/components/print-button";
import { FeedText } from "@/components/ui";
import { SaleReceipt } from "@/components/receipt";
import { hasPerm } from "@/server/auth";
import { requireMe } from "@/server/session";
import { mailConfigured } from "@/server/mail";
import { ReceiptPdf } from "./receipt-pdf";
import { enabledMethods } from "@/lib/catalog";
import { EditSale } from "./edit-sale";
import { EditTradeIns } from "./edit-tradeins";
import { SaleActions } from "./sale-actions";

export default async function SalePage({ params, searchParams }: PageProps<"/ventas/[id]">) {
  const me = await requireMe("sell");
  const { id } = await params;
  const sp = await searchParams;
  const db = await getDb();
  const [s] = await db.select().from(sales).where(eq(sales.id, id));
  if (!s) notFound();
  const [cfg] = await db.select().from(settings).limit(1);
  const [client] = s.client ? await db.select().from(clients).where(eq(clients.id, s.client)) : [];
  const [u] = await db.select().from(users).where(eq(users.id, s.by));
  // Trazabilidad: de dónde salió cada equipo vendido y qué le pasó desde que entró al inventario.
  const ids = [...new Set(s.lines.map((l) => l.item).filter(Boolean))];
  const canTrace = hasPerm(me, "inv_view") && ids.length > 0;
  const traced = canTrace ? await db.select().from(items).where(inArray(items.id, ids)) : [];
  const evs = canTrace ? await db.select().from(itemEvents).where(inArray(itemEvents.itemId, ids)).orderBy(asc(itemEvents.t), asc(itemEvents.id)) : [];
  const allyName = new Map((await db.select({ id: allies.id, name: allies.name }).from(allies)).map((x) => [x.id, x.name]));
  const canCost = hasPerm(me, "cost_view");
  // Retomas de la factura: datos actuales del equipo para poder corregirlos.
  const tIds = (s.tradeins ?? []).map((t) => t.item);
  const tItems = tIds.length && (hasPerm(me, "tradein") || hasPerm(me, "settings")) ? await db.select().from(items).where(inArray(items.id, tIds)) : [];
  const holders = s.payments.filter((p) => p.holder);
  const gifts = s.lines.filter((l) => l.gift);
  // Todo lo que se hizo con esta venta (creación, ediciones, pagos, devoluciones, envío por correo…).
  const trail = hasPerm(me, "reports") ? await db.select().from(feed).where(ilike(feed.x, `%${s.no.replace(/[%_]/g, "")}%`)).orderBy(desc(feed.t)).limit(40) : [];
  return (
    <>
      <div className="no-print mb-4 flex flex-wrap items-center justify-between gap-2">
        <Link href="/ventas" className="note hover:underline">← Ventas</Link>
        <div className="flex gap-2">
          {client?.phone && <a className="btn" target="_blank" rel="noopener" href={waLink(client.phone, (cfg.waReceipt || "Hola {nombre}, gracias por tu compra en {negocio}. Te envío tu comprobante {comprobante} en PDF.").replace(/\{nombre\}/g, client.name.split(" ")[0]).replace(/\{negocio\}/g, cfg.name).replace(/\{comprobante\}/g, s.no).replace(/\{total\}/g, fmt(s.total)))}>💬 WhatsApp</a>}
          <PrintButton />
        </div>
      </div>
      {s.mailStatus && (
        <p className={`chip ${s.mailStatus === "sent" ? "ok" : s.mailStatus === "failed" ? "bad" : "warn"} no-print mb-2 !rounded-md !whitespace-normal`}>
          {s.mailStatus === "sent" ? `📧 Enviado a ${s.mailTo}${s.mailAt ? " · " + fdt(s.mailAt) : ""}` : s.mailStatus === "failed" ? `⚠️ No se pudo enviar por correo${s.mailTo ? " a " + s.mailTo : ""} (${s.mailTries} intento(s)): ${s.mailError}. Usa «Enviar por correo» para reintentar.` : `📧 No se envió por correo: ${s.mailError}`}
        </p>
      )}
      <ReceiptPdf id={s.id} no={s.no} auto={sp.nueva === "1"} whatsapp={!!client?.phone} email={client?.email ?? ""} mailReady={mailConfigured()} autoMail={mailConfigured() && cfg.autoSend} />
      <div id="receipt-print"><SaleReceipt s={s} cfg={cfg} client={client ?? null} seller={u?.name ?? "—"} /></div>
      {s.tradeins?.length > 0 && (
        <div className="no-print mx-auto mt-4 max-w-[820px] rounded-lg border border-line p-3 text-[13px]">
          <b>Retomas recibidas:</b> {s.tradeins.map((t) => <Link key={t.item} className="ml-2 underline" target="_blank" href={`/retomas/acta/${t.item}`}>📄 Acta de {t.name}</Link>)}
        </div>
      )}
      {tItems.length > 0 && (
        <div className="no-print mx-auto mt-4 max-w-[820px]">
          <EditTradeIns saleId={s.id} no={s.no} trades={s.tradeins.flatMap((t) => { const it = tItems.find((x) => x.id === t.item); return it ? [{ item: it.id, cat: it.cat, name: it.name, spec: it.spec, color: it.color, cond: it.cond, serial: it.serial, serial2: it.serial2, batt: it.batt, sim: it.sim, amount: t.amount, notes: it.notes }] : []; })} />
        </div>
      )}
      {holders.length > 0 && (
        <div className="no-print mx-auto mt-4 max-w-[820px] rounded-lg border border-blue-300 bg-blue-50 p-3 text-[13px] text-blue-900">
          <b>💳 Pago a nombre de otra persona:</b>
          <ul className="mt-1 space-y-0.5">{holders.map((p, i) => <li key={i}>{p.method} · {fmt(p.amount)} — titular <b>{p.holder!.name}</b>{p.holder!.rel ? ` (${p.holder!.rel})` : ""}{p.holder!.doc ? ` · doc. ${p.holder!.doc}` : ""}{p.holder!.phone ? ` · ${p.holder!.phone}` : ""} · la factura es de <b>{client?.name ?? "mostrador"}</b></li>)}</ul>
        </div>
      )}
      {gifts.length > 0 && (
        <div className="no-print mx-auto mt-4 max-w-[820px] rounded-lg border border-green-300 bg-green-50 p-3 text-[13px] text-green-900">
          <b>🎁 Obsequios en esta venta:</b> {gifts.map((l) => `${l.name}${l.qty > 1 ? ` ×${l.qty}` : ""} (valía ${fmt((l.giftValue ?? 0) * l.qty)}${canCost ? `, costo ${fmt(l.cost * l.qty)}` : ""})`).join(" · ")}
        </div>
      )}
      {s.lines.some((l) => l.supplier) && (
        <div className="no-print mx-auto mt-4 max-w-[820px] rounded-lg border border-line p-3 text-[13px]">
          <b>Proveedor (uso interno):</b> {s.lines.filter((l) => l.supplier).map((l) => `${l.name} — ${l.supplier}`).join(" · ")}
        </div>
      )}
      {canTrace && (
        <div className="no-print mx-auto mt-4 max-w-[820px] rounded-lg border border-line p-3 text-[13px]">
          <b className="text-[14px]">🔎 Trazabilidad de los equipos de esta venta</b>
          <div className="mt-2 space-y-4">
            {traced.map((it) => {
              const hist = evs.filter((e) => e.itemId === it.id);
              return (
                <div key={it.id} className="rounded-md bg-bg p-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <b>{it.name}{it.spec ? ` · ${it.spec}` : ""}{it.color ? ` · ${it.color}` : ""}</b>
                    <Link className="underline" href={`/inventario/${it.id}`} target="_blank">Ver ficha completa →</Link>
                  </div>
                  <dl className="mt-1.5 grid gap-x-6 gap-y-1 sm:grid-cols-2">
                    <div><dt className="note inline">IMEI / serie: </dt><dd className="inline mono-ish">{it.serial || "—"}{it.serial2 ? ` · ${it.serial2}` : ""}</dd></div>
                    <div><dt className="note inline">Entró al inventario: </dt><dd className="inline"><b>{fdatey(it.acq)}</b></dd></div>
                    <div><dt className="note inline">Origen: </dt><dd className="inline"><b>{it.src || "—"}</b>{it.ally ? ` · tienda ${allyName.get(it.ally) ?? it.ally}` : ""}{it.seller?.name ? ` · lo entregó ${it.seller.name}${it.seller.doc ? " (" + it.seller.doc + ")" : ""}` : ""}</dd></div>
                    {canCost && <div><dt className="note inline">Costo: </dt><dd className="inline">{fmt(it.cost)}{it.repairs ? ` + reparaciones ${fmt(it.repairs)}` : ""}</dd></div>}
                  </dl>
                  {it.notes && <p className="mt-1 text-t2">{it.notes}</p>}
                  <ol className="mt-2 space-y-1 border-l border-line pl-3">
                    {hist.map((e) => (
                      <li key={e.id}><b>{e.title}</b>{e.detail ? <span className="text-t2"> · {e.detail}</span> : null}<span className="note"> · {fdt(e.t)} · {e.by}</span></li>
                    ))}
                  </ol>
                </div>
              );
            })}
          </div>
        </div>
      )}
      {trail.length > 0 && (
        <div className="no-print mx-auto mt-4 max-w-[820px] rounded-lg border border-line p-3 text-[13px]">
          <b className="text-[14px]">📜 Historial de movimientos de esta venta</b>
          <ul className="mt-2 space-y-1.5">{trail.map((f) => <li key={f.id} className="flex gap-2"><span>{f.ic}</span><span className="flex-1"><FeedText text={f.x} /><span className="note block">{fdt(f.t)} · {f.by}</span></span></li>)}</ul>
          <Link href="/actividad" className="note mt-2 inline-block underline">Ver todo el registro de actividad →</Link>
        </div>
      )}
      {hasPerm(me, "settings") && (
        <div className="no-print mx-auto mt-4 max-w-[820px]">
          <EditSale banks={cfg.banks} methods={[...enabledMethods(cfg), "Retoma", "Abono previo"]} sale={{
            id: s.id, no: s.no, t: s.t, disc: s.disc, notes: s.notes, prepaid: s.prepaid,
            lines: s.lines.map((l) => ({ name: l.name, item: l.item, qty: l.qty, ret: l.ret || 0, price: l.price, cost: l.cost, warr: l.warr, serial: l.serial, serial2: l.serial2 ?? "", batt: l.batt ?? null })),
            payments: s.payments.map((p) => ({ method: p.method, amount: p.amount, t: p.t, bank: p.bank, ref: p.ref, holder: p.holder })),
          }} />
        </div>
      )}
      <div id="reclamo" />
      <SaleActions sale={{ id: s.id, no: s.no, lines: s.lines.map((l) => ({ name: l.name, qty: l.qty, ret: l.ret })) }} canRefund={hasPerm(me, "refund")} canDelete={hasPerm(me, "settings")} />
    </>
  );
}
