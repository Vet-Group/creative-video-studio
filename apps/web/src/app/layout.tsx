import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { THEME_SCRIPT } from '@/lib/theme';

// Added to a phone's home screen it opens full screen under the app's own name (manifest.ts and apple-icon.png carry the name and icon).
// An internal, login-only tool: no crawler should index it (next.config.ts sends the same as a header, robots.ts disallows all). The copy is generic because anyone can fetch /login.
// The title template names each page (a route's own metadata gives the %s); metadataBase turns the relative preview icon into an absolute address.
const description = 'Tạo video quảng cáo ngắn từ ảnh sản phẩm.';
export const metadata: Metadata = {
  metadataBase: new URL(process.env.APP_URL ?? 'http://localhost:3400'), // APP_URL is unset in some builds and tests: fall back to the dev address
  title: { default: 'Creative Video Studio', template: '%s · Creative Video Studio' },
  description,
  robots: { index: false, follow: false },
  openGraph: { title: 'Creative Video Studio', description, siteName: 'Creative Video Studio', type: 'website', images: ['/icons/icon-512.png'] },
  twitter: { card: 'summary' },
  appleWebApp: { capable: true, title: 'Video Studio' },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1 };
const FONTS = ['latin', 'latin-ext', 'vietnamese'].map((s) => `/fonts/inter-${s}-wght-5.3.0.woff2`);

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
        {/* Inter's three subsets a Vietnamese page uses (globals.css), fetched with the page rather than after its styles, so they are in by the first paint. */}
        {FONTS.map((f) => (
          <link key={f} rel="preload" href={f} as="font" type="font/woff2" crossOrigin="" />
        ))}
      </head>
      <body>{children}</body>
    </html>
  );
}
