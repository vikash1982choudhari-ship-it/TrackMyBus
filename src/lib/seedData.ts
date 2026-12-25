/** Generate an opaque, PII-free QR token string */
export function generateOpaqueQrToken(studentId: string): string {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  const rand = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  const suffix = studentId.slice(-4).toUpperCase().replace(/[^A-Z0-9]/g, 'X');
  return `TMB-${suffix}-${rand}`;
}

export function todayIsoDate(): string {
  const d = new Date();
  return d.toISOString().slice(0, 10);
}
