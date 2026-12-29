// EMVCo Merchant-Presented QR payload generator for Thai PromptPay (BOT standard).
// Works 100% offline with integer satang amounts.

const MAX_PROMPTPAY_SATANG = 999_999_999_999; // EMVCo Tag 54 max 13 chars ("9999999999.99")

function tlv(tag: string, value: string): string {
  if (value.length > 99) throw new RangeError(`TLV value too long for tag ${tag}`);
  return `${tag}${String(value.length).padStart(2, '0')}${value}`;
}

// CRC-16/CCITT-FALSE over UTF-8 bytes: poly 0x1021, init 0xFFFF, no reflection, no final XOR.
export function crc16Ccitt(data: string): string {
  const bytes = new TextEncoder().encode(data);
  let crc = 0xffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i]! << 8;
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
    }
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

function formatTarget(raw: string): { subTag: string; value: string } {
  const trimmed = raw.trim();
  if (!/^[0-9+\-\s]+$/.test(trimmed)) {
    throw new RangeError(`invalid PromptPay ID: "${raw}"`);
  }
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('0')) {
    return { subTag: '01', value: '0066' + digits.slice(1) };
  }
  if (digits.length === 11 && digits.startsWith('66')) {
    return { subTag: '01', value: '00' + digits };
  }
  if (digits.length === 13 && digits.startsWith('0066')) {
    return { subTag: '01', value: digits };
  }
  if (digits.length === 13) {
    return { subTag: '02', value: digits };
  }
  if (digits.length === 15) {
    return { subTag: '03', value: digits };
  }
  throw new RangeError(`invalid PromptPay ID: "${raw}"`);
}

export function buildPromptPayPayload(promptPayId: string, amountSatang?: number): string {
  const target = formatTarget(promptPayId);
  const merchantInfo = tlv('00', 'A000000677010111') + tlv(target.subTag, target.value);
  if (
    amountSatang !== undefined &&
    (!Number.isSafeInteger(amountSatang) || amountSatang < 0 || amountSatang > MAX_PROMPTPAY_SATANG)
  ) {
    throw new RangeError(`invalid amountSatang: ${amountSatang}`);
  }
  const hasAmount = amountSatang !== undefined && amountSatang > 0;

  let body = tlv('00', '01') + tlv('01', hasAmount ? '12' : '11') + tlv('29', merchantInfo) + tlv('53', '764');
  if (hasAmount) {
    const baht = Math.floor(amountSatang / 100);
    const st = amountSatang % 100;
    body += tlv('54', `${baht}.${String(st).padStart(2, '0')}`);
  }
  body += tlv('58', 'TH') + '6304';
  return body + crc16Ccitt(body);
}
