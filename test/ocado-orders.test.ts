/**
 * Ocado order history over REST v6 — offline tests.
 *
 * Shapes follow the fields the provider reads from /api/order/v6/orders and
 * /api/order/v6/orders/{id}; every id and amount here is made up.
 *
 * No network, no credentials. Run: npx tsx test/ocado-orders.test.ts
 */

import assert from 'node:assert';
import { OcadoProvider } from '../src/providers/ocado';

let failures = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
  } catch (err: any) {
    failures++;
    console.error(`  ✗ ${name}\n    ${err.message}`);
  }
}

const LIST = '/api/order/v6/orders';

/** Provider whose HTTP client answers from `routes`; an Error value rejects. */
function providerWith(routes: Record<string, unknown>): OcadoProvider {
  const provider = new OcadoProvider();
  (provider as any).client = {
    get: async (url: string) => {
      if (!(url in routes)) throw new Error(`unexpected request: ${url}`);
      if (routes[url] instanceof Error) throw routes[url];
      return { data: routes[url] };
    },
  };
  return provider;
}

const summary = {
  orderId: '1001',
  status: 'DELIVERED',
  slotId: 'slot-1',
  orderTotals: { totalPrice: { amount: '42.50' } },
  dates: { deliveryStartDate: '2026-12-01T10:00:00Z', deliveryEndDate: '2026-12-01T11:00:00Z' },
};
const list = { result: ['1001'], entities: { order: { '1001': summary } } };
const detail = (products: unknown[]) => ({
  entities: { order: { '1001': { ...summary, groupedProducts: { products } } } },
});

(async () => {
  await check('maps an order with its delivery window and line items', async () => {
    const [order] = await providerWith({
      [LIST]: list,
      [`${LIST}/1001`]: detail([
        {
          productId: 'p1',
          name: 'Example Milk',
          quantity: 2,
          prices: { pricePerItem: { amount: '1.50' }, offered: { amount: '3.00' } },
        },
      ]),
    }).getOrders();
    assert.strictEqual(order.order_id, '1001');
    assert.strictEqual(order.status, 'DELIVERED');
    assert.strictEqual(order.total, 42.5);
    assert.strictEqual(order.delivery_slot?.date, '2026-12-01');
    assert.deepStrictEqual(order.items, [
      { item_id: 'p1', product_uid: 'p1', name: 'Example Milk', quantity: 2, unit_price: 1.5, total_price: 3 },
    ]);
  });

  await check('missing prices stay unknown instead of becoming £0', async () => {
    const bare = { ...summary, orderTotals: undefined };
    const [order] = await providerWith({
      [LIST]: { result: ['1001'], entities: { order: { '1001': bare } } },
      [`${LIST}/1001`]: {
        entities: { order: { '1001': { ...bare, groupedProducts: { products: [{ productId: 'p1', name: 'X', quantity: 1 }] } } } },
      },
    }).getOrders();
    assert.strictEqual(order.total, null);
    assert.strictEqual(order.items[0].unit_price, null);
    assert.strictEqual(order.items[0].total_price, null);
  });

  await check('a line total is never reported as the unit price', async () => {
    const [order] = await providerWith({
      [LIST]: list,
      [`${LIST}/1001`]: detail([{ productId: 'p1', name: 'X', quantity: 3, prices: { offered: { amount: '9.00' } } }]),
    }).getOrders();
    assert.strictEqual(order.items[0].unit_price, null);
    assert.strictEqual(order.items[0].total_price, 9);
  });

  await check('a failed detail request still returns the order summary', async () => {
    const [order] = await providerWith({ [LIST]: list, [`${LIST}/1001`]: new Error('HTTP 500') }).getOrders();
    assert.strictEqual(order.total, 42.5);
    assert.deepStrictEqual(order.items, []);
  });

  await check('an account with no orders is an empty list', async () => {
    assert.deepStrictEqual(await providerWith({ [LIST]: { result: [], entities: {} } }).getOrders(), []);
  });

  await check('an unrecognised payload is an error, not an empty history', async () => {
    for (const payload of [{}, null, '<html>sign in</html>', { errors: [{ message: 'FieldUndefined' }] }]) {
      await assert.rejects(providerWith({ [LIST]: payload }).getOrders(), /unrecognised order history/i);
    }
  });

  if (failures) {
    console.error(`\n${failures} failed`);
    process.exit(1);
  }
  console.log('\nall passed');
})();
