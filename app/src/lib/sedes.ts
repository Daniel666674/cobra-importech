/** Utilidades de sedes (negocio con varias tiendas). Una fila sin sede pertenece a la sede principal. */
export type BranchInfo = { address?: string; city?: string; phone?: string; whatsapp?: string; prefix?: string };

/** Consecutivo de facturas de una sede: con prefijo propio lleva su contador; sin él usa el general. */
export const invoiceSeq = (cfg: { invPrefix?: string | null; branchInfo?: Record<string, BranchInfo> | null }, branch: string) => {
  const p = cfg.branchInfo?.[branch]?.prefix;
  return p ? { key: `invoice:${branch}`, prefix: p } : { key: "invoice", prefix: cfg.invPrefix ?? "FV-" };
};

export const inBranch = (rowBranch: string | null | undefined, want: string, main: string) => (rowBranch || main) === want;

/** Datos del negocio para el comprobante de una sede: lo que la sede tenga propio reemplaza lo general. */
export function cfgForBranch<T extends { address: string; city: string; phone: string; whatsapp: string; branch: string; branchInfo?: Record<string, BranchInfo> | null }>(cfg: T, branch?: string | null): T {
  const b = branch || cfg.branch;
  const i = cfg.branchInfo?.[b];
  if (!i) return cfg;
  return { ...cfg, address: i.address || cfg.address, city: i.city || cfg.city, phone: i.phone || cfg.phone, whatsapp: i.whatsapp || cfg.whatsapp };
}

/** Sede que se está viendo en una pantalla: la pedida (`?sede=`), «todas» (vacío) o, por defecto, la del usuario (los dueños sin sede ven todas). */
export function sedeScope(asked: string | undefined, mine: string | undefined, all: string[]): string {
  if (asked === "todas") return "";
  if (asked && all.includes(asked)) return asked;
  return mine && all.includes(mine) ? mine : "";
}
