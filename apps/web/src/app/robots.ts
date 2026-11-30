import type { MetadataRoute } from 'next';

// An internal, login-only tool: nothing is for search engines (layout.tsx and next.config.ts say noindex as well).
export default function robots(): MetadataRoute.Robots {
  return { rules: { userAgent: '*', disallow: '/' } };
}
