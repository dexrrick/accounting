// Preserve the decimal quote (including scientific notation) until cent rounding.
function decimal(value: number) {
  const [mantissa, exponent] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const scale = fraction.length - Number(exponent ?? 0);
  return {
    units: BigInt(whole + fraction) * 10n ** BigInt(Math.max(0, -scale)),
    divisor: 10n ** BigInt(Math.max(0, scale))
  };
}

function translate(amount: ReturnType<typeof decimal>, rate: number) {
  const quote = decimal(rate);
  const numerator = amount.units * quote.units * 100n;
  const denominator = amount.divisor * quote.divisor;
  const rounded = ((numerator < 0n ? -numerator : numerator) + denominator / 2n) / denominator;
  return numerator < 0n ? -rounded : rounded;
}

export function translateEquity(purchase: number, buyRate: number, sale?: number, sellRate?: number) {
  const cost = decimal(purchase);
  const initial = translate(cost, buyRate);
  if (sale == null || sellRate == null) {
    return { initial, proceeds: 0n, stock: 0n, fx: 0n };
  }
  const sold = decimal(sale);
  const proceeds = translate(sold, sellRate);
  const stock = translate({
    units: sold.units * cost.divisor - cost.units * sold.divisor,
    divisor: sold.divisor * cost.divisor
  }, sellRate);
  return { initial, proceeds, stock, fx: proceeds - initial - stock };
}
