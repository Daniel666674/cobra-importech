"use client";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { moveItemsBranchAction } from "@/app/actions/inventory";
import { Chip } from "@/components/ui";

export type PickRow = { id: string; cat: string; name: string; spec: string; color: string; cond: string; serial: string; serial2: string; qty: number; track: string; branch: string; status: string };

/** Lista completa del inventario de una sede para escoger a mano (con casillas) lo que se traslada a otra. */
export function PickList({ items, sedes, mainBranch, defaultFrom, defaultTo, cats }: { items: PickRow[]; sedes: string[]; mainBranch: string; defaultFrom: string; defaultTo: string; cats: string[] }) {
  const router = useRouter();
  const [from, setFrom] = useState(defaultFrom);
  const [to, setTo] = useState(defaultTo || sedes.find((s) => s !== defaultFrom) || sedes[0]);
  const [q, setQ] = useState("");
  const [cat, setCat] = useState("");
  const [sel, setSel] = useState<Record<string, number>>({}); // id -> cuántas unidades (track qty) o 1 (unidad)
  const [msg, setMsg] = useState<{ ok: boolean; t: string; skipped?: { ref: string; why: string }[] } | null>(null);
  const [busy, start] = useTransition();

  const available = (it: PickRow) => it.status !== "Vendido" && (it.track === "qty" ? it.qty > 0 : it.status === "En vitrina");
  const here = useMemo(() => items.filter((it) => (it.branch || mainBranch) === from && available(it)), [items, from, mainBranch]);
  const words = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const visible = here.filter((it) => (!cat || it.cat === cat) && (!words.length || words.every((w) => `${it.name} ${it.spec} ${it.color} ${it.serial} ${it.serial2}`.toLowerCase().includes(w))));
  const visibleIds = new Set(visible.map((it) => it.id));
  const selCount = Object.keys(sel).filter((id) => visibleIds.has(id) || !items.find((it) => it.id === id)).length;
  const selUnits = Object.entries(sel).reduce((a, [, n]) => a + n, 0);
  const allVisibleSelected = visible.length > 0 && visible.every((it) => sel[it.id] != null);

  const toggle = (it: PickRow, checked: boolean) => setSel((s) => { const n = { ...s }; if (checked) n[it.id] = it.track === "qty" ? it.qty : 1; else delete n[it.id]; return n; });
  const setQty = (it: PickRow, n: number) => setSel((s) => ({ ...s, [it.id]: Math.max(1, Math.min(it.qty, n)) }));
  const toggleAllVisible = (checked: boolean) => setSel((s) => {
    const n = { ...s };
    for (const it of visible) if (checked) n[it.id] = it.track === "qty" ? it.qty : 1; else delete n[it.id];
    return n;
  });

  return (
    <div className="space-y-3">
      <div className="card flex flex-wrap items-end gap-3 p-3">
        <div className="max-w-xs"><label className="lb" htmlFor="pl-from">Desde la sede</label><select id="pl-from" value={from} onChange={(e) => { setFrom(e.target.value); setSel({}); }}>{sedes.map((b) => <option key={b}>{b}</option>)}</select></div>
        <div className="max-w-xs"><label className="lb" htmlFor="pl-to">Hacia la sede</label><select id="pl-to" value={to} onChange={(e) => setTo(e.target.value)}>{sedes.filter((s) => s !== from).map((b) => <option key={b}>{b}</option>)}</select></div>
        <div className="max-w-xs flex-1 min-w-[200px]"><label className="lb" htmlFor="pl-q">Buscar</label><input id="pl-q" placeholder="Nombre, IMEI, serial, color…" value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <div className="max-w-xs"><label className="lb" htmlFor="pl-cat">Categoría</label><select id="pl-cat" value={cat} onChange={(e) => setCat(e.target.value)}><option value="">Todas</option>{cats.map((c) => <option key={c}>{c}</option>)}</select></div>
      </div>
      <div className="card overflow-x-auto">
        {visible.length === 0 ? (
          <p className="note p-6 text-center">No hay productos disponibles en {from}{words.length || cat ? " con ese filtro" : ""}.</p>
        ) : (
          <table className="t">
            <thead><tr>
              <th><input type="checkbox" aria-label="Elegir todo lo visible" checked={allVisibleSelected} onChange={(e) => toggleAllVisible(e.target.checked)} /></th>
              <th>Producto</th><th>Condición</th><th>IMEI / serial</th><th className="num">Disponible</th><th className="num">Llevar</th>
            </tr></thead>
            <tbody>{visible.map((it) => {
              const checked = sel[it.id] != null;
              return (
                <tr key={it.id} className={checked ? "bg-green-bg/30" : undefined}>
                  <td><input type="checkbox" aria-label={`Elegir ${it.name}`} checked={checked} onChange={(e) => toggle(it, e.target.checked)} /></td>
                  <td><b>{it.name}</b>{it.spec ? ` · ${it.spec}` : ""}{it.color ? ` · ${it.color}` : ""}</td>
                  <td><Chip tone="gray">{it.cond}</Chip></td>
                  <td className="mono text-[12px]">{it.serial || it.serial2 || "—"}</td>
                  <td className="num">{it.track === "qty" ? it.qty : 1}</td>
                  <td className="num">{it.track === "qty" ? <input type="number" className="!w-20 text-right" min={1} max={it.qty} disabled={!checked} value={sel[it.id] ?? it.qty} onChange={(e) => setQty(it, +e.target.value || 1)} aria-label={`Unidades a llevar de ${it.name}`} /> : (checked ? 1 : "—")}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </div>
      {msg && <div role="status" className={`chip ${msg.ok ? "ok" : "bad"} !rounded-md !whitespace-normal`}>{msg.t}{msg.skipped?.length ? <ul className="mt-1 list-disc pl-5">{msg.skipped.map((s, i) => <li key={i}>{s.ref}: {s.why}</li>)}</ul> : null}</div>}
      <div className="sticky bottom-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-card p-3 shadow-sm">
        <p className="note">{selCount} producto{selCount !== 1 ? "s" : ""} elegido{selCount !== 1 ? "s" : ""} · {selUnits} unidad{selUnits !== 1 ? "es" : ""}</p>
        <button className="btn primary" disabled={busy || !selCount || !to} onClick={() => start(async () => {
          const refs = Object.entries(sel).map(([id, n]) => { const it = items.find((x) => x.id === id); return it?.track === "qty" && n < it.qty ? `${id}*${n}` : id; });
          const r = await moveItemsBranchAction({ branch: to, refs });
          if (r.ok) { setMsg({ ok: true, t: `${r.data.moved} trasladado${r.data.moved !== 1 ? "s" : ""} a ${to}.${r.data.skipped.length ? " No se movieron:" : ""}`, skipped: r.data.skipped }); setSel({}); router.refresh(); }
          else setMsg({ ok: false, t: r.error });
        })}>Trasladar {selCount > 0 ? `${selCount} producto${selCount !== 1 ? "s" : ""}` : ""} a {to}</button>
      </div>
    </div>
  );
}
