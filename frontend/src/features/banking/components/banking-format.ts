/** ₹1,18,000 for whole amounts and ₹5.90 when there are paise: bank lines must show the exact figure. */
const whole = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const exact = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function inr(value: string | number | null | undefined): string {
  const n = Number(value ?? 0);
  if (!Number.isFinite(n)) return whole.format(0);
  return Math.abs(n * 100 - Math.round(n) * 100) < 0.5 ? whole.format(Math.round(n)) : exact.format(n);
}
