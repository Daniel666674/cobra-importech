import { activeCatNames, catDefs } from "@/lib/catalog";
import { enabledMethods } from "@/lib/catalog";
import { asc, eq } from "drizzle-orm";
import { getDb } from "@/db";
import { allies, clients, items, settings } from "@/db/schema";
import { PageHeader } from "@/components/ui";
import { isAvail } from "@/lib/items";
import { holdGroup } from "@/lib/hold";
import { hasPerm } from "@/server/auth";
import { requireMe } from "@/server/session";
import { PosClient, type PosItem } from "./pos-client";

/** El envío del comprobante por correo (con reintentos) corre después de responder: dale tiempo. */
export const maxDuration = 60;

export default async function Venta({ searchParams }: PageProps<"/venta">) {
  const me = await requireMe("sell");
  const sp = await searchParams;
  const one = (k: string) => { const v = sp[k]; return (Array.isArray(v) ? v[0] : v) ?? ""; };
  const db = await getDb();
  const [[cfg], all, cl, al] = await Promise.all([db.select().from(settings).limit(1), db.select().from(items), db.select().from(clients).orderBy(asc(clients.name)), db.select({ id: allies.id, name: allies.name }).from(allies).where(eq(allies.active, true)).orderBy(asc(allies.name))]);
  const holdId = one("hold");
  // Cerrar un apartado de varios equipos: hay que traer todos los del mismo grupo, no solo el que trae el enlace.
  const holdIt = holdId ? all.find((i) => i.id === holdId) : undefined;
  const holdGroupIds = holdIt?.hold ? new Set(holdGroup(holdIt.hold, holdIt.id)) : new Set<string>();
  const list: PosItem[] = all
    .filter((i) => isAvail(i) || i.id === holdId || holdGroupIds.has(i.id))
    .map((i) => ({ id: i.id, cat: i.cat, name: i.name, spec: i.spec, color: i.color, cond: i.cond, serial: i.serial, serial2: i.serial2, qty: i.qty, price: i.price, cost: i.cost + (i.track === "qty" ? 0 : i.repairs), warr: i.warr, track: i.track, hold: i.id === holdId || holdGroupIds.has(i.id) ? i.hold : null, branch: i.branch }));
  return (
    <>
      <PageHeader title="Nueva venta" subtitle="Elige productos, cliente y forma de pago" />
      <PosClient
        items={list}
        clients={cl.map((c) => ({ id: c.id, name: c.name, doc: c.doc, phone: c.phone }))}
        cfg={{ maxDisc: cfg.maxDisc, apartadoMinPct: cfg.apartadoMinPct, holdDays: cfg.holdDays, methods: enabledMethods(cfg), surcharges: cfg.surcharges ?? {}, banks: cfg.banks }}
        can={{ discount: hasPerm(me, "discount"), cost: hasPerm(me, "cost_view"), credit: hasPerm(me, "credit"), tradein: hasPerm(me, "tradein") }}
        warr={cfg.warr}
        quoteCfg={{ rates: cfg.tradeRates, deds: cfg.tradeDeds }}
        cats={activeCatNames(catDefs(cfg.categories))}
        allies={al}
        userId={me.id}
        sedes={[cfg.branch, ...(cfg.branches ?? [])]}
        sede0={me.branch || cfg.branch}
        start={{ item: one("item"), mode: one("mode") === "apartado" ? "apartado" : "contado", hold: holdId }}
      />
    </>
  );
}
