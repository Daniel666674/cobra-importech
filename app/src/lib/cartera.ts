/** Formas de pago comunes en Colombia para pagarle a una tienda aliada. */
export const PAY_METHODS = ["Transferencia Bancolombia", "Transferencia Davivienda", "Transferencia otro banco", "Nequi", "Daviplata", "Efectivo", "Consignación bancaria", "Cheque", "Cruce de cuentas", "Descuento"] as const;
/** Formas que reducen lo que se le debe a la tienda sin que salga dinero de la caja (cruce de cuentas, descuento del proveedor). */
export const NON_CASH_METHODS: readonly string[] = ["Cruce de cuentas", "Descuento"];
