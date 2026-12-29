// All amounts are integer satang. See POS_DESIGN.md §3.1.

export interface Rates {
  service_charge_rate_bp: number;
  vat_rate_bp: number;
}

export interface LineInput {
  qty: number;
  unit_price_satang: number;
  modifiers: { price_delta_satang: number }[];
}

export interface OrderTotals {
  subtotal_satang: number;
  discount_satang: number;
  service_charge_satang: number;
  vat_satang: number;
  total_satang: number;
}

// Round-half-up integer division, exact via BigInt (no float intermediate or MAX_SAFE_INTEGER overflow).
export function roundDiv(n: number, d: number): number {
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || n < 0 || d <= 0) {
    throw new RangeError(`roundDiv(${n}, ${d})`);
  }
  const bn = BigInt(n);
  const bd = BigInt(d);
  const res = Number((2n * bn + bd) / (2n * bd));
  if (!Number.isSafeInteger(res)) throw new RangeError(`roundDiv overflow(${n}, ${d})`);
  return res;
}

export function lineTotal(line: LineInput): number {
  if (!Number.isSafeInteger(line.qty) || line.qty < 0) {
    throw new RangeError(`invalid qty: ${line.qty}`);
  }
  if (!Number.isSafeInteger(line.unit_price_satang) || line.unit_price_satang < 0) {
    throw new RangeError(`invalid unit_price_satang: ${line.unit_price_satang}`);
  }
  let unit = line.unit_price_satang;
  for (const m of line.modifiers) {
    if (!Number.isSafeInteger(m.price_delta_satang) || m.price_delta_satang < 0) {
      throw new RangeError(`invalid price_delta_satang: ${m.price_delta_satang}`);
    }
    unit += m.price_delta_satang;
    if (!Number.isSafeInteger(unit)) throw new RangeError('line unit overflow');
  }
  const total = line.qty * unit;
  if (!Number.isSafeInteger(total)) throw new RangeError('line total overflow');
  return total;
}

export function resolvePercentDiscount(subtotal_satang: number, value_bp: number): number {
  if (!Number.isSafeInteger(subtotal_satang) || subtotal_satang < 0) {
    throw new RangeError(`invalid subtotal_satang: ${subtotal_satang}`);
  }
  if (!Number.isSafeInteger(value_bp) || value_bp < 0 || value_bp > 10000) {
    throw new RangeError(`invalid value_bp: ${value_bp}`);
  }
  const res = Number((2n * BigInt(subtotal_satang) * BigInt(value_bp) + 10000n) / 20000n);
  if (!Number.isSafeInteger(res)) throw new RangeError('discount overflow');
  return res;
}

// Prices are VAT-inclusive: VAT is carved out of the total, never added on top.
export function computeTotals(lines: LineInput[], discount_satang: number, rates: Rates): OrderTotals {
  if (
    !Number.isSafeInteger(rates.service_charge_rate_bp) ||
    rates.service_charge_rate_bp < 0 ||
    rates.service_charge_rate_bp > 10000
  ) {
    throw new RangeError(`invalid service_charge_rate_bp: ${rates.service_charge_rate_bp}`);
  }
  if (!Number.isSafeInteger(rates.vat_rate_bp) || rates.vat_rate_bp < 0 || rates.vat_rate_bp > 10000) {
    throw new RangeError(`invalid vat_rate_bp: ${rates.vat_rate_bp}`);
  }
  let subtotal_satang = 0;
  for (const l of lines) {
    subtotal_satang += lineTotal(l);
    if (!Number.isSafeInteger(subtotal_satang)) throw new RangeError('subtotal overflow');
  }
  if (!Number.isSafeInteger(discount_satang) || discount_satang < 0 || discount_satang > subtotal_satang) {
    throw new RangeError(`discount ${discount_satang} out of range for subtotal ${subtotal_satang}`);
  }
  const net = subtotal_satang - discount_satang;
  const scBig = (2n * BigInt(net) * BigInt(rates.service_charge_rate_bp) + 10000n) / 20000n;
  const service_charge_satang = Number(scBig);
  const total_satang = net + service_charge_satang;
  if (!Number.isSafeInteger(service_charge_satang) || !Number.isSafeInteger(total_satang)) {
    throw new RangeError('total overflow');
  }
  const preVatBig =
    (2n * BigInt(total_satang) * 10000n + BigInt(10000 + rates.vat_rate_bp)) / (2n * BigInt(10000 + rates.vat_rate_bp));
  const vat_satang = total_satang - Number(preVatBig);
  return { subtotal_satang, discount_satang, service_charge_satang, vat_satang, total_satang };
}

export function formatBaht(satang: number): string {
  const sign = satang < 0 ? '-' : '';
  const abs = Math.abs(satang);
  const baht = Math.floor(abs / 100).toLocaleString('en-US');
  const st = abs % 100;
  return st === 0 ? `${sign}${baht}` : `${sign}${baht}.${String(st).padStart(2, '0')}`;
}
