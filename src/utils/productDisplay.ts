/**
 * Products store the clean name in `name` and the size as "width,height" in `size`.
 * API responses return `name` as the display name ("xyz 16x9") and keep the clean
 * name in `raw_name` (used by the edit form).
 */
export const formatProductName = (name: string, size?: string | null): string => {
  if (!size) return name;
  return `${name} ${size.split(',').join('x')}`;
};

export const withDisplayName = <T extends Record<string, any> | null | undefined>(product: T): T => {
  if (!product || typeof product.name !== 'string' || 'raw_name' in product) return product;
  return { ...product, raw_name: product.name, name: formatProductName(product.name, product.size) };
};

/** Recursively applies withDisplayName to every object found under a `products` key (e.g. bill_items.products). */
export const applyDisplayNames = (node: any): any => {
  if (Array.isArray(node)) {
    node.forEach((child, i) => { node[i] = applyDisplayNames(child); });
    return node;
  }
  if (node && typeof node === 'object') {
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (key === 'products' && value && !Array.isArray(value) && typeof value === 'object') {
        node[key] = withDisplayName(value);
      } else {
        node[key] = applyDisplayNames(value);
      }
    }
  }
  return node;
};
