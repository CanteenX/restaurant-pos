const inr = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const paisePerRupee = BigInt(100);

export const moneyUnavailable = 'Amount unavailable';

// Money arrives from the API as integer paise. Anything else is shown as unavailable, never guessed.
export function formatInr(amountPaise: unknown) {
  if (typeof amountPaise !== 'number' || !Number.isSafeInteger(amountPaise)) return moneyUnavailable;
  const paise = BigInt(Math.abs(amountPaise));
  const remainder = (paise % paisePerRupee).toString().padStart(2, '0');
  const text = inr.formatToParts(paise / paisePerRupee).map(({ type, value }) => type === 'fraction' ? remainder : value).join('');
  return amountPaise < 0 ? '-' + text : text;
}
