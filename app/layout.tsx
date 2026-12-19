import './globals.css';
import type { ReactNode } from 'react';
import { Instrument_Sans } from 'next/font/google';

const instrumentSans = Instrument_Sans({ subsets: ['latin'] });

export const metadata = {
  title: 'WidgetAI: answers from your site',
  description: 'An embeddable site assistant that answers from your content and cites its sources.'
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body className={instrumentSans.className}>{children}</body></html>;
}
