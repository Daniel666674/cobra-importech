import Link from "next/link";
import { desc, gte } from "drizzle-orm";
import { getDb } from "@/db";
import { clients, sales, settings } from "@/db/schema";
import { Chip, Empty, PageHeader } from "@/components/ui";
import { SedeBar } from "@/components/sede-bar";
import { fdt, fmt } from "@/lib/format";
import { inBranch, sedeScope } from "@/lib/sedes";
import { hasPerm } from "@/server/auth";
import { mailConfigured } from "@/server/mail";
import { requireMe } from "@/server/session";
import { MailRow, RetryAll } from "./mail-actions";

const FILTERS = [["todos", "Todos"], ["sent", "Enviados"], ["failed", "Fallidos"], ["skipped", "Sin enviar"], ["pendiente", "Sin intento"]] as const;

export default async function Correos({ searchParams }: PageProps<"/correos">) {
  const me = await requireMe("sell");
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
  const f = one(sp.f) ?? "todos";
  const db = await getDb();
  const since = Date.now() - 60 * 86_400_000;
  const [rows0, cls, [cfg]] = await Promise.all([db.select().from(sales).where(gte(sales.t, since)).orderBy(desc(sales.t)).limit(600), db.select({ id: clients.id, name: clients.name, email: clients.email }).from(clients), db.select().from(settings).limit(1)]);
  const sedes = [cfg.branch, ...(cfg.branches ?? [])];
  const sede = sedeScope(one(sp.sede), me.branch, sedes);
  const rows1 = sede ? rows0.filter((s) => inBranch(s.branch, sede, cfg.branch)) : rows0;
  const cn = new Map(cls.map((c) => [c.id, c]));
  const kind = (s: (typeof rows1)[number]) => s.mailStatus || "pendiente";
  const count = (k: string) => (k === "todos" ? rows1.length : rows1.filter((s) => kind(s) === k).length);
  const rows = rows1.filter((s) => f === "todos" || kind(s) === f).slice(0, 150);
  const ready = mailConfigured();
  const failed = count("failed");
  return (
    <>
      <SedeBar path="/correos" sede={sede} sedes={sedes} />
      <PageHeader title="Correos enviados" subtitle="Cada factura que sale por correo al cliente: últimos 60 días" actions={hasPerm(me, "settings") && failed > 0 ? <RetryAll n={failed} /> : undefined} />
      {!ready && <p className="chip warn mb-3 !rounded-md !whitespace-normal">⚠️ El correo todavía no está conectado: ninguna factura se envía sola. Mira Configuración → Mensajes y correo.</p>}
      <div className="mb-3 flex flex-wrap gap-2">{FILTERS.map(([k, l]) => <Link key={k} href={`/correos?f=${k}${sede ? `&sede=${encodeURIComponent(sede)}` : "&sede=todas"}`} className={`btn sm ${f === k ? "primary" : ""}`}>{l} · {count(k)}</Link>)}</div>
      <div className="card overflow-x-auto">
        {rows.length === 0 ? <Empty>No hay ventas en esta vista.</Empty> : (
          <table className="t"><thead><tr><th>Factura</th><th>Cliente</th><th>Estado</th><th /></tr></thead>
            <tbody>{rows.map((s) => { const c = s.client ? cn.get(s.client) : undefined; return (
              <tr key={s.id}>
                <td><Link className="font-bold hover:underline" href={`/ventas/${s.id}`}>{s.no}</Link><div className="note">{fdt(s.t)} · {fmt(s.total)}{sedes.length > 1 ? ` · ${s.branch || cfg.branch}` : ""}</div></td>
                <td>{c ? <Link className="hover:underline" href={`/clientes/${s.client}`}>{c.name}</Link> : <span className="note">Mostrador</span>}<div className="note">{c?.email}</div></td>
                <td>{s.mailStatus === "sent" ? <Chip tone="ok">Enviado</Chip> : s.mailStatus === "failed" ? <Chip tone="bad">Falló</Chip> : s.mailStatus === "skipped" ? <Chip tone="warn">Sin enviar</Chip> : <Chip tone="warn">Sin intento</Chip>}
                  <div className="note">{s.mailStatus === "sent" ? `${s.mailTo}${s.mailAt ? " · " + fdt(s.mailAt) : ""}` : s.mailError}</div></td>
                <td>{s.mailStatus !== "sent" && ready && <MailRow id={s.id} email={c?.email ?? ""} />}</td>
              </tr>); })}</tbody></table>
        )}
      </div>
    </>
  );
}
