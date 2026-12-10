import type { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'ELEVN',
    short_name: 'ELEVN',
    description:
      'Personal athlete performance intelligence platform connecting cricket match performance, training load, sleep, recovery, and nutrition.',
    start_url: '/',
    scope: '/',
    display: 'standalone',
    display_override: ['standalone', 'minimal-ui'],
    orientation: 'any',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    categories: ['sports', 'fitness', 'productivity'],
    icons: [
      {
        src: '/icons/icon-192x192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/icons/icon-maskable-512x512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    shortcuts: [
      {
        name: 'Log Match',
        short_name: 'Match',
        description: 'Record match details, batting, bowling, and fielding telemetry',
        url: '/matches/new',
        icons: [{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Log Training',
        short_name: 'Training',
        description: 'Record cricket skill or physical conditioning session',
        url: '/training/new',
        icons: [{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Log Wellness',
        short_name: 'Wellness',
        description: 'Record sleep, recovery, or nutrition entry',
        url: '/wellness/new',
        icons: [{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
      {
        name: 'Intelligence',
        short_name: 'Insights',
        description: 'Review patterns, recommendations, and ask ELEVN',
        url: '/insights',
        icons: [{ src: '/icons/icon-192x192.png', sizes: '192x192', type: 'image/png' }],
      },
    ],
  };
}
