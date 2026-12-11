// Self-hosted UI font. next/font/local bundles the woff2 into .next/static, so
// the browser never contacts an external font CDN and builds work offline.
// Geist is SIL OFL 1.1; its licence ships in the Control image with the package
// (apps/control/node_modules/geist/LICENSE.txt) and is listed in NOTICE.
import localFont from 'next/font/local';

export const geistSans = localFont({
  src: '../node_modules/geist/dist/fonts/geist-sans/Geist-Variable.woff2',
  variable: '--font-geist-sans',
  weight: '100 900',
  display: 'swap',
});
