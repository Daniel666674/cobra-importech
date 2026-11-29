"use client";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { editTradeInAction } from "@/app/actions/sales";
import { ScanButton, codeFor } from "@/components/scan-button";
import { MoneyInput } from "@/components/money-input";
import { CATALOG, COLOR_OPTIONS, CONDS, SPEC_OPTIONS, isMobile, type Cat } from "@/lib/catalog";
import { fmt } from "@/lib/format";

export type EditableTrade = { item: string; cat: string; name: string; spec: string; color: string; cond: string; serial: string; serial2: string; batt: number | null; sim: string; amount: number; notes: string };

/** Edita con total libertad una retoma ya recibida en la factura: modelo, IMEI, condición, batería, notas y valor reconocido. */
export function EditTradeIns({ saleId, no, trades }: { saleId: string; no: string; trades: EditableTrade[] }) {
  return (
    <div className="card w-full space-y-3 p-4">
      <h3 className="font-semibold">🔄 Retomas de {no}</h3>
      <p className="note">Puedes corregir cualquier dato del equipo recibido y su valor. El saldo de la factura se recalcula solo y todo queda en el historial.</p>
      {trades.map((t) => <TradeRow key={t.item} saleId={saleId} t={t} />)}
    </div>
  );
}

function TradeRow({ saleId, t }: { saleId: string; t: EditableTrade }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [v, setV] = useState({ name: t.name, spec: t.spec, color: t.color, cond: t.cond, serial: t.serial, serial2: t.serial2, batt: t.batt == null ? "" : String(t.batt), sim: t.sim, amount: String(t.amount), notes: t.notes });
  const [err, setErr] = useState("");
  const [busy, start] = useTransition();
  const set = (k: keyof typeof v, x: string) => setV({ ...v, [k]: x });
  const mobile = isMobile(t.cat as Cat);
  const save = () => start(async () => {
    setErr("");
    const r = await editTradeInAction(saleId, t.item, v);
    if (r.ok) { setOpen(false); router.refresh(); } else setErr(r.error);
  });
  const id = `et-${t.item}`;
  const models = CATALOG.filter((c) => c.cat === t.cat).map((c) => c.name);
  return (
    <div className="rounded-lg border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div><b className="text-[13px]">{t.name}{t.spec ? ` · ${t.spec}` : ""}</b><span className="note block">{[t.color, t.cond, t.serial && `IMEI ${t.serial}`].filter(Boolean).join(" · ")} · reconocido <b>{fmt(t.amount)}</b></span></div>
        {!open && <button type="button" className="btn sm" onClick={() => setOpen(true)}>✏️ Editar retoma</button>}
      </div>
      {open && (
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
          <div className="col-span-2 sm:col-span-3"><label className="lb" htmlFor={`${id}-n`}>Modelo</label><input id={`${id}-n`} list={`${id}-models`} value={v.name} onChange={(e) => set("name", e.target.value)} /><datalist id={`${id}-models`}>{models.map((m) => <option key={m} value={m} />)}</datalist></div>
          <div><label className="lb" htmlFor={`${id}-sp`}>Capacidad / detalle</label><input id={`${id}-sp`} list={`${id}-specs`} value={v.spec} onChange={(e) => set("spec", e.target.value)} /><datalist id={`${id}-specs`}>{(SPEC_OPTIONS[t.cat as Cat] ?? []).map((m) => <option key={m} value={m} />)}</datalist></div>
          <div><label className="lb" htmlFor={`${id}-co`}>Color</label><input id={`${id}-co`} list={`${id}-colors`} value={v.color} onChange={(e) => set("color", e.target.value)} /><datalist id={`${id}-colors`}>{(COLOR_OPTIONS[t.cat as Cat] ?? []).map((m) => <option key={m} value={m} />)}</datalist></div>
          <div><label className="lb" htmlFor={`${id}-cd`}>Condición</label><select id={`${id}-cd`} value={v.cond} onChange={(e) => set("cond", e.target.value)}>{[...new Set([...CONDS, v.cond])].map((c) => <option key={c}>{c}</option>)}</select></div>
          <div><label className="lb" htmlFor={`${id}-s1`}>IMEI / serial</label><div className="flex gap-1"><input id={`${id}-s1`} className="mono min-w-0 flex-1" value={v.serial} onChange={(e) => set("serial", e.target.value)} /><ScanButton onRead={(r) => setV({ ...v, serial: codeFor(r, "imei"), ...(mobile && r.imei2 ? { serial2: r.imei2.replace(/\D/g, "").slice(0, 15) } : {}) })} /></div></div>
          <div><label className="lb" htmlFor={`${id}-s2`}>IMEI 2</label><div className="flex gap-1"><input id={`${id}-s2`} className="mono min-w-0 flex-1" value={v.serial2} onChange={(e) => set("serial2", e.target.value)} /><ScanButton onRead={(r) => set("serial2", codeFor(r, "imei2", v.serial).replace(/\D/g, "").slice(0, 15))} /></div></div>
          <div><label className="lb" htmlFor={`${id}-b`}>Batería %</label><input id={`${id}-b`} type="number" min={0} max={100} value={v.batt} onChange={(e) => set("batt", e.target.value)} /></div>
          <div><label className="lb" htmlFor={`${id}-sim`}>SIM</label><select id={`${id}-sim`} value={v.sim} onChange={(e) => set("sim", e.target.value)}><option value="">—</option><option>SIM</option><option>eSIM</option></select></div>
          <div><label className="lb" htmlFor={`${id}-v`}>Valor que se le reconoce</label><MoneyInput id={`${id}-v`} value={v.amount} onChange={(x) => set("amount", x)} /></div>
          <div className="col-span-2 sm:col-span-3"><label className="lb" htmlFor={`${id}-no`}>Notas</label><input id={`${id}-no`} value={v.notes} onChange={(e) => set("notes", e.target.value)} /></div>
          {err && <p role="alert" className="chip bad !rounded-md !whitespace-normal col-span-2 sm:col-span-3">{err}</p>}
          <div className="col-span-2 flex gap-2 sm:col-span-3">
            <button type="button" className="btn primary sm" disabled={busy || v.name.trim().length < 2 || !(+v.amount > 0)} onClick={save}>{busy ? "Guardando…" : "Guardar cambios"}</button>
            <button type="button" className="btn sm" onClick={() => { setOpen(false); setErr(""); }}>Cancelar</button>
          </div>
        </div>
      )}
    </div>
  );
}
