import Link from "next/link";
import { getDb } from "@/db";
import { items, settings } from "@/db/schema";
import { PageHeader } from "@/components/ui";
import { catDefs } from "@/lib/catalog";
import { requireMe } from "@/server/session";
import { TrasladarTabs } from "./trasladar-tabs";

export const dynamic = "force-dynamic";

/** Traslada muchos productos de una sede a otra de una vez: eligiendo de la lista completa, o escaneando/escribiendo IMEI y seriales. */
export default async function Trasladar() {
  const me = await requireMe("inv_edit");
  const db = await getDb();
  const [cfg, rows] = await Promise.all([db.select().from(settings).limit(1).then((r) => r[0]), db.select().from(items)]);
  const sedes = [cfg.branch, ...(cfg.branches ?? [])];
  const defaultFrom = me.branch && sedes.includes(me.branch) ? me.branch : sedes[0];
  const defaultSede = sedes.find((s) => s !== defaultFrom) ?? sedes[0];
  const pickRows = rows.map((it) => ({ id: it.id, cat: it.cat, name: it.name, spec: it.spec, color: it.color, cond: it.cond, serial: it.serial, serial2: it.serial2, qty: it.qty, track: it.track, branch: it.branch, status: it.status }));
  const cats = catDefs(cfg.categories).map((c) => c.name);
  return (
    <>
      <Link href="/inventario" className="note hover:underline">← Inventario</Link>
      <PageHeader title="Trasladar varios productos" subtitle="Surte una sede nueva o reparte el inventario entre tiendas" />
      <TrasladarTabs sedes={sedes} defaultSede={defaultSede} items={pickRows} mainBranch={cfg.branch} cats={cats} defaultFrom={defaultFrom} />
    </>
  );
}
