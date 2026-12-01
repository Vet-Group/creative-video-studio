// The product shelf (the Library's Products view, components/ProductShelf.tsx, and the shelf picker, components/ShelfPicker.tsx): a member's saved products, each a
// name with two to four of their own photos. This half is safe to import in the browser; the checks and SQL are in app/api/products/fields.ts.

/** A product as GET /api/products lists it; `photos` are the live ones, in the saved order. */
export type ProductItem = {
  id: string;
  name: string;
  storeId: string | null;
  storeName: string | null;
  /** A key of lib/product-types.ts, or null. */
  productType: string | null;
  photos: { id: string; filename: string }[];
  createdAt: string;
};

export const MAX_PRODUCT_NAME = 60;
/** The database takes one to four photos; the API asks for two or more. */
export const MIN_PRODUCT_PHOTOS = 2;
export const MAX_PRODUCT_PHOTOS = 4;
/** The most products one member keeps, across workspaces. */
export const MAX_PRODUCTS = 100;

/** The `code` of the 409 for a name the member already uses (the check is case-insensitive), and of the 409 at MAX_PRODUCTS; the form words both. */
export const PRODUCT_NAME_TAKEN = 'product_name_taken';
export const PRODUCT_LIMIT = 'product_limit';

/** A Shopify product page link's public product JSON (`https://<store>/products/<handle>.json`), the page's own collection prefix, query and hash dropped;
 * null for a link that is not https or has no `/products/<handle>`. The store and its image CDN answer it with `access-control-allow-origin: *`, so the
 * browser reads it directly and uploads the photos as the member's own (components/ProductShelf.tsx). */
export function shopifyJsonUrl(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  const handle = url.pathname.match(/\/products\/([^/]+?)(?:\.json|\.js)?\/?$/)?.[1];
  return url.protocol === 'https:' && handle ? `${url.origin}/products/${handle}.json` : null;
}

/** Shopify's product_type and title words for the shelf's types (lib/product-types.ts), first match wins; the more specific ones come first. */
const SHOPIFY_TYPES: [RegExp, string][] = [
  [/mask hoodie|zip mask/i, 'mask_hoodie'],
  [/hoodie|sweatshirt|crewneck/i, 'hoodie'],
  [/hawaiian/i, 'hawaiian'],
  [/polo/i, 'polo'],
  [/jersey/i, 'jersey'],
  [/t-?shirt|\btee\b|shirt/i, 'tshirt'],
  [/tumbler|water bottle/i, 'tumbler'],
  [/\bmug\b|mugs/i, 'mug'],
  [/ornament/i, 'ornament'],
  [/\bflag/i, 'flag'],
  [/decal|sticker/i, 'decal'],
  [/poster|canvas|wall art/i, 'poster'],
  [/blanket|quilt/i, 'blanket'],
  [/\brug\b|doormat/i, 'rug'],
  [/\bcap\b|\bhat\b/i, 'cap'],
  [/necklace|bracelet|\bring\b|earring|jewelry/i, 'jewelry'],
  [/shoe|sneaker|clog|croc/i, 'shoes'],
  [/garage/i, 'garage'],
  [/curtain/i, 'curtain'],
  [/door cover/i, 'door'],
];

/** What the shelf takes from a Shopify product JSON: the title (cut to MAX_PRODUCT_NAME), up to MAX_PRODUCT_PHOTOS image links, each asked at most 1600 px wide
 * (Shopify's CDN resizes on `width`, keeping uploads under the 10 MB cap), and a type guessed from product_type, then the title, or null; null for any other body. */
export function shopifyProduct(body: unknown): { name: string; images: string[]; productType: string | null } | null {
  const p = (body as { product?: { title?: unknown; product_type?: unknown; images?: { src?: unknown }[] } } | null)?.product;
  if (!p || typeof p.title !== 'string' || !Array.isArray(p.images)) return null;
  const images = p.images
    .map((i) => (typeof i?.src === 'string' ? i.src : ''))
    .filter((src) => src.startsWith('https://'))
    .slice(0, MAX_PRODUCT_PHOTOS)
    .map((src) => {
      const u = new URL(src);
      u.searchParams.set('width', '1600');
      return u.toString();
    });
  const words = [typeof p.product_type === 'string' ? p.product_type : '', p.title];
  const productType = words.map((w) => SHOPIFY_TYPES.find(([re]) => re.test(w))?.[1]).find(Boolean) ?? null;
  return { name: [...p.title.trim()].slice(0, MAX_PRODUCT_NAME).join('').trimEnd(), images, productType };
}
