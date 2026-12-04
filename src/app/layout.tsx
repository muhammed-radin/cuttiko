/**
 * Cuttiko root layout: self-hosted fonts (Outfit UI, Luckiest Guy display,
 * JetBrains Mono code via @fontsource — bundled, zero build-time network),
 * metadata/OG tags, global toaster.
 */

import type { Metadata, Viewport } from 'next';
import '@fontsource-variable/outfit';
import '@fontsource/luckiest-guy';
import '@fontsource-variable/jetbrains-mono';
import './globals.css';
import { Toaster } from '@/components/ui/sonner';

export const metadata: Metadata = {
  metadataBase: new URL('http://localhost:3000'),
  applicationName: 'Cuttiko',
  title: {
    default: 'Cuttiko — AI clip finder',
    template: '%s — Cuttiko',
  },
  description:
    'Turn YouTube videos or local video files into short AI-selected clips: transcribe, analyze, cut, preview and export with captions. 100% local — whisper.cpp, Ollama and ffmpeg on your machine.',
  keywords: [
    'Cuttiko',
    'AI clips',
    'AI video editor',
    'shorts',
    'highlights',
    'whisper.cpp',
    'Ollama',
    'ffmpeg',
    'local AI',
    'YouTube to shorts',
  ],
  authors: [{ name: 'Cuttiko' }],
  creator: 'Cuttiko',
  publisher: 'Cuttiko',
  category: 'multimedia',
  icons: {
    icon: [
      { url: '/cuttiko.png', type: 'image/png', sizes: '500x500' },
      { url: '/cuttiko.svg', type: 'image/svg+xml' },
    ],
    apple: [{ url: '/cuttiko.png', sizes: '500x500', type: 'image/png' }],
    shortcut: ['/cuttiko.png'],
  },
  openGraph: {
    type: 'website',
    siteName: 'Cuttiko',
    title: 'Cuttiko — AI clip finder',
    description:
      'Turn long videos into ready-to-post clips — 100% on your machine. whisper.cpp transcribes, your local Ollama picks the highlights, ffmpeg cuts. No cloud, no accounts.',
    locale: 'en_US',
    images: [
      {
        url: '/cuttiko.png',
        width: 500,
        height: 500,
        alt: 'Cuttiko — AI clip finder',
      },
    ],
  },
  twitter: {
    card: 'summary',
    title: 'Cuttiko — AI clip finder',
    description: 'Local-first AI clip finder: YouTube or local video to ready-to-post shorts.',
    images: ['/cuttiko.png'],
  },
  robots: {
    index: false,
    follow: false,
  },
};

export const viewport: Viewport = {
  themeColor: '#0d0d10',
  colorScheme: 'dark',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" className="dark" suppressHydrationWarning>
      <body className="font-sans antialiased bg-background text-foreground">
        {children}
        <Toaster position="bottom-right" richColors closeButton />
      </body>
    </html>
  );
}
