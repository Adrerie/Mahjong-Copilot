import { Capacitor, registerPlugin } from '@capacitor/core';
import type { PluginListenerHandle } from '@capacitor/core';

export interface OverlayStatus {
  available: boolean;
  overlayGranted: boolean;
  running: boolean;
  reason?: string;
}

export interface OverlayFrame {
  frameId?: string;
  automatic?: boolean;
  /** A fresh capture requested because the previous frame had a hole in the hand. */
  retryOf?: string;
  image: string;
  width: number;
  height: number;
  elapsedMs: number;
}

export interface OverlayText {
  /** Echo only for a captured frame. Standalone photo and review panels omit this. */
  frameId?: string;
  pauseAuto?: boolean;
  retryGap?: boolean;
  collapsed: string;
  expanded: string;
  warning: string;
}

interface OverlayBridge {
  status(): Promise<{ overlayGranted: boolean; running: boolean }>;
  requestOverlayPermission(): Promise<{ overlayGranted: boolean; running: boolean }>;
  start(): Promise<{ running: boolean; overlayGranted: boolean }>;
  stop(): Promise<{ running: boolean }>;
  setText(input: OverlayText): Promise<{ accepted: boolean }>;
  addListener(
    eventName: 'frameCaptured',
    listener: (frame: OverlayFrame) => void,
  ): Promise<PluginListenerHandle>;
  addListener(
    eventName: 'overlayState',
    listener: (state: { running: boolean; reason: string }) => void,
  ): Promise<PluginListenerHandle>;
}

const bridge = registerPlugin<OverlayBridge>('GameOverlay');

/** Non-Android or plugin-less builds must say so instead of faking an overlay. */
export const overlayUnavailableReason = (): string | null =>
  Capacitor.getPlatform() !== 'android' ? '游戏内悬浮识别只在 Android APK 内可用' : null;

const unavailable = (reason: string): OverlayStatus =>
  ({ available: false, overlayGranted: false, running: false, reason });

/** A failed action must never disable the controls; it only reports why it failed. */
const actionFailed = (reason: string, last?: OverlayStatus | null): OverlayStatus =>
  ({ available: true, overlayGranted: last?.overlayGranted ?? false, running: last?.running ?? false, reason });

export const readOverlayStatus = async (): Promise<OverlayStatus> => {
  const reason = overlayUnavailableReason();
  if (reason) return unavailable(reason);
  try {
    const status = await bridge.status();
    return { available: true, overlayGranted: status.overlayGranted, running: status.running };
  } catch (error) {
    return unavailable(`悬浮服务不可用：${String(error)}`);
  }
};

export const requestOverlayPermission = async (): Promise<OverlayStatus> => {
  const reason = overlayUnavailableReason();
  if (reason) return unavailable(reason);
  try {
    const status = await bridge.requestOverlayPermission();
    return { available: true, overlayGranted: status.overlayGranted, running: status.running };
  } catch (error) {
    return actionFailed(`无法打开悬浮窗授权：${String(error)}`);
  }
};

export const startOverlay = async (): Promise<OverlayStatus> => {
  const reason = overlayUnavailableReason();
  if (reason) return unavailable(reason);
  try {
    const status = await bridge.start();
    return { available: true, overlayGranted: status.overlayGranted, running: status.running };
  } catch (error) {
    return actionFailed(`未能开始识别：${String(error)}`);
  }
};

export const stopOverlay = async (): Promise<OverlayStatus> => {
  const reason = overlayUnavailableReason();
  if (reason) return unavailable(reason);
  try {
    await bridge.stop();
    const status = await bridge.status();
    return { available: true, overlayGranted: status.overlayGranted, running: status.running };
  } catch (error) {
    return actionFailed(`未能停止识别：${String(error)}`);
  }
};

let lastPanel: OverlayText | null = null;

/** Stale, paused or stopped requests cannot replace the last accepted panel. */
export const pushOverlayText = async (
  text: OverlayText, request?: Pick<OverlayText, 'frameId' | 'pauseAuto' | 'retryGap'>,
): Promise<boolean> => {
  if (overlayUnavailableReason()) return false;
  try {
    const result = await bridge.setText(request ? { ...text, ...request } : text);
    if (!result?.accepted) return false;
    lastPanel = text;
    return true;
  } catch {
    return false;
  }
};

/** Undoing a photo or an adopted hand must not hide a newer game frame. */
export const dismissOverlayText = (text: OverlayText) => {
  if (text === lastPanel) void pushOverlayText({ collapsed: '', expanded: '', warning: '' });
};

export const onOverlayFrame = async (
  listener: (frame: OverlayFrame) => void,
): Promise<PluginListenerHandle | null> => {
  if (overlayUnavailableReason()) return null;
  try {
    return await bridge.addListener('frameCaptured', listener);
  } catch {
    return null;
  }
};

export const onOverlayState = async (
  listener: (state: { running: boolean; reason: string }) => void,
): Promise<PluginListenerHandle | null> => {
  if (overlayUnavailableReason()) return null;
  try {
    return await bridge.addListener('overlayState', listener);
  } catch {
    return null;
  }
};
