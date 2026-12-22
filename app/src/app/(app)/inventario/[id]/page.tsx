import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import { Chip, CondChip, PageHeader, StatusChip } from "@/components/ui";
import { OFFICIAL_LABEL, OFFICIAL_TEXT } from "@/lib/imei";
import { fdatey, fdt, fmt } from "@/lib/format";
import { holdBal, holdLeft } from "@/lib/hold";
import { daysIn, isAvail, isQty, itemState, uname } from "@/lib/items";
import { isMobile } from "@/lib/catalog";
import { hasPerm } from "@/server/auth";
import { getItem } from "@/server/inventory";
import { requireMe } from "@/server/session";
import { CHECKS } from "@/lib/inspection";
import { InspectionEditor } from "./inspection-editor";
import { ItemActions } from "./item-actions";
import { MoveBranch } from "./move-branch";
import { ApprovalButtons } from "@/components/approval-buttons";

const TONE: Record<string, string> = { ok: "bg-green-t", warn: "bg-amber-t", bad: "bg-red-t", "": "bg-t3" };

export default async function ItemPage({ params }: PageProps<"/inventario/[id]">) {
  const me = await requireMe("inv_view");
  const { id } = await params;
  const db = await getDb();
  const data = await getItem(db, id);
  if (!data) notFound();
  const { item: it, events } = data;
  const [cfg] = await db.select().from(settings).limit(1);
  const canCost = hasPerm(me, "cost_view");
  const hold = it.hold;
  const branches = [...new Set([cfg.branch, ...cfg.branches, it.branch].filter(Boolean))];
  return (
    <>
      <p className="mb-2 no-print"><Link href="/inventario" className="note hover:underline">← Inventario</Link></p>
      <PageHeader title={uname(it)} subtitle={`${it.sku}${it.color ? " · " + it.color : ""}`}
        actions={<><StatusChip status={itemState(it)} /><CondChip cond={it.cond} />{it.approval && <span className="chip warn">🕒 {it.approval.kind === "alta" ? "Por aprobar" : "Eliminación pedida"}</span>}</>} />
      {it.approval && (
        <div className="card mb-4 flex flex-wrap items-center gap-3 border-amber-t/40 bg-amber-bg/40 p-3">
          <p className="flex-1 min-w-[220px] text-[13.5px]">
            {it.approval.kind === "alta"
              ? <>🕒 <b>Producto nuevo por aprobar</b>: lo ingresó {it.approval.name} el {fdt(it.approval.t)}. No se puede vender hasta que la propietaria lo apruebe.</>
              : <>🕒 <b>{it.approval.name} pidió eliminarlo</b> el {fdt(it.approval.t)}{it.approval.note ? ` («${it.approval.note}»)` : ""}. Sigue en el inventario hasta que la propietaria lo apruebe.</>}
          </p>
          {me.perms.includes("approve") && <ApprovalButtons id={it.id} kind={it.approval.kind} compact />}
        </div>
      )}
      <div className="grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <div className="space-y-4">
          <div className="card p-4">
            <dl className="grid grid-cols-2 gap-x-6 gap-y-3 sm:grid-cols-3">
              {([
                ["Precio de venta", fmt(it.price)],
                ...(canCost ? [["Costo real", it.repairs ? `${fmt(it.cost + it.repairs)} (costo ${fmt(it.cost)} + reparaciones ${fmt(it.repairs)})` : fmt(it.cost)], ["Ganancia", fmt(it.price - it.cost - it.repairs)]] : []),
                ["Garantía", it.warr ? it.warr + (it.warr === 1 ? " mes" : " meses") : "Sin garantía"],
                ["Recibido", `${fdatey(it.acq)} (${daysIn(it)} días)`],
                [isQty(it) ? "Cantidad" : isMobile(it.cat) ? "IMEI" : "Serie", isQty(it) ? String(it.qty) : it.serial || "—"],
                ...(it.serial2 ? [["IMEI 2", it.serial2]] : []),
                ...(it.sim ? [["Línea", it.sim]] : []),
                ...(it.batt != null ? [["Batería", it.batt + "%"]] : []),
                ["Origen", it.src || "—"],
                ["Sede", it.branch],
              ] as [string, string][]).map(([k, v]) => (
                <div key={k}><dt className="note">{k}</dt><dd className="font-semibold mono-ish break-all">{v}</dd></div>
              ))}
            </dl>
            {it.notes && <p className="mt-3 text-t2">{it.notes}</p>}
          </div>
          {hold && (
            <div className="card p-4">
              <h2 className="font-semibold mb-1">🔒 Apartado {hold.no}</h2>
              <p className="text-t2">Abonado {fmt(hold.abono)} · saldo {fmt(holdBal(it.price, hold))} · {holdLeft(hold) >= 0 ? `vence en ${holdLeft(hold)} día(s)` : "vencido"}</p>
              {(hold.items?.length ?? 1) > 1 && <p className="note">Este apartado incluye {hold.items!.length} equipos; el abono y el saldo son del apartado completo.</p>}
              <Link href="/apartados" className="btn sm mt-3">Ver apartados</Link>
            </div>
          )}
          {(it.cat === "iPhone" || (isMobile(it.cat) && it.imeiCheck)) && (
            <div className="card p-4">
              <h2 className="font-semibold mb-2">🛡️ Verificación oficial</h2>
              {it.imeiCheck ? (
                <ul className="space-y-1.5">
                  {((it.cat === "iPhone" ? ["crc", "apple"] : ["crc"]) as ("crc" | "apple")[]).map((k) => (
                    <li key={k} className="flex flex-wrap items-center gap-2">
                      <Chip tone={it.imeiCheck![k].r === "clean" ? "ok" : "bad"}>{OFFICIAL_TEXT[it.imeiCheck![k].r]}</Chip>
                      <span>{OFFICIAL_LABEL[k]}</span>
                      <span className="note">· {it.imeiCheck![k].name} · {fdt(it.imeiCheck![k].t)}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="note">Sin verificación oficial registrada.</p>}
            </div>
          )}
          {!isQty(it) && (
            <div className="card p-4">
              <h2 className="font-semibold mb-2">🔍 Estado del equipo</h2>
              {it.inspection ? (
                <div className="space-y-2 text-[13px]">
                  <ul className="grid gap-x-4 sm:grid-cols-2">{Object.entries(it.inspection.checks).map(([k, r]) => <li key={k}><b className={r === "ok" ? "text-green-t" : "text-red-t"}>{r === "ok" ? "✓" : "✕"}</b> {CHECKS.find((c) => c.key === k)?.label.split(" (")[0] ?? k}{r === "falla" ? " — falla" : ""}</li>)}</ul>
                  <div className="flex flex-wrap gap-1.5">
                    {it.inspection.icloud && <Chip tone={it.inspection.icloud === "libre" ? "ok" : "bad"}>iCloud {it.inspection.icloud}</Chip>}
                    {it.inspection.carrier && <Chip tone={it.inspection.carrier === "libre" ? "ok" : "warn"}>Operador {it.inspection.carrier}</Chip>}
                    {it.inspection.region && <Chip tone="gray">Región {it.inspection.region}</Chip>}
                    {it.inspection.appleWarrEnd && <Chip tone="info">Garantía Apple hasta {fdatey(it.inspection.appleWarrEnd)}</Chip>}
                    {it.inspection.originalParts && <Chip tone={it.inspection.originalParts === "si" ? "ok" : "warn"}>{it.inspection.originalParts === "si" ? "Piezas originales" : "Piezas cambiadas"}</Chip>}
                  </div>
                  {it.inspection.notes && <p className="text-t2">{it.inspection.notes}</p>}
                  <p className="note">Revisó {it.inspection.by} · {fdt(it.inspection.t)}</p>
                </div>
              ) : <p className="note">Sin inspección registrada.</p>}
              {(hasPerm(me, "inv_edit") || hasPerm(me, "tradein")) && <InspectionEditor id={it.id} cat={it.cat} initial={it.inspection ? { checks: it.inspection.checks, icloud: it.inspection.icloud, carrier: it.inspection.carrier, region: it.inspection.region, appleWarrEnd: it.inspection.appleWarrEnd, originalParts: it.inspection.originalParts, notes: it.inspection.notes } : null} />}
            </div>
          )}
          {it.seller?.declared && (
            <div className="card p-4">
              <h2 className="font-semibold mb-1">📄 Acta de compra</h2>
              <p className="text-t2 text-[13px]">Entregó <b>{it.seller.name || "el cliente"}</b>{it.seller.doc ? ` · ${it.seller.docType} ${it.seller.doc}` : ""}{it.seller.phone ? ` · ${it.seller.phone}` : ""}. Declaró ser el dueño legítimo{it.seller.idCopy ? "; se recibió copia del documento" : ""}.</p>
              <Link href={`/retomas/acta/${it.id}`} target="_blank" className="btn sm mt-3">🖨️ Ver e imprimir el acta</Link>
            </div>
          )}
          {hasPerm(me, "inv_edit") && it.status !== "Vendido" && <MoveBranch id={it.id} current={it.branch} branches={branches} units={isQty(it) ? it.qty : undefined} />}
          <div className="card p-4">
            <h2 className="font-semibold mb-3">Historial</h2>
            <ol className="relative ml-2 space-y-4 border-l border-line pl-5">
              {[...events].reverse().map((e) => (
                <li key={e.id} className="relative">
                  <span className={`absolute -left-[26px] top-1.5 h-2.5 w-2.5 rounded-full ${TONE[e.tone] ?? TONE[""]}`} />
                  <b className="block text-[13.5px]">{e.title}</b>
                  {e.detail && <span className="text-t2 text-[13px]">{e.detail}</span>}
                  <span className="note block">{fdt(e.t)} · {e.by}</span>
                </li>
              ))}
            </ol>
          </div>
        </div>
        <ItemActions
          item={{ sim: it.sim, id: it.id, cat: it.cat, name: it.name, spec: it.spec, color: it.color, cond: it.cond, qty: it.qty, cost: it.cost, price: it.price, warr: it.warr, batt: it.batt, notes: it.notes, min: it.min, serial2: it.serial2, serial: it.serial, src: it.src, status: it.status, pendingDel: it.approval?.kind === "baja", repairs: it.repairs, track: it.track, hasHold: !!it.hold }}
          sellable={isAvail(it)}
          can={{ sell: hasPerm(me, "sell"), credit: hasPerm(me, "credit"), edit: hasPerm(me, "inv_edit"), del: hasPerm(me, "inv_delete"), workshop: hasPerm(me, "workshop"), cost: canCost, approve: me.perms.includes("approve") }}
          warr={cfg.warr}
        />
      </div>
    </>
  );
}
