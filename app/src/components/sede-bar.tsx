import Link from "next/link";

/** Selector de sede para las listas (Por cobrar, Garantías, Apartados, Inicio…). No se muestra con una sola sede. */
export function SedeBar({ path, sede, sedes }: { path: string; sede: string; sedes: string[] }) {
  if (sedes.length < 2) return null;
  return (
    <div className="mb-3 flex flex-wrap items-center gap-1.5" aria-label="Sede">
      <span className="note">📍 Sede:</span>
      {sedes.map((b) => <Link key={b} href={`${path}?sede=${encodeURIComponent(b)}`} className={`btn sm ${sede === b ? "primary" : ""}`}>{b}</Link>)}
      <Link href={`${path}?sede=todas`} className={`btn sm ${!sede ? "primary" : ""}`}>Todas</Link>
    </div>
  );
}
