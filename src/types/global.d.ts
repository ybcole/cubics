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
      onGuestContextMenu?: (callback: (detail: { webContentsId: number; x: number; y: number }) => void) => () => void;
      notifyBrowserAuthChange: (previousUserId: string, nextUserId: string | null) => Promise<{ revoked: boolean }>;
      onBrowserAccountRevoked: (callback: (detail: { userId: string }) => void) => () => void;
      getBrowserPartition: (kind: "personal" | "tab" | "shared", widgetId: string | null, expectedUserId: string) => Promise<string>;
      registerBrowserSession: (kind: "personal" | "tab" | "shared", widgetId: string, roomId: string, expectedUserId: string, webContentsId: number) => Promise<{ tabId: string; generation: number; state: string; url: string }>;
      closeBrowserSession: (tabId: string, expectedUserId: string) => Promise<{ closed: boolean }>;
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
        providers: (expectedUserId: string) => Promise<{ available: boolean; providers: import("./index").AiProviderPreset[] }>;
        list: (expectedUserId: string) => Promise<{ available: boolean; connections: import("./index").AiConnection[] }>;
        add: (payload: Record<string, unknown>, expectedUserId: string) => Promise<import("./index").AiConnectionResult>;
        update: (id: string, payload: Record<string, unknown>, expectedUserId: string) => Promise<import("./index").AiConnectionResult>;
        remove: (id: string, expectedUserId: string) => Promise<{ removed: boolean }>;
        test: (id: string, expectedUserId: string) => Promise<import("./index").AiTestResult & { connection?: import("./index").AiConnection }>;
        models: (id: string, expectedUserId: string) => Promise<{ models: import("./index").AiModelEntry[]; connection: import("./index").AiConnection }>;
        setSelection: (id: string, selected: import("./index").AiModelEntry[], expectedUserId: string) => Promise<import("./index").AiConnection | null>;
        addManualModel: (id: string, payload: { modelId: string; name?: string }, expectedUserId: string) => Promise<import("./index").AiConnection | null>;
        removeSelectedModel: (id: string, modelId: string, expectedUserId: string) => Promise<import("./index").AiConnection | null>;
        chat: (payload: {
          connectionId: string;
          model: string;
          messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
          image?: { dataUrl: string };
        }, expectedUserId: string) => Promise<import("./index").AiChatReply>;
        chatStream: (payload: {
          connectionId: string;
          model: string;
          messages: Array<{ role: "user" | "assistant" | "system"; content: string }>;
          image?: { dataUrl: string };
        }, onDelta: (text: string) => void, expectedUserId: string) => Promise<import("./index").AiChatReply>;
        cancelStream: () => Promise<{ cancelled: boolean }>;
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
