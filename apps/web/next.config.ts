import { type NextConfig } from 'next';
import { writeChangelogIndex } from './scripts/changelog-index';

writeChangelogIndex();

const config: NextConfig = {
  // The workspace packages ship TypeScript sources.
  transpilePackages: ['@cvs/core', '@cvs/db'],
  serverExternalPackages: ['pg-boss'],
  poweredByHeader: false,
  // install.sh builds each deploy into a new directory and restarts cvs-web on it only after the build succeeded (docs/ops/deploy.md).
  distDir: process.env.CVS_DIST_DIR || '.next',
  // CI typechecks in its own step first, so its builds skip the second pass (~12 s each); a deploy build still typechecks.
  typescript: { ignoreBuildErrors: process.env.CVS_SKIP_BUILD_TYPECHECK === '1' },
  devIndicators: { position: 'bottom-right' }, // the account chip has the bottom-left corner
  // No page is ever framed (stops clickjacking of the login and the Create buttons), responses keep their declared types, and nothing is indexed (also covers the media under /api/assets).
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' },
        ],
      },
      // The font files carry their version in their name, so a browser keeps them for good; revalidating each would leave the optional faces out of the page.
      { source: '/fonts/:file*', headers: [{ key: 'Cache-Control', value: 'public, max-age=31536000, immutable' }] },
    ];
  },
};

export default config;
