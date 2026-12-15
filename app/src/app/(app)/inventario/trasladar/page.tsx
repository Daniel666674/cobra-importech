import Link from "next/link";
import { getDb } from "@/db";
import { settings } from "@/db/schema";
import { PageHeader } from "@/components/ui";
import { requireMe } from "@/server/session";
import { MoveMany } from "./move-many";

export const dynamic = "force-dynamic";

/** Traslada muchos productos de una sede a otra de una vez (escaneando o pegando IMEI/seriales). */
export default async function Trasladar() {
  const me = await requireMe("inv_edit");
  const db = await getDb();
  const [cfg] = await db.select().from(settings).limit(1);
  const sedes = [cfg.branch, ...(cfg.branches ?? [])];
  return (
    <>
      <Link href="/inventario" className="note hover:underline">← Inventario</Link>
      <PageHeader title="Trasladar varios productos" subtitle="Surte una sede nueva o reparte el inventario entre tiendas" />
      <MoveMany sedes={sedes} defaultSede={sedes.find((s) => s !== me.branch) ?? sedes[0]} />
    </>
  );
}
