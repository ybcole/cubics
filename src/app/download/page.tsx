import Link from "next/link";
import { Apple, Download, Monitor, Terminal } from "lucide-react";

export const metadata = {
  title: "Download Cubics",
  description: "Download the Cubics desktop app for macOS, Windows, or Linux.",
};

function linkFor(name: string, fallback: string) {
  const value = process.env[`NEXT_PUBLIC_DOWNLOAD_${name}_URL`];
  return value && /^https:\/\//.test(value) ? value : fallback;
}

export default function DownloadPage() {
  const releases = "https://github.com/ybcole/cubics/releases/latest";
  const platforms = [
    { key: "MAC", label: "macOS", detail: "Apple silicon / Intel · .dmg or .zip", icon: Apple },
    { key: "WINDOWS", label: "Windows", detail: "Windows 10/11 · installer or .zip", icon: Monitor },
    { key: "LINUX", label: "Linux", detail: "AppImage or .tar.gz", icon: Terminal },
  ];
  return (
    <main className="min-h-screen bg-canvas text-fg flex items-center justify-center p-6">
      <div className="card w-full max-w-2xl p-6">
        <div className="flex items-center gap-3">
          <span className="settings-placeholder-icon" aria-hidden="true"><Download /></span>
          <div>
            <h1 className="text-h2 text-fg">Download Cubics</h1>
            <p className="text-small text-fg-muted mt-1">The desktop app keeps native tabs, Home profiles, and AI keys on your device.</p>
          </div>
        </div>
        <div className="mt-6 flex flex-col gap-3">
          {platforms.map((platform) => {
            const Icon = platform.icon;
            return (
              <div key={platform.key} className="settings-live-row">
                <span className="settings-placeholder-icon" aria-hidden="true"><Icon /></span>
                <span className="min-w-0 flex-1">
                  <span className="block text-body font-medium text-fg">{platform.label}</span>
                  <span className="block text-caption text-fg-subtle">{platform.detail}</span>
                </span>
                <a className="btn btn-primary" href={linkFor(platform.key, releases)} rel="noreferrer">
                  Download
                </a>
              </div>
            );
          })}
        </div>
        <p className="text-caption text-fg-subtle mt-5">
          Builds are currently unsigned. On macOS, right-click the app and choose Open the first time. On Windows, choose “More info → Run anyway” if SmartScreen warns.
        </p>
        <div className="mt-5 flex items-center justify-between gap-3">
          <Link className="btn btn-secondary" href="/">Open Cubics</Link>
          <a className="text-small text-fg-muted underline" href={releases} rel="noreferrer">All releases</a>
        </div>
      </div>
    </main>
  );
}
