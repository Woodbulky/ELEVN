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
          background: '#f8f7ef',
          color: '#193e32',
          fontFamily: "'Host Grotesk', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
        }}
      >
        <div
          role="alert"
          style={{
            maxWidth: '520px',
            width: '100%',
            padding: '24px',
            borderRadius: '8px',
            border: '1px solid rgba(239, 68, 68, 0.5)',
            background: '#fffef8',
          }}
        >
          <div style={{ fontSize: '10px', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.1em', color: '#993f31', marginBottom: '8px' }}>
            Service Interruption
          </div>
          <h1 style={{ fontSize: '20px', fontWeight: 800, margin: '0 0 8px' }}>
            Application Service Interrupted
          </h1>
          <p style={{ fontSize: '14px', color: '#47594a', margin: '0 0 20px', lineHeight: 1.6 }}>
            ELEVN encountered an unexpected error loading the application shell
            {error?.digest ? ` (Reference: ${error.digest})` : ''}. Your stored data remains safe.
          </p>
          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => reset()}
              style={{
                padding: '10px 16px',
                borderRadius: '4px',
                border: 'none',
                background: '#193e32',
                color: '#f8f7ef',
                fontSize: '12px',
                fontWeight: 700,
                textTransform: 'uppercase',
                letterSpacing: '0.05em',
                cursor: 'pointer',
              }}
            >
              Retry
            </button>
            <Link
              href="/"
              style={{
                padding: '10px 16px',
                borderRadius: '4px',
                border: '1px solid #afb7a4',
                color: '#193e32',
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
                borderRadius: '4px',
                border: '1px solid #afb7a4',
                color: '#193e32',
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
