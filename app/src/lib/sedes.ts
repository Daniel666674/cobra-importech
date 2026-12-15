/** Utilidades de sedes (negocio con varias tiendas). Una fila sin sede pertenece a la sede principal. */
export type BranchInfo = { address?: string; city?: string; phone?: string; whatsapp?: string };

export const inBranch = (rowBranch: string | null | undefined, want: string, main: string) => (rowBranch || main) === want;

/** Datos del negocio para el comprobante de una sede: lo que la sede tenga propio reemplaza lo general. */
export function cfgForBranch<T extends { address: string; city: string; phone: string; whatsapp: string; branch: string; branchInfo?: Record<string, BranchInfo> | null }>(cfg: T, branch?: string | null): T {
  const b = branch || cfg.branch;
  const i = cfg.branchInfo?.[b];
  if (!i) return cfg;
  return { ...cfg, address: i.address || cfg.address, city: i.city || cfg.city, phone: i.phone || cfg.phone, whatsapp: i.whatsapp || cfg.whatsapp };
}
