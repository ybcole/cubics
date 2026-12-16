import type { DetailedHTMLProps, HTMLAttributes } from "react";

declare module "react" {
  namespace JSX {
    interface IntrinsicElements {
      webview: DetailedHTMLProps<HTMLAttributes<HTMLElement>, HTMLElement> & {
        src?: string;
        allowpopups?: boolean | "true" | "false";
        partition?: string;
        useragent?: string;
      };
    }
  }
}

declare global {
  interface Window {
    cubics?: {
      isElectron: boolean;
      bridgeVersion: 1;
      platform: string;
      electronVersion: string;
      onOpenUrl: (callback: (url: string) => void) => () => void;
      setFullscreen: (on: boolean) => Promise<{ fullscreen: boolean }>;
      onFullscreenChange: (callback: (on: boolean) => void) => () => void;
      onGuestFocus: (callback: (webContentsId: number) => void) => () => void;
      notifyBrowserAuthChange: (previousUserId: string, nextUserId: string | null) => Promise<{ revoked: boolean }>;
      onBrowserAccountRevoked: (callback: (detail: { userId: string }) => void) => () => void;
      getBrowserPartition: (kind: "personal" | "tab" | "shared", widgetId: string | null, expectedUserId: string) => Promise<string>;
      personalVaultStatus: (expectedUserId: string) => Promise<{ available: boolean }>;
      readPersonalNavigation: (roomId: string, widgetId: string, expectedUserId: string) => Promise<{ url: string; imported: boolean }>;
      writePersonalNavigation: (roomId: string, widgetId: string, expectedUserId: string, url: string) => Promise<{ saved: boolean }>;
      exportPersonalRecovery: (roomId: string, widgetId: string, expectedUserId: string, passphrase: string) => Promise<{ exported: boolean }>;
      importPersonalRecovery: (roomId: string, widgetId: string, expectedUserId: string, passphrase: string) => Promise<{ restored: boolean }>;
      forgetPersonalNavigation: (roomId: string, widgetId: string, expectedUserId: string) => Promise<{ forgotten: boolean }>;
      personalCloudCopyStatus: (roomId: string, widgetId: string, expectedUserId: string) => Promise<{
        cloudCopyPresent: boolean; cloudCleanupEnabled: boolean;
        localVerified: boolean; backupVerifiedThisSession: boolean;
      }>;
      scrubPersonalCloudCopy: (roomId: string, widgetId: string, expectedUserId: string) => Promise<{
        scrubbed: boolean; alreadyClean: boolean;
      }>;
      getBrowserProfileInfo: (kind: "personal" | "tab" | "shared", widgetId: string | null, expectedUserId: string) => Promise<{
        schemaVersion: 1; profileId: string; kind: "personal" | "tab" | "shared";
        persistence: "temporary" | "persistent"; deviceLocal: true; containsBrowsingData: false;
      }>;
      exportBrowserProfileInfo: (kind: "personal" | "tab" | "shared", widgetId: string | null, expectedUserId: string) => Promise<{ exported: boolean }>;
      clearBrowserData: (kind: "personal" | "tab" | "shared", widgetId: string | null, expectedUserId: string) => Promise<{ cleared: boolean }>;
      onBrowserDataCleared: (callback: (detail: { kind: "personal" | "tab" | "shared"; userId: string; widgetId: string | null }) => void) => () => void;
      getTabMediaSourceId: (webContentsId: number) => Promise<string>;
      suggestAddress: (query: string) => Promise<{
        items: Array<{ kind: "tab" | "history" | "search"; label: string; url?: string }>;
      }>;
      getScreenshotSources: () => Promise<
        Array<{ id: string; name: string; thumbnail: string }>
      >;
    };
  }
}

export {};
