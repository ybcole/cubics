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
      ai: {
        providers: () => Promise<{ available: boolean; providers: import("./index").AiProviderPreset[] }>;
        list: () => Promise<{ available: boolean; entries: import("./index").AiKeyEntry[] }>;
        add: (payload: {
          provider: string; model: string; label?: string; apiKey: string;
          style?: string; baseUrl?: string; authStyle?: string; skipValidation?: boolean;
        }) => Promise<{ entry: import("./index").AiKeyEntry; verified: boolean; models: string[]; probed?: boolean; skipped?: boolean }>;
        models: (payload: {
          id?: string; provider?: string; model?: string; apiKey?: string;
          style?: string; baseUrl?: string; authStyle?: string;
        }) => Promise<{ verified: boolean; models: string[] }>;
        remove: (id: string) => Promise<{ removed: boolean }>;
        chat: (payload: {
          id: string;
          messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
        }) => Promise<import("./index").AiChatReply>;
        chatStream: (payload: {
          id: string;
          messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
        }, onDelta: (text: string) => void) => Promise<import("./index").AiChatReply>;
      };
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
