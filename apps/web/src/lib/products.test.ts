// The Shopify link import of the product shelf: the JSON link of a product page, and what the shelf takes from its body.
import { expect, test } from 'vitest';
import { isProductType } from './product-types';
import { MAX_PRODUCT_NAME, shopifyJsonUrl, shopifyProduct } from './products';

test('a product page link gives its public JSON link, a collection prefix, query and hash dropped; any other link gives null', () => {
  expect(shopifyJsonUrl('https://shop.example.com/products/native-tee')).toBe('https://shop.example.com/products/native-tee.json');
  expect(shopifyJsonUrl('  https://shop.example.com/collections/t-shirt/products/native-tee?variant=123#reviews ')).toBe('https://shop.example.com/products/native-tee.json');
  expect(shopifyJsonUrl('https://shop.example.com/products/native-tee/')).toBe('https://shop.example.com/products/native-tee.json');
  expect(shopifyJsonUrl('https://shop.example.com/products/native-tee.json')).toBe('https://shop.example.com/products/native-tee.json');
  for (const bad of ['http://shop.example.com/products/native-tee', 'https://shop.example.com/collections/t-shirt', 'https://shop.example.com/products/', 'native-tee', '', 'javascript:alert(1)//products/x']) expect([bad, shopifyJsonUrl(bad)]).toEqual([bad, null]);
});

test('the body gives the title, up to four https photos asked 1600 px wide, and a type from product_type, then the title', () => {
  const images = ['a', 'b', 'c', 'd', 'e'].map((n) => ({ src: `https://cdn.shopify.com/s/files/1/${n}.jpg?v=1` }));
  expect(shopifyProduct({ product: { title: ' We Walk On Native Land Tee ', product_type: 'Hoodie', images: [{ src: 'http://insecure/x.jpg' }, ...images] } })).toEqual({
    name: 'We Walk On Native Land Tee',
    images: ['a', 'b', 'c', 'd'].map((n) => `https://cdn.shopify.com/s/files/1/${n}.jpg?v=1&width=1600`),
    productType: 'hoodie',
  });
  expect(shopifyProduct({ product: { title: 'Pumpkin Mug 11oz', product_type: '', images: [] } })).toMatchObject({ images: [], productType: 'mug' });
  expect(shopifyProduct({ product: { title: 'Gift for dad', images: [] } })?.productType).toBeNull();
  expect(shopifyProduct({ product: { title: 'x'.repeat(80), images: [] } })?.name).toHaveLength(MAX_PRODUCT_NAME);
  expect(shopifyProduct({ product: { title: `${'x'.repeat(MAX_PRODUCT_NAME - 1)} Throw Blanket`, images: [] } })?.name).toBe('x'.repeat(MAX_PRODUCT_NAME - 1)); // the cut leaves no trailing space
  for (const bad of [null, {}, { product: {} }, { product: { title: 1, images: [] } }, { product: { title: 'T' } }]) expect(shopifyProduct(bad)).toBeNull();
});

test('every guessed type is a shelf type', () => {
  for (const title of ['Zip Mask Hoodie', 'Crewneck Sweatshirt', 'Hawaiian Shirt', 'Polo', 'Jersey', 'Classic Tee', 'Tumbler 20oz', 'Mug', 'Ornament', 'Garden Flag', 'Car Decal', 'Canvas Wall Art', 'Quilt', 'Doormat', 'Trucker Hat', 'Necklace', 'Clog', 'Garage Door Cover', 'Door Curtain', 'Front Door Cover']) {
    const t = shopifyProduct({ product: { title, images: [] } })?.productType;
    expect([title, isProductType(t)]).toEqual([title, true]);
  }
});
