
/**
 * NightGuard repair fixture.
 *
 * This function intentionally contains a bug so NightGuard
 * can detect it, investigate it, and propose a repair.
 */

export function calculateDiscount(
  price: number,
  discountPercent: number
): number {
  // Intentional bug: returns the discount amount instead
  // of the final price after applying the discount.
  return price * (discountPercent / 100);
}
