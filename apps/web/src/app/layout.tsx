import type { Metadata, Viewport } from 'next';
import { Inter } from 'next/font/google';
import { AuthProvider } from '@/lib/auth';
import { BRAND } from '@/lib/brand-config';
import './globals.css';

const inter = Inter({ variable: '--font-inter', subsets: ['latin'], display: 'swap' });

export const metadata: Metadata = {
  title: { default: BRAND.product, template: `%s | ${BRAND.product}` },
  description: BRAND.product,
  robots: { index: false, follow: false },
};

// minimumScale 1: an Android WebView (or browser) shrinks the whole page to fit when anything is briefly wider than the screen, and
// keeps it shrunk, which leaves a blank strip down the right side. The page is built to fit the screen, so it is never shrunk below 1.
export const viewport: Viewport = {
  themeColor: '#063b39',
  width: 'device-width',
  initialScale: 1,
  minimumScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={inter.variable}>
      <body>
        <AuthProvider>{children}</AuthProvider>
      </body>
    </html>
  );
}
