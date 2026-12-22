import {
  bigint,
  boolean,
  doublePrecision,
  index,
  uniqueIndex,
  integer,
  jsonb,
  pgTable,
  real,
  serial,
  text,
} from "drizzle-orm/pg-core";

/** Marca de tiempo en milisegundos desde 1970 (igual que la demo). */
const ms = (name: string) => bigint(name, { mode: "number" });

/** amount = parte del total de la venta; fee = recargo de esa forma de pago (Addi, Vanti, crédito…). */
/** `t`: cuándo entró ese dinero (pagos de saldos pendientes que llegan después de la venta). */
export type Payment = {
  method: string; amount: number; fee?: number; t?: number;
  /** Banco al que entró una transferencia. */ bank?: string;
  /** Referencia o nota del pago (nº de aprobación, comprobante de la transferencia…). */ ref?: string;
  /** Titular de la financiación (Addi, Vanti…) cuando no es la misma persona de la factura. */ holder?: Holder;
};
/** Persona a cuyo nombre está la financiación (Addi, Vanti) o el pago, si no es quien figura en la factura. */
export type Holder = { name: string; doc: string; rel: string; phone?: string };
export type SaleLine = {
  item: string;
  name: string;
  color: string;
  cond: string;
  serial: string;
  serial2?: string;
  batt?: number | null;
  qty: number;
  price: number;
  cost: number;
  warr: number;
  ret: number;
  /** Tienda aliada dueña del producto (si no es propio). */
  ally?: string;
  /** Línea del equipo: SIM física o eSIM. */
  sim?: string;
  /** Nombre de la tienda de donde se consiguió el producto (productos fuera de inventario). Solo uso interno. */
  supplier?: string;
  /** Obsequio: sale del inventario pero figura en $0 en la factura. `giftValue` = lo que valía. */
  gift?: boolean;
  giftValue?: number;
  /** Precio de lista del producto cuando se vendió más barato (el empleado bajó el precio en la caja). */
  listPrice?: number;
};
/** Revisión del equipo (qué funciona y qué no, bloqueos, región, garantía de Apple). */
export type Inspection = {
  checks: Record<string, "ok" | "falla">;
  icloud: "" | "libre" | "bloqueado"; carrier: "" | "libre" | "bloqueado";
  region: string; appleWarrEnd: number | null; originalParts: "" | "si" | "no"; notes: string;
  by: string; t: number;
};
/** Quien entregó el equipo en una retoma o compra (soporta el origen legítimo del equipo). */
export type Seller = {
  name: string; docType: string; doc: string; phone: string; address: string; declared: boolean; idCopy: boolean; by: string; t: number;
};
/** Solicitud pendiente sobre un producto: nada cambia hasta que la propietaria la apruebe. */
export type Approval = { kind: "alta" | "baja"; by: string; name: string; t: number; note?: string };
/** Equipo recibido como parte de pago de una venta. */
export type TradeIn = { item: string; name: string; serial: string; cond: string; amount: number };
export type OfficialCheck = {
  r: "clean" | "reported" | "blocked" | "locked";
  by: string;
  name: string;
  t: number;
};
export type ImeiCheck = { crc: OfficialCheck; apple: OfficialCheck };
export type HoldPay = {
  t: number;
  amount: number;
  method: string;
  by: string;
  no: string;
};
/** Obsequio entregado junto con el apartado (solo accesorios): ya se descontó del inventario al crear el apartado. */
export type HoldGift = { item: string; name: string; color: string; cond: string; qty: number; value: number; cost: number };
export type Hold = {
  client: string;
  reminded?: boolean;
  discNote?: string;
  abono: number;
  expires: number;
  t: number;
  by: string;
  no: string;
  pays: HoldPay[];
  gifts?: HoldGift[];
  /** Ids de todos los equipos de este mismo apartado (incluido este). Si falta, es un apartado viejo de un solo equipo. */
  items?: string[];
  /** Precio combinado de todos los equipos del apartado, fijado al crearlo. Si falta, es un apartado viejo de un solo equipo (se usa el precio del equipo). */
  total?: number;
};

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  name: text("name").notNull(),
  legal: text("legal").notNull().default(""),
  nit: text("nit").notNull().default(""),
  address: text("address").notNull().default(""),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull().default(""),
  footer: text("footer").notNull().default(""),
  brand: text("brand").notNull().default("#1F2937"),
  logo: text("logo").notNull().default(""),
  branch: text("branch").notNull().default("Tienda principal"),
  warr: jsonb("warr").$type<Record<string, number>>().notNull(),
  maxDisc: integer("max_disc").notNull().default(5),
  minMargin: integer("min_margin").notNull().default(12),
  trm: integer("trm").notNull().default(4000),
  agedDays: integer("aged_days").notNull().default(45),
  holdDays: integer("hold_days").notNull().default(5),
  apartadoMinPct: integer("apartado_min_pct").notNull().default(20),
  /** Celular del dueño (solo números, con indicativo) para enviarle alertas por WhatsApp. */
  ownerPhone: text("owner_phone").notNull().default(""),
  city: text("city").notNull().default(""),
  whatsapp: text("whatsapp").notNull().default(""),
  web: text("web").notNull().default(""),
  instagram: text("instagram").notNull().default(""),
  /** Régimen o responsabilidad tributaria que se imprime bajo el NIT (p. ej. «No responsable de IVA»). */
  taxNote: text("tax_note").notNull().default(""),
  /** Texto legal opcional del comprobante (resolución de facturación, etc.). */
  legalNote: text("legal_note").notNull().default(""),
  /** Datos propios de cada sede para el comprobante (dirección, ciudad, teléfono, WhatsApp); vacío = los del negocio. */
  branchInfo: jsonb("branch_info").$type<Record<string, { address?: string; city?: string; phone?: string; whatsapp?: string; /** Prefijo propio de factura; con él la sede lleva su propio consecutivo. */ prefix?: string }>>().notNull().default({}),
  invPrefix: text("inv_prefix").notNull().default("FV-"),
  invTitle: text("inv_title").notNull().default("Comprobante de venta"),
  /** Condiciones de garantía del comprobante; vacío = texto por defecto. */
  warrTerms: jsonb("warr_terms").$type<string[]>().notNull().default([]),
  /** Formas de pago habilitadas en caja; vacío = todas. */
  methods: jsonb("methods").$type<string[]>().notNull().default([]),
  /** Bancos o cuentas a los que entran las transferencias (se elige al cobrar). */
  banks: jsonb("banks").$type<string[]>().notNull().default(["Banco Importech", "Banco Andrés"]),
  showSignatures: boolean("show_signatures").notNull().default(true),
  /** Enviar el comprobante por correo al cliente apenas se registra la venta (si hay correo y el servicio de correo está configurado). */
  autoSend: boolean("auto_send").notNull().default(true),
  /** Porcentaje por condición para cotizar retomas (vacío = valores por defecto). */
  tradeRates: jsonb("trade_rates").$type<Record<string, number>>().notNull().default({}),
  /** Descuentos por defecto (vacío = los de fábrica). */
  tradeDeds: jsonb("trade_deds").$type<{ key: string; label: string; pct: number }[]>().notNull().default([]),
  /** Mensaje de WhatsApp para enviar el comprobante: {nombre}, {negocio}, {comprobante}, {total}. */
  waReceipt: text("wa_receipt").notNull().default(""),
  /** Categorías propias y orden/visibilidad de las de fábrica (vacío = las de fábrica). */
  categories: jsonb("categories").$type<{ name: string; kind: string; sku: string; active: boolean }[]>().notNull().default([]),
  /** Sedes del negocio (vacío = solo la sede principal de `branch`). */
  branches: jsonb("branches").$type<string[]>().notNull().default([]),
  /** Recargo % por forma de pago. */
  surcharges: jsonb("surcharges").$type<Record<string, number>>().notNull().default({ Addi: 12, Vanti: 6, "Tarjeta crédito": 7 }),
});

export const roles = pgTable("roles", {
  key: text("key").primaryKey(),
  name: text("name").notNull(),
  locked: boolean("locked").notNull().default(false),
  perms: jsonb("perms").$type<string[]>().notNull(),
});

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().default(""),
  role: text("role").notNull().references(() => roles.key),
  active: boolean("active").notNull().default(true),
  /** Usuario para entrar (minúsculas, único). */
  username: text("username").notNull().default(""),
  /** Hash bcrypt de la contraseña (antes era el PIN; el nombre de la columna se conserva). */
  pinHash: text("pin_hash").notNull(),
  /** Debe cambiar la contraseña antes de usar el sistema (contraseña temporal o PIN antiguo). */
  mustChange: boolean("must_change").notNull().default(false),
  failed: integer("failed").notNull().default(0),
  lockedUntil: ms("locked_until").notNull().default(0),
  /** Sube al cambiar el PIN o desactivar: invalida las sesiones abiertas. */
  sessionV: integer("session_v").notNull().default(0),
  /** Sede a la que pertenece (vacío = todas / sin sede fija). */
  branch: text("branch").notNull().default(""),
  createdAt: ms("created_at").notNull(),
}, (t) => [uniqueIndex("users_username").on(t.username)]);

export const clients = pgTable("clients", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  email: text("email").notNull().default(""),
  doc: text("doc").notNull().default(""),
  /** Dirección del cliente (aparece en el comprobante). */
  address: text("address").notNull().default(""),
  notes: text("notes").notNull().default(""),
  /** El cliente pidió no recibir comprobantes por correo. */
  noMail: boolean("no_mail").notNull().default(false),
});

export const items = pgTable("items", {
  id: text("id").primaryKey(),
  sku: text("sku").notNull(),
  cat: text("cat").notNull(),
  name: text("name").notNull(),
  spec: text("spec").notNull().default(""),
  color: text("color").notNull().default(""),
  cond: text("cond").notNull().default("Nuevo"),
  serial: text("serial").notNull().default(""),
  /** Segundo IMEI (equipos con doble SIM / eSIM). */
  serial2: text("serial2").notNull().default(""),
  qty: integer("qty").notNull().default(1),
  cost: integer("cost").notNull().default(0),
  price: integer("price").notNull().default(0),
  warr: integer("warr").notNull().default(12),
  branch: text("branch").notNull().default(""),
  status: text("status").notNull().default("En vitrina"),
  acq: ms("acq").notNull(),
  src: text("src").notNull().default(""),
  batt: integer("batt"),
  notes: text("notes").notNull().default(""),
  repairs: integer("repairs").notNull().default(0),
  min: integer("min").notNull().default(0),
  track: text("track").notNull().default("unit"),
  /** Tienda aliada que entregó el producto; vacío = propio. */
  ally: text("ally").notNull().default(""),
  imeiCheck: jsonb("imei_check").$type<ImeiCheck | null>(),
  hold: jsonb("hold").$type<Hold | null>(),
  /** Pendiente de aprobación de la propietaria: «alta» (producto nuevo, no se vende) o «baja» (pidieron eliminarlo). */
  approval: jsonb("approval").$type<Approval | null>(),
  /** SIM física o eSIM (vacío = no se anotó). */
  sim: text("sim").notNull().default(""),
  inspection: jsonb("inspection").$type<Inspection | null>(),
  seller: jsonb("seller").$type<Seller | null>(),
}, (t) => [index("items_branch_status").on(t.branch, t.status)]);

export const itemEvents = pgTable("item_events", {
  id: serial("id").primaryKey(),
  itemId: text("item_id").notNull().references(() => items.id, { onDelete: "cascade" }),
  t: ms("t").notNull(),
  title: text("title").notNull(),
  detail: text("detail").notNull().default(""),
  tone: text("tone").notNull().default(""),
  by: text("by").notNull().default(""),
});

export const sales = pgTable("sales", {
  id: text("id").primaryKey(),
  no: text("no").notNull(),
  t: ms("t").notNull(),
  client: text("client"),
  /** Sede donde se vendió (la del equipo vendido o la principal). */
  branch: text("branch").notNull().default(""),
  by: text("by").notNull(),
  method: text("method").notNull().default(""),
  mode: text("mode").notNull().default("contado"),
  payments: jsonb("payments").$type<Payment[]>().notNull(),
  lines: jsonb("lines").$type<SaleLine[]>().notNull(),
  /** Descuento en % con decimales (un descuento en pesos rara vez da un % entero). */
  disc: doublePrecision("disc").notNull().default(0),
  total: integer("total").notNull(),
  prepaid: integer("prepaid").notNull().default(0),
  /** Saldo que quedó sin cobrar al registrar la venta (datos incompletos o ventas viejas). */
  pending: integer("pending").notNull().default(0),
  notes: text("notes").notNull().default(""),
  discReason: text("disc_reason").notNull().default(""),
  cash: jsonb("cash").$type<{ given: number; change: number } | null>(),
  holdPays: jsonb("hold_pays").$type<{ t: number; amount: number; method: string; no: string }[] | null>(),
  /** Recargos cobrados por la forma de pago (no es venta de productos). */
  surcharge: integer("surcharge").notNull().default(0),
  /** Equipos recibidos como parte de pago. */
  tradeins: jsonb("tradeins").$type<TradeIn[]>().notNull().default([]),
  /** Origen de una venta importada (nombre del archivo); vacío = registrada en el sistema. */
  source: text("source").notNull().default(""),
  /** Llave para no importar dos veces la misma venta. */
  extKey: text("ext_key").notNull().default(""),
  /** Envío del comprobante por correo: '' sin intentar · sent · failed · skipped (cliente sin correo o sin autorización). */
  mailStatus: text("mail_status").notNull().default(""),
  mailTo: text("mail_to").notNull().default(""),
  mailAt: ms("mail_at"),
  mailTries: integer("mail_tries").notNull().default(0),
  mailError: text("mail_error").notNull().default(""),
}, (t) => [index("sales_ext_key").on(t.extKey), index("sales_t").on(t.t), index("sales_branch_t").on(t.branch, t.t)]);

export const orders = pgTable("orders", {
  id: text("id").primaryKey(),
  item: text("item"),
  job: text("job").notNull(),
  st: text("st").notNull(),
  cost: integer("cost").notNull().default(0),
  tech: text("tech").notNull().default(""),
  prev: text("prev").notNull().default("En vitrina"),
  t: ms("t").notNull(),
  /** Cuándo entró a la etapa actual (para ver cuántos días lleva ahí). */
  stT: ms("st_t").notNull().default(0),
  /** Notas del técnico (diagnóstico, repuesto pedido…). */
  notes: text("notes").notNull().default(""),
  /** Ticket de un cliente (equipo que no es del inventario): cliente, descripción del equipo y serial. */
  client: text("client"),
  device: text("device").notNull().default(""),
  serial: text("serial").notNull().default(""),
  /** Lo que se le cobra al cliente por el trabajo principal (tickets de clientes). */
  price: integer("price").notNull().default(0),
  /** Reparaciones adicionales del mismo ticket: costo interno (repuestos) y cobro al cliente. */
  extras: jsonb("extras").$type<{ job: string; cost: number; price: number }[]>().notNull().default([]),
  /** Técnico y lo que se le paga por este ticket (queda en su cartera al entregar). */
  techId: text("tech_id").notNull().default(""),
  techFee: integer("tech_fee").notNull().default(0),
  /** Vacío = abierta en el tablero; «entregada» o «cancelada» = en el historial. */
  outcome: text("outcome").notNull().default(""),
  doneT: ms("done_t").notNull().default(0),
});

/** Técnicos del taller: se les paga por reparación y su cartera dice cuánto se les debe. */
export const technicians = pgTable("technicians", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  phone: text("phone").notNull().default(""),
  active: boolean("active").notNull().default(true),
  t: ms("t").notNull(),
});
export const techMoves = pgTable("tech_moves", {
  id: serial("id").primaryKey(),
  tech: text("tech").notNull().references(() => technicians.id),
  t: ms("t").notNull(),
  kind: text("kind").notNull(), // deuda (reparación entregada) | pago
  amount: integer("amount").notNull(),
  ref: text("ref").notNull().default(""),
  detail: text("detail").notNull().default(""),
  method: text("method").notNull().default(""),
  by: text("by").notNull().default(""),
  voided: boolean("voided").notNull().default(false),
});

export const purchases = pgTable("purchases", {
  id: text("id").primaryKey(),
  sup: text("sup").notNull(),
  desc: text("desc").notNull().default(""),
  qty: integer("qty").notNull(),
  usd: integer("usd").notNull(),
  trm: integer("trm").notNull(),
  /** % del valor FOB (puede tener decimales). */
  freight: real("freight").notNull().default(0),
  arancel: real("arancel").notNull().default(0),
  iva: integer("iva").notNull().default(19),
  st: text("st").notNull(),
  t: ms("t").notNull(),
});

export const claims = pgTable("claims", {
  id: text("id").primaryKey(),
  sale: text("sale").notNull(),
  line: integer("line").notNull().default(0),
  t: ms("t").notNull(),
  note: text("note").notNull().default(""),
  status: text("status").notNull().default("Abierto"),
  resolution: text("resolution").notNull().default(""),
});

export const feed = pgTable("feed", {
  id: serial("id").primaryKey(),
  t: ms("t").notNull(),
  type: text("type").notNull(),
  ic: text("ic").notNull().default(""),
  x: text("x").notNull(),
  by: text("by").notNull().default("Sistema"),
});

export const counters = pgTable("counters", {
  key: text("key").primaryKey(),
  value: integer("value").notNull().default(0),
});

export const autos = pgTable("autos", {
  key: text("key").primaryKey(),
  enabled: boolean("enabled").notNull().default(true),
});

/** IMEI que una consulta oficial marcó como reportados: se bloquean solos en el futuro. */
export const imeiBlocklist = pgTable("imei_blocklist", {
  imei: text("imei").primaryKey(),
  reason: text("reason").notNull(),
  t: ms("t").notNull(),
  by: text("by").notNull().default(""),
});

export const holdHistory = pgTable("hold_history", {
  id: serial("id").primaryKey(),
  t: ms("t").notNull(),
  item: text("item").notNull(),
  client: text("client").notNull().default(""),
  abono: integer("abono").notNull().default(0),
  outcome: text("outcome").notNull(),
});

/** Modelo según el TAC (8 primeros dígitos del IMEI). Se aprende al ingresar equipos o se importa desde un CSV. */
export const tacModels = pgTable("tac_models", {
  tac: text("tac").primaryKey(),
  name: text("name").notNull(),
  t: ms("t").notNull(),
  by: text("by").notNull().default(""),
});

/** Tiendas aliadas: entregan productos y se les paga lo acordado (costo). */
export const allies = pgTable("allies", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  contact: text("contact").notNull().default(""),
  phone: text("phone").notNull().default(""),
  doc: text("doc").notNull().default(""),
  /** consignacion = se le paga cuando se vende; compra = se le debe desde que se recibe. */
  mode: text("mode").notNull().default("consignacion"),
  notes: text("notes").notNull().default(""),
  active: boolean("active").notNull().default(true),
  t: ms("t").notNull(),
  /** Plazo de pago en días (0 = de contado). Lo que pase de ese plazo sale como vencido en la cartera. */
  terms: integer("terms").notNull().default(0),
  /** Banco y cuenta de la aliada para transferirle (ej. Bancolombia ahorros 123…). */
  bank: text("bank").notNull().default(""),
  /** Fecha acordada para pagarle (se escoge en el calendario). Pasada esa fecha, el saldo sale vencido. */
  due: ms("due"),
});

/** Cuenta corriente con cada aliada: deudas (positivas o negativas por devoluciones) y pagos. */
export const allyMoves = pgTable("ally_moves", {
  id: serial("id").primaryKey(),
  ally: text("ally").notNull().references(() => allies.id),
  t: ms("t").notNull(),
  kind: text("kind").notNull(), // deuda | pago (abono o anticipo)
  amount: integer("amount").notNull(),
  ref: text("ref").notNull().default(""),
  detail: text("detail").notNull().default(""),
  by: text("by").notNull().default(""),
  /** Pagos: forma de pago (efectivo, transferencia, Nequi…). */
  method: text("method").notNull().default(""),
  /** Pagos: número del comprobante de egreso (CE-0001). */
  no: text("no").notNull().default(""),
  /** Pago anulado (queda en la historia pero no cuenta). */
  voided: boolean("voided").notNull().default(false),
}, (t) => [index("ally_moves_ally").on(t.ally)]);

/** Gastos, retiros e ingresos de caja que no son ventas (el día se cuadra con ellos). */
export const cashMoves = pgTable("cash_moves", {
  id: serial("id").primaryKey(),
  t: ms("t").notNull(),
  kind: text("kind").notNull(), // gasto | retiro | ingreso
  method: text("method").notNull().default("Efectivo"),
  amount: integer("amount").notNull(),
  concept: text("concept").notNull().default(""),
  by: text("by").notNull().default(""),
  voided: boolean("voided").notNull().default(false),
  /** Sede de la caja (vacío = sede principal). */
  branch: text("branch").notNull().default(""),
}, (t) => [index("cash_moves_t").on(t.t)]);

/** Cierre de caja de un día: lo que debía haber en efectivo contra lo que se contó. */
export const cashCloses = pgTable("cash_closes", {
  id: serial("id").primaryKey(),
  day: text("day").notNull(),
  t: ms("t").notNull(),
  by: text("by").notNull().default(""),
  expected: integer("expected").notNull(),
  counted: integer("counted").notNull(),
  notes: text("notes").notNull().default(""),
  /** Sede de la caja cerrada (vacío = sede principal). */
  branch: text("branch").notNull().default(""),
}, (t) => [index("cash_closes_day").on(t.day)]);
