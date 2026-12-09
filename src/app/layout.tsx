import type { Metadata, Viewport } from "next";
import "./globals.css";
import { Sidebar } from "@/components/layout/Sidebar";
import { UnsavedChangesProvider } from "@/components/navigation/UnsavedChangesContext";
import { PwaProvider } from "@/components/pwa/PwaProvider";
import { getEnvironmentState } from "@/actions/environment";

export const metadata: Metadata = {
  applicationName: "ELEVN",
  title: "ELEVN — Athlete Intelligence",
  description: "Personal cricket performance intelligence system. Connect performance, training, sleep, recovery, and nutrition for evidence-backed insights.",
  manifest: "/manifest.webmanifest",
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "32x32" },
      { url: "/icons/icon-192x192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/icon-512x512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-touch-icon.png", sizes: "180x180", type: "image/png" }],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: "black-translucent",
    title: "ELEVN",
  },
  formatDetection: {
    telephone: false,
  },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#f8f7ef",
};

export const dynamic = "force-dynamic";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const envState = await getEnvironmentState();

  return (
    <html lang="en">
      <body>
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        {envState.degraded && (
          <div
            role="alert"
            className="alert alert-danger"
            style={{
              marginBottom: 0,
              borderRadius: 0,
              borderLeft: 'none',
              borderRight: 'none',
              borderTop: 'none',
              justifyContent: 'center',
            }}
          >
            ELEVN storage is temporarily busy or unavailable. Retry shortly — existing athlete data remains safe.
          </div>
        )}
        {!envState.authenticated ? (
          <UnsavedChangesProvider>
            <PwaProvider>
              <main id="main-content" tabIndex={-1} style={{ minHeight: "100dvh" }}>
                {children}
              </main>
            </PwaProvider>
          </UnsavedChangesProvider>
        ) : (
          <UnsavedChangesProvider>
            <PwaProvider>
              <div className="app-layout">
                <Sidebar envState={envState} />
                <main id="main-content" tabIndex={-1} className="app-main">
                  <div className="app-content">
                    {envState.mode === "demo" && (
                      <div className="demo-env-banner" role="status">
                        <div>
                          <span className="badge badge-yellow" style={{ marginRight: "8px" }}>DEMO SANDBOX</span>
                          <span>
                            Viewing isolated <strong>DEMO</strong> dataset ({envState.athleteName}). Real athlete data and TEST/UNKNOWN records remain strictly separated.
                          </span>
                        </div>
                      </div>
                    )}
                    {children}
                  </div>
                </main>
              </div>
            </PwaProvider>
          </UnsavedChangesProvider>
        )}
      </body>
    </html>
  );
}
