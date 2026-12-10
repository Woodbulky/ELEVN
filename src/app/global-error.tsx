'use client';

import Link from 'next/link';
import { useEffect } from 'react';

export default function RootGlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error('ELEVN root layout error boundary:', error?.digest || error?.name || 'Error');
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100vh',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: '24px',
          background: '#ffffff',
          color: '#17251f',
          fontFamily: "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        }}
      >
        <div
          role="alert"
          style={{
            maxWidth: '520px',
            width: '100%',
            padding: '24px',
            borderRadius: '8px',
            border: '1px solid #e0e6e2',
            background: '#ffffff',
          }}
        >
          <div style={{ fontSize: '13px', fontWeight: 550, color: '#a63f3f', marginBottom: '6px' }}>
            Something went wrong
          </div>
          <h1 style={{ fontSize: '22px', fontWeight: 650, margin: '0 0 8px', letterSpacing: '-0.01em' }}>
            ELEVN couldn’t load
          </h1>
          <p style={{ fontSize: '14px', color: '#52615a', margin: '0 0 20px', lineHeight: 1.6 }}>
            An unexpected error stopped the app from loading
            {error?.digest ? ` (Reference: ${error.digest})` : ''}. Your stored data remains safe.
          </p>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: '10px 16px',
                borderRadius: '8px',
                border: 'none',
                background: '#163f32',
                color: '#ffffff',
                fontSize: '14px',
                fontWeight: 550,
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
            <Link
              href="/"
              style={{
                padding: '10px 16px',
                borderRadius: '8px',
                border: '1px solid #afb7a4',
                color: '#163f32',
                textDecoration: 'none',
                fontSize: '12px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              Dashboard
            </Link>
            <Link
              href="/login"
              style={{
                padding: '10px 16px',
                borderRadius: '8px',
                border: '1px solid #afb7a4',
                color: '#163f32',
                textDecoration: 'none',
                fontSize: '12px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
              }}
            >
              Sign In
            </Link>
          </div>
        </div>
      </body>
    </html>
  );
}
