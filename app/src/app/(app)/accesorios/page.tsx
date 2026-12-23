import Link from "next/link";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import { CondChip, Empty, PageHeader, StatusChip } from "@/components/ui";
import { CONDS, STATUSES } from "@/lib/catalog";
import { daysIn, itemState, isQty, stockQty } from "@/lib/items";
import { fdatey, fmt } from "@/lib/format";
import { hasPerm } from "@/server/auth";
import { listItems } from "@/server/inventory";
import { requireMe } from "@/server/session";
import { ScanSearch } from "@/components/scan-search";
import { ORIGINS, matchItem, originOf, parseItemFilters } from "@/lib/item-filters";
import { filtersToQuery } from "@/lib/sale-filters";

const CAT = "Accesorios";

/** Igual que Inventario, pero solo para accesorios (cargadores, fundas, etc.): tienen su propia pestaña aparte de los equipos. */
export default async function Accesorios({ searchParams }: PageProps<"/accesorios">) {
  const me = await requireMe("inv_view");
  const sp = await searchParams;
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? ""; };
  const f = { q: one("q"), cat: CAT, cond: one("cond"), status: one("status") || "stock" };
  const model = one("model");
  const sort = one("sort");
  const db = await getDb();
  const [base, [cfg]] = await Promise.all([listItems(db, f), db.select().from(settings).limit(1)]);
  const models = [...new Set(base.map((it) => it.name))].sort((a, b) => a.localeCompare(b));
  const xf = parseItemFilters(sp);
  if (sp.sede === undefined && me.branch) xf.sede = me.branch;
  const sedes = [...new Set([cfg.branch, ...cfg.branches, ...base.map((it) => it.branch).filter(Boolean)])];
  const rows = (model ? base.filter((it) => it.name === model) : [...base]).filter((it) => matchItem(it, xf));
  if (sort === "nombre") rows.sort((a, b) => a.name.localeCompare(b.name));
  const canCost = hasPerm(me, "cost_view");
  const unpriced = rows.filter((it) => it.price === 0 && it.cost > 0 && it.status !== "Vendido").length;
  const units = rows.reduce((a, it) => a + stockQty(it), 0);
  return (
    <>
      <PageHeader title="Accesorios" subtitle={`${rows.length} referencias · ${units} unidades${unpriced ? ` · ${unpriced} sin precio` : ""}`}
        actions={hasPerm(me, "inv_edit") ? <div className="flex flex-wrap gap-2"><Link href="/inventario/importar" className="btn">📥 Importar desde Excel</Link><Link href="/ingreso" className="btn primary">➕ Ingresar producto</Link></div> : undefined} />
      <form className="card mb-4 grid gap-3 p-3 sm:grid-cols-[2fr_1fr_1fr_1fr_1fr_auto]" action="/accesorios">
        {(["origen", "sede", "pmin", "pmax", "desde", "hasta", "marg"] as const).filter((k) => xf[k]).map((k) => <input key={k} type="hidden" name={k} value={xf[k]} />)}
        <ScanSearch defaultValue={f.q} placeholder="Buscar por nombre o SKU" ariaLabel="Buscar" />
        <select name="model" defaultValue={model} aria-label="Producto"><option value="">Todos los productos</option>{models.map((m) => <option key={m}>{m}</option>)}</select>
        <select name="cond" defaultValue={f.cond} aria-label="Condición"><option value="">Toda condición</option>{CONDS.map((c) => <option key={c}>{c}</option>)}</select>
        <select name="status" defaultValue={f.status} aria-label="Estado"><option value="stock">En stock</option><option value="">Todos</option>{STATUSES.map((c) => <option key={c}>{c}</option>)}</select>
        <select name="sort" defaultValue={sort} aria-label="Ordenar"><option value="">Más recientes</option><option value="nombre">Por nombre</option></select>
        <button className="btn">Filtrar</button>
      </form>
      <form className="card mb-4 grid gap-3 p-3 sm:grid-cols-2 lg:grid-cols-7" action="/accesorios">
        {[["q", f.q], ["model", model], ["cond", f.cond], ["status", f.status], ["sort", sort]].filter(([, v]) => v).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <select name="origen" defaultValue={xf.origen} aria-label="Origen"><option value="">Todo origen</option>{ORIGINS.map((o) => <option key={o}>{o}</option>)}</select>
        <select name="sede" defaultValue={xf.sede} aria-label="Sede"><option value="">Todas las sedes</option>{sedes.map((o) => <option key={o}>{o}</option>)}</select>
        <input name="pmin" inputMode="numeric" defaultValue={xf.pmin} placeholder="Precio desde" aria-label="Precio desde" />
        <input name="pmax" inputMode="numeric" defaultValue={xf.pmax} placeholder="Precio hasta" aria-label="Precio hasta" />
        <input type="date" name="desde" defaultValue={xf.desde} aria-label="Ingresó desde" title="Ingresó desde" />
        <input type="date" name="hasta" defaultValue={xf.hasta} aria-label="Ingresó hasta" title="Ingresó hasta" />
        {canCost && <select name="marg" defaultValue={xf.marg} aria-label="Margen"><option value="">Cualquier margen</option><option value="neg">Pierden plata</option><option value="bajo">Margen menor a 10 %</option><option value="sin">Sin precio</option></select>}
        <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-7"><button className="btn">Aplicar filtros</button>{(xf.origen || xf.sede || xf.pmin || xf.pmax || xf.desde || xf.hasta || xf.marg) && <Link className="btn" href={`/accesorios?${filtersToQuery({ q: f.q, cond: f.cond, status: f.status } as never)}`}>Quitar filtros avanzados</Link>}<a className="btn" href={`/api/inventario-csv?${filtersToQuery({ q: f.q, cat: CAT, cond: f.cond, status: f.status, model, ...xf } as never)}`}>⬇️ Excel (CSV)</a></div>
      </form>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? <Empty>No hay accesorios con esos filtros.</Empty> : (
          <table className="t" id="acc-t">
            <thead><tr><th>Producto</th><th>Condición</th><th>Estado</th><th>Recibido</th>{canCost && <th className="num">Costo</th>}<th className="num">Precio</th></tr></thead>
            <tbody>
              {rows.map((it) => (
                <tr key={it.id} className="hover:bg-gray-bg/60">
                  <td>
                    <Link href={`/inventario/${it.id}`} className="font-semibold hover:underline">{it.name}{it.spec ? ` · ${it.spec}` : ""}</Link>
                    <div className="note">{it.sku}{it.color ? ` · ${it.color}` : ""}{isQty(it) ? ` · ${it.qty} uds.` : it.serial ? ` · ••${it.serial.slice(-6)}` : ""}</div>
                  </td>
                  <td><CondChip cond={it.cond} /></td>
                  <td><StatusChip status={itemState(it)} />{it.approval && <span className="chip warn ml-1">🕒 {it.approval.kind === "alta" ? "Por aprobar" : "Eliminar pedido"}</span>}</td>
                  <td className="whitespace-nowrap">{fdatey(it.acq)} <span className="note">({daysIn(it)} d)</span><div className="note"><Link href={`/accesorios?${filtersToQuery({ ...f, origen: originOf(it.src) } as never)}`} className="hover:underline">{originOf(it.src)}</Link></div></td>
                  {canCost && <td className="num">{fmt(it.cost + it.repairs)}</td>}
                  <td className="num"><b>{fmt(it.price)}</b></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
