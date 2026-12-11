import type { ReactNode } from 'react';
import { Toaster } from '@nventra/ui/components/sonner';
import { geistSans } from './fonts';
import './globals.css';

export const metadata = { title: 'Nventra Control Center' };

export default function Layout({ children }: { children: ReactNode }) {
  return <html lang="en" className={geistSans.variable}><body>{children}<Toaster /></body></html>;
}
