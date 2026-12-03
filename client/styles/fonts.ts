import localFont from 'next/font/local';

// Self-hosted latin variable font (from Google Fonts). next/font/google fetches
// at build time, and a bad Google response there fails the whole build.
export const inter = localFont({
  src: './fonts/inter-latin-wght.woff2',
  weight: '100 900',
  variable: '--font-inter',
  display: 'swap',
});
