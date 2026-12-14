import type { Metadata } from "next";
import Link from "next/link";
import packageJson from "../../package.json";
import "./globals.css";

const appName = "TransportsTrucks";

export const metadata: Metadata = {
  title: appName,
  description: "Gestión y procesamiento de manifiestos electrónicos de carga.",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="flex min-h-screen flex-col">
        <header className="border-b bg-slate-900 text-white">
          <nav className="mx-auto flex max-w-7xl items-center gap-6 px-6 py-3 text-sm">
            <Link href="/manifests" className="font-semibold">
              {appName}
            </Link>
            <Link href="/dashboard" className="text-slate-300 hover:text-white">
              Dashboard
            </Link>
            <Link href="/manifests" className="text-slate-300 hover:text-white">
              Manifiestos
            </Link>
            <Link href="/manifests/review" className="text-slate-300 hover:text-white">
              Revisión
            </Link>
            <Link href="/manifests/upload" className="ml-auto rounded bg-blue-600 px-3 py-1.5 hover:bg-blue-500">
              Cargar PDF
            </Link>
          </nav>
        </header>
        <div className="flex-1">{children}</div>
        <footer className="border-t border-slate-200 py-10">
          <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-4 px-4 text-sm text-slate-600 sm:flex-row sm:px-6">
            <Link href="/manifests" className="font-semibold text-slate-900">
              {appName}
            </Link>
            <p className="text-center sm:text-right">
              © {new Date().getFullYear()} {appName} · v{packageJson.version} ·{" "}
              <a
                href="https://snovna.online/"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-900 hover:underline"
              >
                Snovna
              </a>
            </p>
          </div>
        </footer>
      </body>
    </html>
  );
}
