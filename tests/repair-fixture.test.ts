
import test from "node:test";
import assert from "node:assert/strict";

import { calculateDiscount } from "../src/repair-fixture.js";

test("calculateDiscount returns the final discounted price", () => {
  const result = calculateDiscount(100, 10);

  assert.equal(result, 90);
});
