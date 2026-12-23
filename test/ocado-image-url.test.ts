/**
 * Ocado product image address — offline tests.
 *
 * Live `productEntities` on ocado.com search pages carry `image` as an OBJECT
 * (`{ src, description, imageId, fopSrcset, bopSrcset }`), not the relative path
 * the mapping first assumed. Interpolating that object gave the literal address
 * `https://www.ocado.com[object Object]`. The shape below is trimmed from a
 * live search response; the ids are made up.
 *
 * No network, no credentials. Run: npx tsx test/ocado-image-url.test.ts
 */

import assert from 'node:assert';
import { normaliseEntity } from '../src/providers/ocado';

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

const SRC = 'https://www.ocado.com/images-v3/aaaaaaaa-0000-4000-8000-000000000001/bbbbbbbb-0000-4000-8000-000000000002/300x300.jpg';

const base = {
  productId: 'cccccccc-0000-4000-8000-000000000003',
  name: 'Example Dairy Semi Skimmed Milk',
  price: { current: { amount: 1.5 } },
  available: true,
};

(async () => {
  await check('an image object yields its src address', () => {
    const p = normaliseEntity({
      ...base,
      image: {
        src: SRC,
        description: 'Example Dairy Semi Skimmed Milk',
        imageId: 'bbbbbbbb-0000-4000-8000-000000000002',
        fopSrcset: `${SRC.replace('300x300.jpg', '100x100.webp')} 100w`,
        bopSrcset: `${SRC.replace('300x300.jpg', '150x150.webp')} 150w`,
      },
    });
    assert.strictEqual(p.image_url, SRC);
  });

  await check('a relative image path still gets the site address in front', () => {
    const p = normaliseEntity({ ...base, image: '/productImages/example.jpg' });
    assert.strictEqual(p.image_url, 'https://www.ocado.com/productImages/example.jpg');
  });

  await check('an image object with no usable src leaves the address undefined', () => {
    for (const image of [{}, { src: '' }, { src: 42 }, { src: null }, { description: 'x' }]) {
      const p = normaliseEntity({ ...base, image });
      assert.strictEqual(p.image_url, undefined, JSON.stringify(image));
    }
  });

  await check('the broken "[object Object]" address can never be produced', () => {
    for (const image of [{}, [], [{ src: SRC }], { nested: { src: SRC } }, true, 7]) {
      const p = normaliseEntity({ ...base, image });
      assert.ok(!String(p.image_url ?? '').includes('[object'), JSON.stringify(image));
    }
  });

  await check('no image leaves the address undefined', () => {
    assert.strictEqual(normaliseEntity(base).image_url, undefined);
    assert.strictEqual(normaliseEntity({ ...base, image: null }).image_url, undefined);
  });

  if (failures) {
    console.error(`\n${failures} failed`);
    process.exit(1);
  }
  console.log('\nall passed');
})();
